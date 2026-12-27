const express = require('express');
const router = express.Router();

const Payment = require('../models/Payment');
const Gig = require('../models/Gig');
const Startup = require('../models/Startup');
const Student = require('../models/Student');
const Application = require('../models/Application');
const wrapAsync = require('../utils/catchError');
const sendEmail = require('../utils/emailSender');
const { isLoggedIn, isStartup, validateObjectId } = require('../utils/middleware');
const gateway = require('../utils/paymentGateway');

// Public gateway status info
router.get('/gateway/info', (req, res) => {
  res.json(gateway.getGatewayInfo());
});

// Escrow payment ledger dashboard for current user
router.get(
  '/',
  isLoggedIn,
  wrapAsync(async (req, res) => {
    let filter = {};
    let profile = null;
    if (req.user.type === 'startup') {
      profile = await Startup.findOne({ user: req.user._id });
      if (!profile) return res.redirect('/');
      filter = { startupId: profile._id };
    } else {
      profile = await Student.findOne({ user: req.user._id });
      if (!profile) return res.redirect('/');
      filter = { studentId: profile._id };
    }

    const payments = await Payment.find(filter)
      .sort({ createdAt: -1 })
      .limit(100)
      .populate('gigId', 'title budget status')
      .populate('startupId', 'name')
      .populate('studentId', 'name')
      .lean();

    const totals = payments.reduce(
      (acc, p) => {
        if (p.status === 'escrow_held') acc.escrowHeld += p.amount;
        if (p.status === 'released') {
          acc.released += req.user.type === 'student' ? p.netPayout : p.amount;
          acc.fees += p.platformFee;
        }
        if (p.status === 'refunded') acc.refunded += p.amount;
        if (p.status === 'failed') acc.failedCount += 1;
        return acc;
      },
      { escrowHeld: 0, released: 0, refunded: 0, fees: 0, failedCount: 0 }
    );

    res.render('payments/dashboard', {
      payments,
      totals,
      gatewayInfo: gateway.getGatewayInfo(),
      profile,
    });
  })
);

// Render checkout page to fund a gig in escrow (Startup only)
router.get(
  '/checkout/:gigId',
  isLoggedIn,
  isStartup,
  validateObjectId('gigId'),
  wrapAsync(async (req, res) => {
    const startup = await Startup.findOne({ user: req.user._id });
    const gig = await Gig.findOne({ _id: req.params.gigId, startupId: startup._id }).populate(
      'assignedStudentId',
      'name email'
    );
    if (!gig) {
      return res.status(404).render('error', { statusCode: 404, message: 'Gig not found for your startup.' });
    }
    const existing = await Payment.findOne({
      gigId: gig._id,
      status: { $in: ['escrow_held', 'released'] },
    }).lean();
    if (existing) {
      req.flash('success', 'Escrow is already funded for this gig.');
      return res.redirect(`/payments/${existing._id}/receipt`);
    }

    const split = gateway.calculateFeeSplit(gig.budget);
    res.render('payments/checkout', {
      gig,
      startup,
      split,
      gatewayInfo: gateway.getGatewayInfo(),
    });
  })
);

// Step 1: Create an escrow payment order (supports idempotency key)
router.post(
  '/orders',
  isLoggedIn,
  isStartup,
  wrapAsync(async (req, res) => {
    const { gigId, idempotencyKey } = req.body;
    if (idempotencyKey) {
      const existingByKey = await Payment.findOne({ idempotencyKey });
      if (existingByKey) {
        return res.status(200).json({ order: existingByKey, idempotentReplay: true });
      }
    }

    const startup = await Startup.findOne({ user: req.user._id });
    const gig = await Gig.findOne({ _id: gigId, startupId: startup._id });
    if (!gig) {
      return res.status(404).json({ error: 'Gig not found for startup' });
    }

    const activePayment = await Payment.findOne({
      gigId: gig._id,
      status: { $in: ['escrow_held', 'released'] },
    });
    if (activePayment) {
      return res.status(409).json({
        error: 'Gig already has an active or released escrow payment',
        paymentId: activePayment._id,
      });
    }

    let student = null;
    if (gig.assignedStudentId) {
      student = await Student.findById(gig.assignedStudentId);
    } else {
      const accepted = await Application.findOne({ gigId: gig._id, status: 'accepted' });
      if (accepted) student = await Student.findById(accepted.studentId);
    }

    const order = gateway.createOrder({ amount: gig.budget, currency: 'INR', gigId: gig._id });

    const payment = new Payment({
      orderId: order.orderId,
      receiptNumber: order.receiptNumber,
      idempotencyKey: idempotencyKey || undefined,
      gateway: order.gateway,
      gigId: gig._id,
      startupId: startup._id,
      studentId: student ? student._id : null,
      payerUserId: req.user._id,
      payeeUserId: student ? student.user : null,
      amount: order.amount,
      currency: order.currency,
      platformFee: order.platformFee,
      netPayout: order.netPayout,
      status: 'created',
      auditLog: [
        {
          event: 'order.created',
          status: 'created',
          note: `Escrow order created (${order.gateway}, fee ${order.feePercent}%)`,
        },
      ],
    });
    await payment.save();

    res.status(201).json({ order: payment, idempotentReplay: false });
  })
);

// Step 2: Charge & verify HMAC signature to hold funds in escrow (JSON or form POST)
router.post(
  '/charge',
  isLoggedIn,
  isStartup,
  wrapAsync(async (req, res) => {
    const wantsJson = req.xhr || req.headers.accept?.includes('application/json') || req.is('application/json');
    const startup = await Startup.findOne({ user: req.user._id });
    const {
      gigId,
      orderId,
      method = 'upi',
      cardLast4 = '',
      simulateFailure = false,
      idempotencyKey,
    } = req.body;

    let payment = null;
    if (orderId) {
      payment = await Payment.findOne({ orderId, startupId: startup._id });
    } else if (idempotencyKey) {
      payment = await Payment.findOne({ idempotencyKey, startupId: startup._id });
    }

    if (!payment && gigId) {
      const gig = await Gig.findOne({ _id: gigId, startupId: startup._id });
      if (!gig) {
        if (wantsJson) return res.status(404).json({ error: 'Gig not found' });
        req.flash('error', 'Gig not found.');
        return res.redirect('/payments');
      }
      const existingActive = await Payment.findOne({
        gigId: gig._id,
        status: { $in: ['escrow_held', 'released'] },
      });
      if (existingActive) {
        if (wantsJson) return res.status(200).json({ payment: existingActive, alreadyFunded: true });
        req.flash('success', 'Gig escrow is already funded.');
        return res.redirect(`/payments/${existingActive._id}/receipt`);
      }

      const student = gig.assignedStudentId ? await Student.findById(gig.assignedStudentId) : null;
      const order = gateway.createOrder({ amount: gig.budget, currency: 'INR', gigId: gig._id });
      payment = new Payment({
        orderId: order.orderId,
        receiptNumber: order.receiptNumber,
        idempotencyKey: idempotencyKey || undefined,
        gateway: order.gateway,
        gigId: gig._id,
        startupId: startup._id,
        studentId: student ? student._id : null,
        payerUserId: req.user._id,
        payeeUserId: student ? student.user : null,
        amount: order.amount,
        currency: order.currency,
        platformFee: order.platformFee,
        netPayout: order.netPayout,
        status: 'created',
        auditLog: [{ event: 'order.created', status: 'created', note: 'Escrow order initialized at checkout' }],
      });
      await payment.save();
    }

    if (!payment) {
      if (wantsJson) return res.status(404).json({ error: 'Payment order not found' });
      req.flash('error', 'Payment order not found.');
      return res.redirect('/payments');
    }

    if (payment.status === 'escrow_held' || payment.status === 'released') {
      if (wantsJson) return res.status(200).json({ payment, idempotentReplay: true });
      return res.redirect(`/payments/${payment._id}/receipt`);
    }

    const charge = gateway.processSandboxCharge({
      orderId: payment.orderId,
      method,
      simulateFailure: Boolean(simulateFailure === true || simulateFailure === 'true'),
      cardLast4: String(cardLast4 || '').trim(),
    });

    payment.method = charge.method;

    if (!charge.ok) {
      payment.status = 'failed';
      payment.failureReason = charge.failureReason;
      payment.auditLog.push({
        event: 'payment.failed',
        status: 'failed',
        note: charge.failureReason,
      });
      await payment.save();

      if (wantsJson) {
        return res.status(402).json({ error: charge.failureReason, payment });
      }
      req.flash('error', `Payment declined: ${charge.failureReason}`);
      return res.redirect(`/payments/checkout/${payment.gigId}`);
    }

    // Verify HMAC signature before marking funds held in escrow
    const validSig = gateway.verifyPaymentSignature(
      payment.orderId,
      charge.paymentId,
      charge.signature
    );
    if (!validSig) {
      payment.status = 'failed';
      payment.failureReason = 'SIGNATURE_VERIFICATION_FAILED';
      payment.auditLog.push({ event: 'signature.invalid', status: 'failed', note: 'HMAC mismatch' });
      await payment.save();
      if (wantsJson) return res.status(400).json({ error: 'Signature verification failed' });
      req.flash('error', 'Payment signature verification failed.');
      return res.redirect(`/payments/checkout/${payment.gigId}`);
    }

    payment.paymentId = charge.paymentId;
    payment.signature = charge.signature;
    payment.status = 'escrow_held';
    payment.paidAt = charge.paidAt;
    payment.failureReason = '';
    payment.auditLog.push({
      event: 'payment.escrow_held',
      status: 'escrow_held',
      note: `Captured via ${charge.method} (HMAC-SHA256 verified)`,
    });
    await payment.save();

    await sendEmail(
      startup.email,
      `Escrow Funded — Receipt ${payment.receiptNumber}`,
      `<p>INR ${payment.amount} is safely held in escrow for order ${payment.orderId}.</p>`
    );

    if (wantsJson) {
      return res.status(200).json({ ok: true, payment });
    }
    req.flash('success', `₹${payment.amount} funded into escrow! Receipt: ${payment.receiptNumber}`);
    res.redirect(`/payments/${payment._id}/receipt`);
  })
);

// Explicit signature verification endpoint (for Razorpay/Stripe style callback verification)
router.post(
  '/verify',
  isLoggedIn,
  wrapAsync(async (req, res) => {
    const { orderId, paymentId, signature } = req.body;
    const isValid = gateway.verifyPaymentSignature(orderId, paymentId, signature);
    if (!isValid) {
      return res.status(400).json({ verified: false, error: 'Invalid HMAC-SHA256 payment signature' });
    }
    const payment = await Payment.findOne({ orderId, paymentId });
    return res.json({ verified: true, paymentStatus: payment?.status || 'unknown' });
  })
);

// Webhook endpoint (verifies raw body with HMAC-SHA256 signature)
router.post(
  '/webhook',
  wrapAsync(async (req, res) => {
    const signature = req.get('x-gignite-signature') || '';
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    if (!gateway.verifyWebhookSignature(rawBody, signature)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    const { event, orderId, paymentId, reason } = req.body;
    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ error: 'Order not found' });
    }

    if (event === 'payment.captured' && payment.status === 'created') {
      payment.paymentId = paymentId || payment.paymentId;
      payment.status = 'escrow_held';
      payment.paidAt = new Date();
    } else if (event === 'payment.disputed' && payment.status === 'escrow_held') {
      payment.status = 'disputed';
    } else if (event === 'payment.failed' && payment.status === 'created') {
      payment.status = 'failed';
      payment.failureReason = reason || 'Webhook reported failure';
    }

    payment.auditLog.push({
      event: `webhook.${event || 'unknown'}`,
      status: payment.status,
      note: reason || 'Verified webhook processed',
    });
    await payment.save();
    res.json({ ok: true, status: payment.status });
  })
);

// Release escrow payout to assigned student (Startup owner only)
router.post(
  '/:id/release',
  isLoggedIn,
  isStartup,
  validateObjectId('id'),
  wrapAsync(async (req, res) => {
    const wantsJson = req.xhr || req.headers.accept?.includes('application/json');
    const startup = await Startup.findOne({ user: req.user._id });
    const payment = await Payment.findOne({ _id: req.params.id, startupId: startup._id });
    if (!payment) {
      if (wantsJson) return res.status(404).json({ error: 'Payment not found' });
      return res.status(404).render('error', { statusCode: 404, message: 'Payment not found.' });
    }
    if (payment.status !== 'escrow_held') {
      if (wantsJson) return res.status(400).json({ error: `Cannot release payment in status "${payment.status}"` });
      req.flash('error', `Cannot release payment in status "${payment.status}".`);
      return res.redirect(`/payments/${payment._id}/receipt`);
    }

    const gig = await Gig.findById(payment.gigId);
    let studentId = payment.studentId || gig?.assignedStudentId;
    if (!studentId) {
      const accepted = await Application.findOne({ gigId: payment.gigId, status: 'accepted' });
      studentId = accepted?.studentId || null;
    }
    if (!studentId) {
      if (wantsJson) return res.status(400).json({ error: 'Assign a student before releasing escrow' });
      req.flash('error', 'Accept/assign a student to this gig before releasing escrow.');
      return res.redirect(`/payments/${payment._id}/receipt`);
    }

    const student = await Student.findById(studentId);
    payment.studentId = student._id;
    payment.payeeUserId = student.user;
    payment.status = 'released';
    payment.releasedAt = new Date();
    payment.auditLog.push({
      event: 'escrow.released',
      status: 'released',
      note: `Released INR ${payment.netPayout} to ${student.name} (platform fee INR ${payment.platformFee})`,
    });
    await payment.save();

    await Promise.all([
      Gig.findByIdAndUpdate(payment.gigId, { status: 'completed', isCompleted: true, assignedStudentId: student._id }),
      Student.findByIdAndUpdate(student._id, { $inc: { totalEarned: payment.netPayout } }),
      Startup.findByIdAndUpdate(startup._id, { $inc: { totalSpent: payment.amount } }),
    ]);

    await sendEmail(
      student.email,
      `Payout Released — ₹${payment.netPayout}`,
      `<p>₹${payment.netPayout} has been released for <b>${gig?.title || 'your gig'}</b>.</p>`
    );

    if (wantsJson) return res.json({ ok: true, payment });
    req.flash('success', `Released ₹${payment.netPayout} to ${student.name} (Platform fee: ₹${payment.platformFee}).`);
    res.redirect(`/payments/${payment._id}/receipt`);
  })
);

// Refund escrow back to startup (Startup owner only)
router.post(
  '/:id/refund',
  isLoggedIn,
  isStartup,
  validateObjectId('id'),
  wrapAsync(async (req, res) => {
    const wantsJson = req.xhr || req.headers.accept?.includes('application/json');
    const startup = await Startup.findOne({ user: req.user._id });
    const payment = await Payment.findOne({ _id: req.params.id, startupId: startup._id });
    if (!payment) {
      if (wantsJson) return res.status(404).json({ error: 'Payment not found' });
      return res.status(404).render('error', { statusCode: 404, message: 'Payment not found.' });
    }
    if (!['escrow_held', 'disputed'].includes(payment.status)) {
      if (wantsJson) return res.status(400).json({ error: `Cannot refund payment in status "${payment.status}"` });
      req.flash('error', `Cannot refund payment in status "${payment.status}".`);
      return res.redirect(`/payments/${payment._id}/receipt`);
    }

    const reason = req.body.reason || 'Refunded by startup prior to completion';
    const refund = gateway.processRefund({
      paymentId: payment.paymentId,
      amount: payment.amount,
      reason,
    });

    payment.refundId = refund.refundId;
    payment.status = 'refunded';
    payment.refundedAt = refund.refundedAt;
    payment.auditLog.push({
      event: 'escrow.refunded',
      status: 'refunded',
      note: `${reason} (${refund.refundId})`,
    });
    await payment.save();
    await Gig.findByIdAndUpdate(payment.gigId, { status: 'cancelled' });

    if (wantsJson) return res.json({ ok: true, payment });
    req.flash('success', `Refunded ₹${payment.amount} (${refund.refundId}).`);
    res.redirect(`/payments/${payment._id}/receipt`);
  })
);

// Payment receipt (payer or payee only)
router.get(
  '/:id/receipt',
  isLoggedIn,
  validateObjectId('id'),
  wrapAsync(async (req, res) => {
    const payment = await Payment.findById(req.params.id)
      .populate('gigId')
      .populate('startupId')
      .populate('studentId');
    if (!payment) {
      return res.status(404).render('error', { statusCode: 404, message: 'Receipt not found.' });
    }
    const isParticipant =
      payment.payerUserId.equals(req.user._id) ||
      (payment.payeeUserId && payment.payeeUserId.equals(req.user._id));
    if (!isParticipant) {
      return res.status(403).render('error', {
        statusCode: 403,
        message: 'You are not authorized to view this payment receipt.',
      });
    }
    res.render('payments/receipt', { payment });
  })
);

module.exports = router;

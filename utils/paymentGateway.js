const crypto = require('crypto');
const config = require('./config');

const VALID_METHODS = new Set([
  'sandbox_escrow',
  'upi',
  'card',
  'netbanking',
  'wallet',
]);

function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function generateReceiptNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RCPT-GIG-${datePart}-${rand}`;
}

function calculateFeeSplit(amount, feePercent = config.payment.platformFeePercent) {
  const gross = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(gross) || gross <= 0) {
    throw new Error('Payment amount must be a positive number');
  }
  const platformFee = Math.round((gross * feePercent) / 100 * 100) / 100;
  const netPayout = Math.round((gross - platformFee) * 100) / 100;
  return {
    amount: gross,
    feePercent,
    platformFee,
    netPayout,
  };
}

function hmacDigest(payload, secret = config.payment.webhookSecret) {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

function timingSafeCompare(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function signPaymentPayload(orderId, paymentId) {
  return hmacDigest(`${orderId}|${paymentId}`);
}

function verifyPaymentSignature(orderId, paymentId, signature) {
  const expected = signPaymentPayload(orderId, paymentId);
  return timingSafeCompare(expected, signature);
}

function signWebhookPayload(rawBody) {
  const text = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody);
  return hmacDigest(text);
}

function verifyWebhookSignature(rawBody, signature) {
  const expected = signWebhookPayload(rawBody);
  return timingSafeCompare(expected, signature);
}

function getActiveGateway() {
  if (
    config.payment.mode === 'razorpay' &&
    config.payment.razorpayKeyId &&
    config.payment.razorpayKeySecret
  ) {
    return 'razorpay';
  }
  if (config.payment.mode === 'stripe' && config.payment.stripeSecretKey) {
    return 'stripe';
  }
  return 'sandbox';
}

function createOrder({ amount, currency = 'INR', gigId, receipt = null }) {
  const split = calculateFeeSplit(amount);
  const orderId = generateId('order_gignite');
  const gateway = getActiveGateway();
  const receiptNumber = receipt || generateReceiptNumber();

  return {
    orderId,
    gateway,
    currency: String(currency).toUpperCase(),
    gigId: String(gigId),
    receiptNumber,
    ...split,
    status: 'created',
    createdAt: new Date(),
  };
}

function processSandboxCharge({ orderId, method = 'sandbox_escrow', simulateFailure = false, cardLast4 = '' }) {
  const normalizedMethod = VALID_METHODS.has(method) ? method : 'sandbox_escrow';

  if (simulateFailure || cardLast4 === '0000') {
    return {
      ok: false,
      gateway: getActiveGateway(),
      method: normalizedMethod,
      orderId,
      paymentId: null,
      signature: '',
      failureReason:
        cardLast4 === '0000'
          ? 'CARD_DECLINED: Test card ending in 0000 triggers simulated decline'
          : 'INSUFFICIENT_FUNDS: Simulated payment failure',
    };
  }

  const paymentId = generateId('pay_gignite');
  const signature = signPaymentPayload(orderId, paymentId);

  return {
    ok: true,
    gateway: getActiveGateway(),
    method: normalizedMethod,
    orderId,
    paymentId,
    signature,
    paidAt: new Date(),
  };
}

function processRefund({ paymentId, amount, reason = 'Gig cancelled or refunded' }) {
  return {
    ok: true,
    refundId: generateId('rfnd_gignite'),
    paymentId,
    amount: Math.round(Number(amount) * 100) / 100,
    reason,
    refundedAt: new Date(),
  };
}

function getGatewayInfo() {
  return {
    activeGateway: getActiveGateway(),
    mode: config.payment.mode,
    platformFeePercent: config.payment.platformFeePercent,
    supportedMethods: Array.from(VALID_METHODS),
    signatureAlgorithm: 'HMAC-SHA256',
    currency: 'INR',
  };
}

module.exports = {
  calculateFeeSplit,
  createOrder,
  signPaymentPayload,
  verifyPaymentSignature,
  signWebhookPayload,
  verifyWebhookSignature,
  processSandboxCharge,
  processRefund,
  generateReceiptNumber,
  getActiveGateway,
  getGatewayInfo,
  VALID_METHODS,
};

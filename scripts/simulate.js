/**
 * StartUpHire (Gignite) — 35+ End-to-End Simulations & Performance Benchmarks
 * Runs against a live Express HTTP server + MongoDB (1,200+ gigs seeded).
 * Usage:
 *   node scripts/simulate.js
 *   MONGO_URI=mongodb://127.0.0.1:27018/SUHire node scripts/simulate.js
 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { performance } = require('perf_hooks');
const mongoose = require('mongoose');

// Use mock email transport during automated simulations so real SMTP is never hit
process.env.EMAIL_MODE = 'mock';
process.env.PAYMENT_MODE = 'sandbox';

const config = require('../utils/config');
const gateway = require('../utils/paymentGateway');
const sendEmail = require('../utils/emailSender');
const { isCloudinaryEnabled } = require('../cloudinary/index');
const { createApp, connectDb } = require('../app');
const { seedDatabase } = require('../seeds');

const User = require('../models/User');
const Startup = require('../models/Startup');
const Student = require('../models/Student');
const Gig = require('../models/Gig');
const Application = require('../models/Application');
const Submission = require('../models/Submission');
const Review = require('../models/Review');
const Message = require('../models/Message');
const Payment = require('../models/Payment');

// Simple cookie-jar HTTP client using Node built-in fetch (Node 22+)
class SessionClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }
  _cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
  _captureCookies(res) {
    const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const sc of setCookies) {
      const pair = sc.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) this.cookies.set(pair.slice(0, idx).trim(), pair.slice(idx + 1).trim());
    }
  }
  async request(urlPath, { method = 'GET', headers = {}, body = null, json = null, form = null, redirect = 'manual' } = {}) {
    const h = { ...headers };
    const ck = this._cookieHeader();
    if (ck) h.Cookie = ck;
    let payload = body;
    if (json !== null) {
      h['Content-Type'] = 'application/json';
      h.Accept = 'application/json';
      payload = JSON.stringify(json);
    } else if (form !== null) {
      h['Content-Type'] = 'application/x-www-form-urlencoded';
      payload = new URLSearchParams(form).toString();
    }
    const res = await fetch(`${this.baseUrl}${urlPath}`, { method, headers: h, body: payload, redirect });
    this._captureCookies(res);
    const text = await res.text();
    let parsedJson = null;
    try {
      parsedJson = JSON.parse(text);
    } catch (_) {
      // non-JSON response
    }
    return { status: res.status, headers: res.headers, text, json: parsedJson, location: res.headers.get('location') || '' };
  }
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(Math.floor((p / 100) * sortedArr.length), sortedArr.length - 1);
  return Math.round(sortedArr[idx] * 100) / 100;
}

async function runLoadTest(baseUrl, urlPath, { totalRequests = 100, concurrency = 25 } = {}) {
  const latencies = [];
  let errors = 0;
  let nextIdx = 0;
  const started = performance.now();

  async function worker() {
    while (true) {
      const i = nextIdx++;
      if (i >= totalRequests) break;
      const t0 = performance.now();
      try {
        const res = await fetch(`${baseUrl}${urlPath}`);
        await res.text();
        if (res.status >= 400) errors += 1;
      } catch (_) {
        errors += 1;
      }
      latencies.push(performance.now() - t0);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const totalMs = performance.now() - started;
  latencies.sort((a, b) => a - b);
  const avg = latencies.reduce((a, b) => a + b, 0) / latencies.length;

  return {
    endpoint: urlPath,
    totalRequests,
    concurrency,
    errors,
    durationMs: Math.round(totalMs),
    rps: Math.round((totalRequests / (totalMs / 1000)) * 10) / 10,
    minMs: Math.round(latencies[0] * 100) / 100,
    avgMs: Math.round(avg * 100) / 100,
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
  };
}

async function main() {
  const results = [];
  let passed = 0;
  let failed = 0;

  async function sim(id, name, fn) {
    const t0 = performance.now();
    try {
      const detail = await fn();
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      passed += 1;
      results.push({ id, name, status: 'PASS', ms, detail: detail || '' });
      console.log(`  [PASS] #${String(id).padStart(2, '0')} ${name} (${ms}ms) ${detail ? '— ' + detail : ''}`);
    } catch (err) {
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      failed += 1;
      results.push({ id, name, status: 'FAIL', ms, detail: err.message });
      console.error(`  [FAIL] #${String(id).padStart(2, '0')} ${name} — ${err.message}`);
    }
  }

  await connectDb(config.mongoUri);
  await Promise.all([
    User.syncIndexes(),
    Startup.syncIndexes(),
    Student.syncIndexes(),
    Gig.syncIndexes(),
    Application.syncIndexes(),
    Submission.syncIndexes(),
    Review.syncIndexes(),
    Message.syncIndexes(),
    Payment.syncIndexes(),
  ]);

  const seedSummary = await seedDatabase({ scale: process.env.SEED_SCALE || 'full', quiet: false });
  sendEmail.clearSentLog();

  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  console.log(`\nRunning simulations against ${baseUrl}\n`);

  const anon = new SessionClient(baseUrl);
  const startupClient = new SessionClient(baseUrl);
  const studentClient = new SessionClient(baseUrl);
  const student2Client = new SessionClient(baseUrl);

  let startupId, startupUserId, studentId, studentUserId, student2Id;
  let testGigId, testGig2Id, testAppId, testApp2Id, testOrder, heldPayment, refundPayment;

  // --- A. DATA SCALE VERIFICATION ---
  await sim(1, 'Seed volume check (1,000+ gigs & linked entities)', async () => {
    const [gigs, startups, students, apps, subs, revs, msgs, pays] = await Promise.all([
      Gig.countDocuments(),
      Startup.countDocuments(),
      Student.countDocuments(),
      Application.countDocuments(),
      Submission.countDocuments(),
      Review.countDocuments(),
      Message.countDocuments(),
      Payment.countDocuments(),
    ]);
    assert(gigs >= 1000, `Expected >=1000 gigs, got ${gigs}`);
    return `${gigs} gigs, ${startups} startups, ${students} students, ${apps} apps, ${subs} subs, ${revs} reviews, ${msgs} msgs, ${pays} payments`;
  });

  await sim(2, 'Health endpoint & payment gateway metadata', async () => {
    const res = await anon.request('/api/health');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.status, 'ok');
    assert.strictEqual(res.json.paymentGateway.signatureAlgorithm, 'HMAC-SHA256');
    return `gateway=${res.json.paymentGateway.activeGateway}, fee=${res.json.paymentGateway.platformFeePercent}%`;
  });

  await sim(3, 'Platform stats aggregation API', async () => {
    const res = await anon.request('/api/stats');
    assert.strictEqual(res.status, 200);
    assert(res.json.gigs >= 1000);
    assert(res.json.paymentsByStatus.length >= 2);
    return `openGigs=${res.json.openGigs}, statuses=${res.json.paymentsByStatus.map((s) => s._id).join('/')}`;
  });

  // --- B. AUTH & RBAC ---
  await sim(4, 'Register new startup account & auto-login', async () => {
    const res = await startupClient.request('/register/startup', {
      method: 'POST',
      form: {
        name: 'SimRocket Labs',
        email: 'simrocket@example.com',
        industry: 'AI & ML',
        username: 'sim_startup_1',
        password: 'StrongPassword123!',
        description: 'Automated test startup for StartUpHire simulations.',
      },
    });
    assert.strictEqual(res.status, 302);
    assert(res.location.startsWith('/startups/'), `Unexpected redirect: ${res.location}`);
    startupId = res.location.split('/')[2];
    const st = await Startup.findById(startupId);
    startupUserId = String(st.user);
    return `startupId=${startupId}`;
  });

  await sim(5, 'Register primary student account & auto-login', async () => {
    const res = await studentClient.request('/register/student', {
      method: 'POST',
      form: {
        name: 'Sim Builder One',
        email: 'simstudent1@example.com',
        institute: 'NIT Warangal',
        username: 'sim_student_1',
        password: 'StrongPassword123!',
      },
    });
    assert.strictEqual(res.status, 302);
    assert(res.location.startsWith('/students/'));
    studentId = res.location.split('/')[2];
    const s = await Student.findById(studentId);
    studentUserId = String(s.user);
    return `studentId=${studentId}`;
  });

  await sim(6, 'Register competing student account', async () => {
    const res = await student2Client.request('/register/student', {
      method: 'POST',
      form: {
        name: 'Sim Builder Two',
        email: 'simstudent2@example.com',
        institute: 'IIT Hyderabad',
        username: 'sim_student_2',
        password: 'StrongPassword123!',
      },
    });
    assert.strictEqual(res.status, 302);
    student2Id = res.location.split('/')[2];
    return `student2Id=${student2Id}`;
  });

  await sim(7, 'Reject invalid password login attempt', async () => {
    const bad = new SessionClient(baseUrl);
    const res = await bad.request('/login', {
      method: 'POST',
      form: { username: 'sim_student_1', password: 'WrongPassword!' },
    });
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.location, '/login');
    return 'Redirected to /login on bad credentials';
  });

  await sim(8, 'Block unauthenticated access to protected escrow wallet', async () => {
    const res = await anon.request('/payments', { headers: { Accept: 'application/json' } });
    assert.strictEqual(res.status, 401);
    return 'HTTP 401 returned';
  });

  await sim(9, 'Block cross-user editProfile access (RBAC isOwner)', async () => {
    const res = await student2Client.request(`/students/${studentId}/editProfile`, {
      headers: { Accept: 'application/json' },
    });
    assert.strictEqual(res.status, 403);
    return 'HTTP 403 returned';
  });

  await sim(10, 'Block student from startup-only escrow order endpoint', async () => {
    const res = await studentClient.request('/payments/orders', {
      method: 'POST',
      json: { gigId: new mongoose.Types.ObjectId().toString() },
    });
    assert.strictEqual(res.status, 403);
    return 'HTTP 403 returned';
  });

  // --- C. MARKETPLACE CRUD & LIFECYCLE ---
  await sim(11, 'Startup creates a new gig (primary escrow test gig)', async () => {
    const res = await startupClient.request(`/startups/${startupId}/postGig`, {
      method: 'POST',
      form: {
        title: 'Sim Escrow React Payment Dashboard',
        description: 'Build a real-time escrow ledger dashboard using React, Node.js, and MongoDB.',
        budget: '10000',
        deadline: new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10),
        skills: 'React',
      },
    });
    assert.strictEqual(res.status, 302);
    testGigId = res.location.split('/')[4];
    const gig = await Gig.findById(testGigId);
    assert(gig && gig.budget === 10000);
    return `gigId=${testGigId}, budget=INR 10000`;
  });

  await sim(12, 'Startup creates second gig (for refund lifecycle test)', async () => {
    const res = await startupClient.request(`/startups/${startupId}/postGig`, {
      method: 'POST',
      form: {
        title: 'Sim Refundable Prototype Gig',
        description: 'Short prototype gig used to verify full escrow refund lifecycle.',
        budget: '6000',
        deadline: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10),
        skills: 'Node.js',
      },
    });
    assert.strictEqual(res.status, 302);
    testGig2Id = res.location.split('/')[4];
    return `gig2Id=${testGig2Id}, budget=INR 6000`;
  });

  await sim(13, 'Gig search, skill filter, budget filter & pagination', async () => {
    const res = await anon.request('/gigs?q=React&skill=React&status=open&minBudget=5000&format=json&page=1&limit=10');
    assert.strictEqual(res.status, 200);
    assert(res.json.gigs.length > 0 && res.json.gigs.length <= 10);
    assert(res.json.gigs.every((g) => g.budget >= 5000 && g.skillsReq.includes('React')));
    return `matched=${res.json.total}, returned=${res.json.gigs.length}`;
  });

  await sim(14, 'Invalid ObjectId returns clean HTTP 400', async () => {
    const res = await anon.request('/gigs/not-a-valid-id', { headers: { Accept: 'application/json' } });
    assert.strictEqual(res.status, 400);
    return 'HTTP 400 returned cleanly';
  });

  await sim(15, 'Student 1 applies to gig successfully', async () => {
    const res = await studentClient.request(`/startups/${startupId}/gigs/${testGigId}/apply`, {
      method: 'POST',
      form: { coverLetter: 'Built 3 fintech dashboards with React & Node.js.' },
    });
    assert.strictEqual(res.status, 302);
    const appDoc = await Application.findOne({ gigId: testGigId, studentId });
    assert(appDoc && appDoc.status === 'pending');
    testAppId = String(appDoc._id);
    return `applicationId=${testAppId}`;
  });

  await sim(16, 'Duplicate application prevented (app + DB unique index)', async () => {
    await studentClient.request(`/startups/${startupId}/gigs/${testGigId}/apply`, {
      method: 'POST',
      form: { coverLetter: 'Duplicate try' },
    });
    const count = await Application.countDocuments({ gigId: testGigId, studentId });
    assert.strictEqual(count, 1);
    let dbBlocked = false;
    try {
      await Application.create({ startupId, gigId: testGigId, studentId });
    } catch (e) {
      dbBlocked = e.code === 11000;
    }
    assert(dbBlocked, 'Expected MongoDB E11000 duplicate key error');
    return 'App check + E11000 unique index verified';
  });

  await sim(17, 'Competing student applies & startup shortlists Student 1', async () => {
    await student2Client.request(`/startups/${startupId}/gigs/${testGigId}/apply`, {
      method: 'POST',
      form: { coverLetter: 'Interested in contributing.' },
    });
    const app2 = await Application.findOne({ gigId: testGigId, studentId: student2Id });
    testApp2Id = String(app2._id);

    await startupClient.request(`/startups/${startupId}/applications/${testAppId}/status`, {
      method: 'POST',
      form: { status: 'shortlisted' },
    });
    const updated = await Application.findById(testAppId);
    assert.strictEqual(updated.status, 'shortlisted');
    return 'status=shortlisted';
  });

  await sim(18, 'Accepting Student 1 assigns gig & auto-rejects competitor', async () => {
    await startupClient.request(`/startups/${startupId}/applications/${testAppId}/status`, {
      method: 'POST',
      form: { status: 'accepted' },
    });
    const [gig, app1, app2] = await Promise.all([
      Gig.findById(testGigId),
      Application.findById(testAppId),
      Application.findById(testApp2Id),
    ]);
    assert.strictEqual(gig.status, 'in_progress');
    assert.strictEqual(String(gig.assignedStudentId), studentId);
    assert.strictEqual(app1.status, 'accepted');
    assert.strictEqual(app2.status, 'rejected');
    return 'gig=in_progress, competitor=rejected';
  });

  await sim(19, 'Student submits deliverable; startup requests revision then approves', async () => {
    await studentClient.request(`/students/${studentId}/submissions`, {
      method: 'POST',
      form: { gigId: testGigId, externalUrl: 'https://github.com/sim/deliverable', notes: 'v1 PR ready' },
    });
    const sub = await Submission.findOne({ gigId: testGigId, studentId });
    assert(sub && sub.status === 'submitted');

    await startupClient.request(`/startups/${startupId}/submissions/${sub._id}/status`, {
      method: 'POST',
      form: { status: 'revision_requested' },
    });
    await startupClient.request(`/startups/${startupId}/submissions/${sub._id}/status`, {
      method: 'POST',
      form: { status: 'approved' },
    });
    const finalSub = await Submission.findById(sub._id);
    const gig = await Gig.findById(testGigId);
    assert.strictEqual(finalSub.status, 'approved');
    assert.strictEqual(gig.isCompleted, true);
    return 'submitted -> revision_requested -> approved';
  });

  await sim(20, 'Two-way reviews update student & startup averageRating', async () => {
    await startupClient.request(`/startups/${startupId}/reviews`, {
      method: 'POST',
      form: { gigId: testGigId, studentId, rating: '5', comment: 'Outstanding escrow dashboard!' },
    });
    await studentClient.request(`/students/${studentId}/reviews`, {
      method: 'POST',
      form: { gigId: testGigId, startupId, rating: '4', comment: 'Great specs and timely replies.' },
    });
    const [st, s] = await Promise.all([Startup.findById(startupId), Student.findById(studentId)]);
    assert.strictEqual(s.averageRating, 5);
    assert.strictEqual(st.averageRating, 4);
    return `studentAvg=${s.averageRating}, startupAvg=${st.averageRating}`;
  });

  // --- D. MESSAGING ---
  await sim(21, 'Student sends message in gig thread', async () => {
    const res = await studentClient.request(`/messages/gig/${testGigId}`, {
      method: 'POST',
      json: { receiverId: startupUserId, content: 'Hello! I have pushed the final dashboard build.' },
    });
    assert.strictEqual(res.status, 201);
    assert.strictEqual(res.json.message.read, false);
    return 'Message persisted (unread)';
  });

  await sim(22, 'Startup opens thread & marks incoming message as read', async () => {
    const inbox = await startupClient.request('/messages');
    assert.strictEqual(inbox.status, 200);
    assert(inbox.text.includes('Sim Escrow React Payment Dashboard'));
    await startupClient.request(`/messages/gig/${testGigId}`);
    const unread = await Message.countDocuments({ gigId: testGigId, receiverId: startupUserId, read: false });
    assert.strictEqual(unread, 0);
    return 'Unread count cleared to 0';
  });

  await sim(23, 'Startup replies inside same gig thread', async () => {
    const res = await startupClient.request(`/messages/gig/${testGigId}`, {
      method: 'POST',
      json: { receiverId: studentUserId, content: 'Verified! Releasing escrow payout now.' },
    });
    assert.strictEqual(res.status, 201);
    const total = await Message.countDocuments({ gigId: testGigId });
    assert.strictEqual(total, 2);
    return `threadMessages=${total}`;
  });

  // --- E. ESCROW PAYMENT GATEWAY ---
  await sim(24, 'Fee split calculation accuracy (5% platform fee)', async () => {
    const split = gateway.calculateFeeSplit(10000);
    assert.strictEqual(split.platformFee, 500);
    assert.strictEqual(split.netPayout, 9500);
    return `gross=10000, fee=${split.platformFee}, net=${split.netPayout}`;
  });

  await sim(25, 'Create escrow order with idempotency key', async () => {
    const res = await startupClient.request('/payments/orders', {
      method: 'POST',
      json: { gigId: testGigId, idempotencyKey: 'sim-idem-key-001' },
    });
    assert.strictEqual(res.status, 201);
    assert.strictEqual(res.json.idempotentReplay, false);
    assert.strictEqual(res.json.order.status, 'created');
    testOrder = res.json.order;
    return `orderId=${testOrder.orderId}`;
  });

  await sim(26, 'Idempotency key replay returns original order (no duplicate)', async () => {
    const res = await startupClient.request('/payments/orders', {
      method: 'POST',
      json: { gigId: testGigId, idempotencyKey: 'sim-idem-key-001' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.idempotentReplay, true);
    assert.strictEqual(res.json.order.orderId, testOrder.orderId);
    return 'Zero duplicate order created';
  });

  await sim(27, 'Simulated declined card (0000) returns HTTP 402 & audit log', async () => {
    const res = await startupClient.request('/payments/charge', {
      method: 'POST',
      json: { orderId: testOrder.orderId, method: 'card', cardLast4: '0000' },
    });
    assert.strictEqual(res.status, 402);
    assert.strictEqual(res.json.payment.status, 'failed');
    assert(res.json.payment.auditLog.some((a) => a.event === 'payment.failed'));
    return 'HTTP 402, status=failed';
  });

  await sim(28, 'Successful UPI escrow charge with HMAC-SHA256 verification', async () => {
    const res = await startupClient.request('/payments/charge', {
      method: 'POST',
      json: { orderId: testOrder.orderId, method: 'upi' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.payment.status, 'escrow_held');
    assert(res.json.payment.paymentId.startsWith('pay_gignite_'));
    assert(res.json.payment.signature.length === 64);
    heldPayment = res.json.payment;
    return `paymentId=${heldPayment.paymentId}, status=escrow_held`;
  });

  await sim(29, 'Payment signature verify endpoint accepts genuine HMAC', async () => {
    const res = await startupClient.request('/payments/verify', {
      method: 'POST',
      json: { orderId: heldPayment.orderId, paymentId: heldPayment.paymentId, signature: heldPayment.signature },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.verified, true);
    return 'HMAC-SHA256 verified=true';
  });

  await sim(30, 'Tampered HMAC signature rejected with HTTP 400', async () => {
    const res = await startupClient.request('/payments/verify', {
      method: 'POST',
      json: { orderId: heldPayment.orderId, paymentId: heldPayment.paymentId, signature: 'deadbeef'.repeat(8) },
    });
    assert.strictEqual(res.status, 400);
    assert.strictEqual(res.json.verified, false);
    return 'Timing-safe compare rejected tampered signature';
  });

  await sim(31, 'Webhook rejects invalid signature (401) & processes valid HMAC (200)', async () => {
    const payload = JSON.stringify({ event: 'payment.disputed', orderId: heldPayment.orderId, reason: 'Check webhook' });
    const badRes = await anon.request('/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gignite-signature': 'invalid_sig' },
      body: payload,
    });
    assert.strictEqual(badRes.status, 401);

    const validOrderRes = await startupClient.request('/payments/orders', {
      method: 'POST',
      json: { gigId: testGig2Id, idempotencyKey: 'sim-webhook-gig2' },
    });
    const order2Id = validOrderRes.json.order.orderId;
    const hookBody = JSON.stringify({ event: 'payment.captured', orderId: order2Id, paymentId: 'pay_wh_test_001' });
    const goodSig = gateway.signWebhookPayload(hookBody);
    const goodRes = await anon.request('/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gignite-signature': goodSig },
      body: hookBody,
    });
    assert.strictEqual(goodRes.status, 200);
    assert.strictEqual(goodRes.json.status, 'escrow_held');
    refundPayment = await Payment.findOne({ orderId: order2Id });
    return 'bad=401, valid=200 (escrow_held)';
  });

  await sim(32, 'Release escrow payout updates student earned & startup spent totals', async () => {
    const res = await startupClient.request(`/payments/${heldPayment._id}/release`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.json.payment.status, 'released');
    const [s, st] = await Promise.all([Student.findById(studentId), Startup.findById(startupId)]);
    assert.strictEqual(s.totalEarned, 9500);
    assert.strictEqual(st.totalSpent, 10000);
    return `studentEarned=INR ${s.totalEarned}, startupSpent=INR ${st.totalSpent}`;
  });

  await sim(33, 'Refund escrow marks payment refunded, cancels gig & blocks double-refund', async () => {
    const r1 = await startupClient.request(`/payments/${refundPayment._id}/refund`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      json: { reason: 'Project scope cancelled' },
    });
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r1.json.payment.status, 'refunded');
    assert(r1.json.payment.refundId.startsWith('rfnd_gignite_'));
    const g2 = await Gig.findById(testGig2Id);
    assert.strictEqual(g2.status, 'cancelled');

    const r2 = await startupClient.request(`/payments/${refundPayment._id}/refund`, {
      method: 'POST',
      headers: { Accept: 'application/json' },
    });
    assert.strictEqual(r2.status, 400);
    return `refundId=${r1.json.payment.refundId}, doubleRefund=400`;
  });

  await sim(34, 'Unauthorized user blocked from viewing another receipt (403)', async () => {
    const res = await student2Client.request(`/payments/${heldPayment._id}/receipt`, {
      headers: { Accept: 'application/json' },
    });
    assert.strictEqual(res.status, 403);
    const ownerRes = await studentClient.request(`/payments/${heldPayment._id}/receipt`);
    assert.strictEqual(ownerRes.status, 200);
    return 'non-participant=403, payee=200';
  });

  await sim(35, 'Storage fallback & mock email notifications active', async () => {
    const log = sendEmail.getSentLog();
    assert(log.length >= 4, `Expected >=4 logged emails, got ${log.length}`);
    const storageLabel = process.env.CLOUDINARY_CLOUD_NAME ? 'cloudinary_configured' : 'local_disk_fallback';
    return `emailsLogged=${log.length}, mode=mock, storage=${isCloudinaryEnabled ? storageLabel : 'local_disk_fallback'}`;
  });

  // --- F. DATABASE INDEX & AGGREGATION BENCHMARKS ---
  const dbBenchmarks = {};
  await sim(36, 'MongoDB COLLSCAN vs IXSCAN benchmark on 1,200+ gigs', async () => {
    const query = { status: 'open', skillsReq: 'React', budget: { $gte: 10000 } };
    const [scanExplain, idxExplain] = await Promise.all([
      Gig.find(query).hint({ $natural: 1 }).explain('executionStats'),
      Gig.find(query).hint({ skillsReq: 1, budget: 1 }).explain('executionStats'),
    ]);
    const scanDocs = scanExplain.executionStats.totalDocsExamined;
    const idxDocs = idxExplain.executionStats.totalDocsExamined;
    const reductionPct = Math.round((1 - idxDocs / Math.max(scanDocs, 1)) * 1000) / 10;
    dbBenchmarks.gigFilter = {
      collscanDocsExamined: scanDocs,
      collscanTimeMs: scanExplain.executionStats.executionTimeMillis,
      ixscanDocsExamined: idxDocs,
      ixscanTimeMs: idxExplain.executionStats.executionTimeMillis,
      docsExaminedReductionPct: reductionPct,
    };
    return `COLLSCAN ${scanDocs} docs (${dbBenchmarks.gigFilter.collscanTimeMs}ms) -> IXSCAN ${idxDocs} docs (${dbBenchmarks.gigFilter.ixscanTimeMs}ms, -${reductionPct}% docs)`;
  });

  await sim(37, 'GMV & platform fee aggregation across seeded escrow ledger', async () => {
    const t0 = performance.now();
    const agg = await Payment.aggregate([
      {
        $group: {
          _id: '$status',
          count: { $sum: 1 },
          grossVolume: { $sum: '$amount' },
          platformFees: { $sum: '$platformFee' },
          netPayouts: { $sum: '$netPayout' },
        },
      },
    ]);
    const aggMs = Math.round((performance.now() - t0) * 100) / 100;
    const totalVolume = agg.reduce((s, x) => s + x.grossVolume, 0);
    const released = agg.find((x) => x._id === 'released') || { grossVolume: 0, platformFees: 0, count: 0 };
    dbBenchmarks.escrowAggregation = { aggMs, totalVolume, released, byStatus: agg };
    return `grossGMV=INR ${totalVolume.toLocaleString()}, releasedFees=INR ${released.platformFees.toLocaleString()} (${aggMs}ms)`;
  });

  // --- G. CONCURRENT HTTP LOAD BENCHMARKS ---
  console.log('\nRunning concurrent HTTP load benchmarks...\n');
  const httpBenchmarks = [
    await runLoadTest(baseUrl, '/api/gigs?skill=React&status=open&page=1&limit=20', { totalRequests: 120, concurrency: 25 }),
    await runLoadTest(baseUrl, '/api/stats', { totalRequests: 100, concurrency: 25 }),
    await runLoadTest(baseUrl, '/gigs?page=1', { totalRequests: 60, concurrency: 15 }),
  ];

  httpBenchmarks.forEach((b) => {
    console.log(
      `  [BENCH] ${b.endpoint} -> ${b.rps} req/s | p50=${b.p50Ms}ms p95=${b.p95Ms}ms p99=${b.p99Ms}ms | errors=${b.errors}/${b.totalRequests}`
    );
  });

  const report = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    seedSummary,
    simulations: { total: results.length, passed, failed, results },
    dbBenchmarks,
    httpBenchmarks,
  };
  const reportPath = path.join(__dirname, '..', 'simulation-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log(`\nSimulation Summary: ${passed}/${results.length} PASSED, ${failed} FAILED`);
  console.log(`Report saved to: ${reportPath}\n`);

  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();

  if (failed > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error('Fatal simulation error:', err);
  try {
    await mongoose.disconnect();
  } catch (_) {}
  process.exit(1);
});

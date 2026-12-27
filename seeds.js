const crypto = require('crypto');
const mongoose = require('mongoose');
const config = require('./utils/config');
const skillsList = require('./utils/skillsList');
const gateway = require('./utils/paymentGateway');

const User = require('./models/User');
const Student = require('./models/Student');
const Startup = require('./models/Startup');
const Gig = require('./models/Gig');
const Application = require('./models/Application');
const Submission = require('./models/Submission');
const Review = require('./models/Review');
const Message = require('./models/Message');
const Payment = require('./models/Payment');

// Deterministic PRNG (Mulberry32) so seed runs are reproducible
function createRng(seed = 20261227) {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = createRng();
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (min, max) => Math.floor(rng() * (max - min + 1)) + min;
const pickUnique = (arr, count) => {
  const copy = arr.slice();
  const out = [];
  while (out.length < count && copy.length) {
    const idx = Math.floor(rng() * copy.length);
    out.push(copy.splice(idx, 1)[0]);
  }
  return out;
};

const INDUSTRIES = [
  'FinTech', 'AI & ML', 'SaaS', 'EdTech', 'HealthTech',
  'CleanTech', 'DevTools', 'E-Commerce', 'Cybersecurity', 'Logistics',
];
const INSTITUTES = [
  'NIT Warangal', 'IIT Hyderabad', 'IIIT Hyderabad', 'BITS Pilani',
  'NIT Surathkal', 'IIT Madras', 'NIT Trichy', 'VIT Vellore',
];
const STARTUP_PREFIXES = [
  'Nova', 'Pulse', 'Vertex', 'Cloud', 'Quanta', 'Flux', 'Orbit', 'Forge',
  'Loom', 'Prism', 'Vector', 'Strata', 'Core', 'Aura', 'Nexus', 'Volt',
];
const STARTUP_SUFFIXES = [
  'Labs', 'Tech', 'AI', 'Pay', 'Grid', 'Stack', 'Flow', 'Works', 'Sync', 'Base',
];
const FIRST_NAMES = [
  'Aarav', 'Ananya', 'Rohan', 'Priya', 'Karthik', 'Sneha', 'Vikram', 'Meera',
  'Siddhant', 'Divya', 'Arjun', 'Kavya', 'Nikhil', 'Ishita', 'Dev', 'Riya',
  'Aditya', 'Tanvi', 'Varun', 'Shruti', 'Manish', 'Pooja', 'Harsh', 'Neha',
];
const LAST_NAMES = [
  'Sharma', 'Reddy', 'Patel', 'Nair', 'Singh', 'Iyer', 'Verma', 'Gupta',
  'Rao', 'Kulkarni', 'Joshi', 'Mehta', 'Desai', 'Menon', 'Kapoor', 'Choudhary',
];
const GIG_ROLES = [
  'Frontend Dashboard Build', 'REST API Microservice', 'ML Pipeline Optimization',
  'Mobile UI Prototyping', 'Payment Webhook Integration', 'Analytics ETL Script',
  'Authentication Hardening', 'Cloud Deployment Automation', 'Search Index Tuning',
  'LLM Prompt Evaluation Tool', 'Database Migration Script', 'Landing Page Redesign',
  'Automated Testing Suite', 'Data Visualization Portal', 'Real-Time Notification Service',
];
const COVER_NOTES = [
  'Built similar production features in my previous internship.',
  'Strong experience with this exact stack and ready to ship fast.',
  'I can deliver clean, tested code within the deadline.',
  'Excited about your product and attached my recent portfolio work.',
];
const REVIEW_COMMENTS = [
  'Delivered ahead of schedule with crisp documentation.',
  'Excellent engineering quality and responsive communication.',
  'Smooth collaboration and clear milestone expectations.',
  'Solid work overall; handled feedback quickly.',
  'Great experience from kickoff through escrow payout.',
];
const CHAT_LINES = [
  'Hi! Could you share the API spec or Figma link?',
  'Shared the repository access — feel free to open a draft PR.',
  'First milestone build is ready for review.',
  'Looks great! One small tweak on error handling and we are good to approve.',
  'Updated and pushed. Ready for final sign-off and escrow release.',
];

// Generate a valid passport-local-mongoose salt/hash once for demo users ("Password123!")
function buildDemoHash(password = 'Password123!') {
  const salt = crypto.randomBytes(32).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 25000, 512, 'sha256').toString('hex');
  return { salt, hash };
}

async function seedDatabase({ scale = process.env.SEED_SCALE || 'full', quiet = false } = {}) {
  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  const counts =
    scale === 'small'
      ? { startups: 10, students: 25, gigs: 60, maxAppsPerGig: 3, messages: 60 }
      : { startups: 80, students: 220, gigs: 1200, maxAppsPerGig: 4, messages: 650 };

  const startMs = Date.now();
  log(`Seeding StartUpHire (${scale} scale): ${counts.gigs} gigs, ${counts.startups} startups, ${counts.students} students...`);

  await Promise.all([
    User.deleteMany({}),
    Student.deleteMany({}),
    Startup.deleteMany({}),
    Gig.deleteMany({}),
    Application.deleteMany({}),
    Submission.deleteMany({}),
    Review.deleteMany({}),
    Message.deleteMany({}),
    Payment.deleteMany({}),
  ]);

  const { salt, hash } = buildDemoHash('Password123!');

  // 1. Users for startups & students
  const startupUserDocs = [];
  for (let i = 0; i < counts.startups; i++) {
    startupUserDocs.push({
      username: `startup_${i + 1}`,
      type: 'startup',
      salt,
      hash,
    });
  }
  const studentUserDocs = [];
  for (let i = 0; i < counts.students; i++) {
    studentUserDocs.push({
      username: `student_${i + 1}`,
      type: 'student',
      salt,
      hash,
    });
  }
  const insertedUsers = await User.collection.insertMany([...startupUserDocs, ...studentUserDocs]);
  const allUserIds = Object.values(insertedUsers.insertedIds);
  const startupUserIds = allUserIds.slice(0, counts.startups);
  const studentUserIds = allUserIds.slice(counts.startups);

  // 2. Startups
  const startupDocs = startupUserIds.map((userId, i) => {
    const name = `${STARTUP_PREFIXES[i % STARTUP_PREFIXES.length]}${STARTUP_SUFFIXES[Math.floor(i / STARTUP_PREFIXES.length) % STARTUP_SUFFIXES.length]} ${i + 1}`;
    const industry = INDUSTRIES[i % INDUSTRIES.length];
    return {
      user: userId,
      name,
      email: `founders@startup${i + 1}.example.com`,
      industry,
      website: `https://startup${i + 1}.example.com`,
      description: `${industry} startup building developer-friendly products and hiring campus engineering talent.`,
      reviews: [],
      averageRating: 0,
      reviewCount: 0,
      totalSpent: 0,
      createdAt: new Date(Date.now() - randInt(5, 180) * 86400000),
    };
  });
  const startups = await Startup.insertMany(startupDocs);

  // 3. Students
  const studentDocs = studentUserIds.map((userId, i) => {
    const first = FIRST_NAMES[i % FIRST_NAMES.length];
    const last = LAST_NAMES[Math.floor(i / FIRST_NAMES.length) % LAST_NAMES.length];
    return {
      user: userId,
      name: `${first} ${last}`,
      email: `student${i + 1}@campus.example.com`,
      institute: pick(INSTITUTES),
      resume: '',
      resumeFilename: '',
      portfolio: `https://github.com/student-${i + 1}`,
      skills: pickUnique(skillsList, randInt(3, 6)),
      reviews: [],
      averageRating: 0,
      reviewCount: 0,
      totalEarned: 0,
      createdAt: new Date(Date.now() - randInt(5, 180) * 86400000),
    };
  });
  const students = await Student.insertMany(studentDocs);

  // 4. 1,200+ Gigs
  const now = Date.now();
  const gigDocs = [];
  for (let i = 0; i < counts.gigs; i++) {
    const st = startups[i % startups.length];
    const role = pick(GIG_ROLES);
    const reqSkills = pickUnique(skillsList, randInt(2, 4));
    const r = rng();
    const status =
      r < 0.52 ? 'open' : r < 0.72 ? 'in_progress' : r < 0.92 ? 'completed' : 'cancelled';
    const createdAt = new Date(now - randInt(1, 120) * 86400000);
    const deadline = new Date(createdAt.getTime() + randInt(7, 45) * 86400000);
    const assigned =
      status === 'in_progress' || status === 'completed' ? pick(students)._id : null;

    gigDocs.push({
      startupId: st._id,
      title: `${role} #${i + 1}`,
      description: `Build and deliver a production-ready ${role.toLowerCase()} for ${st.name} (${st.industry}). Core stack includes ${reqSkills.join(', ')}. Clear specs, milestone feedback, and escrow-protected payment included.`,
      skillsReq: reqSkills,
      budget: randInt(25, 250) * 100, // INR 2,500 – 25,000
      deadline,
      status,
      isCompleted: status === 'completed',
      assignedStudentId: assigned,
      applicationCount: 0,
      createdAt,
    });
  }
  const gigs = await Gig.insertMany(gigDocs);

  // 5. Applications (unique gigId+studentId)
  const studentById = new Map(students.map((s) => [String(s._id), s]));
  const appDocs = [];
  const gigAppCounts = new Map();
  const acceptedByGig = new Map();

  for (const gig of gigs) {
    const targetApps = randInt(1, counts.maxAppsPerGig);
    const picked = pickUnique(students, targetApps);
    const assignedId = gig.assignedStudentId ? String(gig.assignedStudentId) : null;

    if (assignedId && !picked.some((s) => String(s._id) === assignedId)) {
      picked[0] = studentById.get(assignedId);
    }

    gigAppCounts.set(String(gig._id), picked.length);

    picked.forEach((student) => {
      let status = 'pending';
      if (assignedId && String(student._id) === assignedId) {
        status = 'accepted';
        acceptedByGig.set(String(gig._id), student);
      } else if (assignedId) {
        status = rng() < 0.35 ? 'shortlisted' : 'rejected';
      } else {
        const sr = rng();
        status = sr < 0.5 ? 'pending' : sr < 0.8 ? 'shortlisted' : 'rejected';
      }
      appDocs.push({
        startupId: gig.startupId,
        gigId: gig._id,
        studentId: student._id,
        coverLetter: pick(COVER_NOTES),
        proposedBudget: gig.budget,
        status,
        appliedAt: new Date(gig.createdAt.getTime() + randInt(1, 72) * 3600000),
      });
    });
  }
  await Application.insertMany(appDocs);

  // Bulk-update applicationCount on gigs
  const gigBulk = [];
  for (const [gigId, count] of gigAppCounts.entries()) {
    gigBulk.push({
      updateOne: {
        filter: { _id: new mongoose.Types.ObjectId(gigId) },
        update: { $set: { applicationCount: count } },
      },
    });
  }
  await Gig.bulkWrite(gigBulk);

  // 6. Submissions & Reviews & Escrow Payments for assigned gigs
  const startupById = new Map(startups.map((s) => [String(s._id), s]));
  const submissionDocs = [];
  const reviewDocs = [];
  const paymentDocs = [];
  const messageDocs = [];
  const studentEarnings = new Map();
  const startupSpend = new Map();
  const userRatingAgg = new Map();

  const recordRating = (userId, rating) => {
    const key = String(userId);
    const cur = userRatingAgg.get(key) || { sum: 0, count: 0 };
    cur.sum += rating;
    cur.count += 1;
    userRatingAgg.set(key, cur);
  };

  let msgBudget = counts.messages;

  for (const gig of gigs) {
    const startup = startupById.get(String(gig.startupId));
    const student = acceptedByGig.get(String(gig._id));

    if (student && (gig.status === 'in_progress' || gig.status === 'completed')) {
      // Submission
      const subStatus =
        gig.status === 'completed' ? 'approved' : rng() < 0.7 ? 'submitted' : 'revision_requested';
      submissionDocs.push({
        gigId: gig._id,
        studentId: student._id,
        startupId: startup._id,
        fileUrl: `https://github.com/gignite-demo/gig-${gig._id.toString().slice(-6)}`,
        notes: 'Deliverable ready with README and tests.',
        status: subStatus,
        submittedAt: new Date(gig.createdAt.getTime() + randInt(3, 14) * 86400000),
      });

      // Escrow Payment
      const split = gateway.calculateFeeSplit(gig.budget);
      const orderId = `order_seed_${gig._id.toString().slice(-10)}`;
      const paymentId = `pay_seed_${gig._id.toString().slice(-10)}`;
      const signature = gateway.signPaymentPayload(orderId, paymentId);
      const method = pick(['upi', 'card', 'netbanking', 'wallet']);
      const payStatus = gig.status === 'completed' ? 'released' : 'escrow_held';
      const paidAt = new Date(gig.createdAt.getTime() + 86400000);
      const releasedAt =
        payStatus === 'released' ? new Date(paidAt.getTime() + randInt(3, 14) * 86400000) : null;

      paymentDocs.push({
        orderId,
        paymentId,
        receiptNumber: `RCPT-SEED-${gig._id.toString().slice(-8).toUpperCase()}`,
        gateway: 'sandbox',
        method,
        gigId: gig._id,
        startupId: startup._id,
        studentId: student._id,
        payerUserId: startup.user,
        payeeUserId: student.user,
        amount: split.amount,
        currency: 'INR',
        platformFee: split.platformFee,
        netPayout: split.netPayout,
        status: payStatus,
        signature,
        paidAt,
        releasedAt,
        createdAt: paidAt,
        auditLog: [
          { event: 'order.created', status: 'created', note: 'Seeded escrow order', timestamp: paidAt },
          { event: 'payment.escrow_held', status: 'escrow_held', note: `Captured via ${method}`, timestamp: paidAt },
          ...(payStatus === 'released'
            ? [{ event: 'escrow.released', status: 'released', note: `Paid INR ${split.netPayout} to student`, timestamp: releasedAt }]
            : []),
        ],
      });

      if (payStatus === 'released') {
        studentEarnings.set(String(student._id), (studentEarnings.get(String(student._id)) || 0) + split.netPayout);
        startupSpend.set(String(startup._id), (startupSpend.get(String(startup._id)) || 0) + split.amount);
      }

      // Reviews on completed gigs
      if (gig.status === 'completed') {
        const sRating = randInt(3, 5);
        const stRating = randInt(4, 5);
        reviewDocs.push({
          gigId: gig._id,
          fromUser: startup.user,
          toUser: student.user,
          startupId: startup._id,
          studentId: student._id,
          rating: sRating,
          comment: pick(REVIEW_COMMENTS),
          createdAt: releasedAt || new Date(),
        });
        reviewDocs.push({
          gigId: gig._id,
          fromUser: student.user,
          toUser: startup.user,
          startupId: startup._id,
          studentId: student._id,
          rating: stRating,
          comment: pick(REVIEW_COMMENTS),
          createdAt: releasedAt || new Date(),
        });
        recordRating(student.user, sRating);
        recordRating(startup.user, stRating);
      }

      // Messages on selected gigs
      if (msgBudget > 0) {
        const threadLen = Math.min(randInt(2, 4), msgBudget);
        for (let m = 0; m < threadLen; m++) {
          const fromStudent = m % 2 === 0;
          messageDocs.push({
            senderId: fromStudent ? student.user : startup.user,
            receiverId: fromStudent ? startup.user : student.user,
            gigId: gig._id,
            content: CHAT_LINES[m % CHAT_LINES.length],
            read: m < threadLen - 1 || rng() < 0.65,
            timestamp: new Date(paidAt.getTime() + (m + 1) * 3600000),
          });
        }
        msgBudget -= threadLen;
      }
    } else if (gig.status === 'cancelled' && rng() < 0.45) {
      // Seed refunded escrow payment on some cancelled gigs
      const split = gateway.calculateFeeSplit(gig.budget);
      const orderId = `order_ref_${gig._id.toString().slice(-10)}`;
      const paymentId = `pay_ref_${gig._id.toString().slice(-10)}`;
      paymentDocs.push({
        orderId,
        paymentId,
        refundId: `rfnd_seed_${gig._id.toString().slice(-8)}`,
        receiptNumber: `RCPT-REF-${gig._id.toString().slice(-8).toUpperCase()}`,
        gateway: 'sandbox',
        method: pick(['upi', 'card']),
        gigId: gig._id,
        startupId: startup._id,
        payerUserId: startup.user,
        amount: split.amount,
        currency: 'INR',
        platformFee: split.platformFee,
        netPayout: split.netPayout,
        status: 'refunded',
        signature: gateway.signPaymentPayload(orderId, paymentId),
        paidAt: gig.createdAt,
        refundedAt: new Date(gig.createdAt.getTime() + 2 * 86400000),
        createdAt: gig.createdAt,
        auditLog: [
          { event: 'order.created', status: 'created', note: 'Seeded escrow order', timestamp: gig.createdAt },
          { event: 'escrow.refunded', status: 'refunded', note: 'Gig cancelled', timestamp: gig.createdAt },
        ],
      });
    }
  }

  if (submissionDocs.length) await Submission.insertMany(submissionDocs);
  if (reviewDocs.length) await Review.insertMany(reviewDocs);
  if (paymentDocs.length) await Payment.insertMany(paymentDocs);
  if (messageDocs.length) await Message.insertMany(messageDocs);

  // Sync student/startup averages & totals
  const studentBulk = students.map((s) => {
    const r = userRatingAgg.get(String(s.user));
    return {
      updateOne: {
        filter: { _id: s._id },
        update: {
          $set: {
            totalEarned: studentEarnings.get(String(s._id)) || 0,
            averageRating: r ? Math.round((r.sum / r.count) * 100) / 100 : 0,
            reviewCount: r ? r.count : 0,
          },
        },
      },
    };
  });
  const startupBulk = startups.map((st) => {
    const r = userRatingAgg.get(String(st.user));
    return {
      updateOne: {
        filter: { _id: st._id },
        update: {
          $set: {
            totalSpent: startupSpend.get(String(st._id)) || 0,
            averageRating: r ? Math.round((r.sum / r.count) * 100) / 100 : 0,
            reviewCount: r ? r.count : 0,
          },
        },
      },
    };
  });
  await Promise.all([Student.bulkWrite(studentBulk), Startup.bulkWrite(startupBulk)]);

  const elapsedMs = Date.now() - startMs;
  const summary = {
    scale,
    elapsedMs,
    users: allUserIds.length,
    startups: startups.length,
    students: students.length,
    gigs: gigs.length,
    applications: appDocs.length,
    submissions: submissionDocs.length,
    reviews: reviewDocs.length,
    messages: messageDocs.length,
    payments: paymentDocs.length,
  };

  log(`Seed complete in ${elapsedMs} ms:`, summary);
  log('Demo login credentials -> Startup: startup_1 / Password123! | Student: student_1 / Password123!');
  return summary;
}

if (require.main === module) {
  mongoose
    .connect(config.mongoUri)
    .then(async () => {
      await seedDatabase();
      await mongoose.disconnect();
    })
    .catch((err) => {
      console.error('Seed error:', err);
      process.exit(1);
    });
}

module.exports = { seedDatabase };

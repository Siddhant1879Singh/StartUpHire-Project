const express = require('express');
const router = express.Router();

const { isLoggedIn, isOwner, isStudent, validateObjectId } = require('../utils/middleware');
const { recalculateUserRating } = require('../utils/rating');
const sendEmail = require('../utils/emailSender');
const Student = require('../models/Student');
const Startup = require('../models/Startup');
const Application = require('../models/Application');
const Gig = require('../models/Gig');
const Submission = require('../models/Submission');
const Review = require('../models/Review');
const Payment = require('../models/Payment');
const wrapAsync = require('../utils/catchError');
const skillsList = require('../utils/skillsList');

// List all startups (with pagination & industry filter)
router.get(
  '/all',
  wrapAsync(async (req, res) => {
    const page = Math.max(parseInt(req.query.page || '1', 10), 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit || '18', 10), 1), 60);
    const filter = {};
    if (req.query.industry) filter.industry = req.query.industry;

    const [startups, total, industries] = await Promise.all([
      Startup.find(filter)
        .sort({ averageRating: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Startup.countDocuments(filter),
      Startup.distinct('industry'),
    ]);

    res.render('startups/startups', {
      startups,
      industries,
      selectedIndustry: req.query.industry || '',
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  })
);

// Inject startupId, startup, and isOwner for /:startupId/* routes
router.use(
  '/:startupId',
  validateObjectId('startupId'),
  wrapAsync(async (req, res, next) => {
    const { startupId } = req.params;
    const startup = await Startup.findById(startupId);
    if (!startup) {
      return res.status(404).render('error', { statusCode: 404, message: 'Startup not found.' });
    }
    res.locals.startupId = startupId;
    res.locals.startup = startup;
    res.locals.isOwner = Boolean(req.user && startup.user.equals(req.user._id));
    next();
  })
);

// Dashboard / public view
router.get(
  '/:startupId',
  wrapAsync(async (req, res) => {
    const { startup } = res.locals;
    const [gigsCount, openGigsCount, applicationsCount, submissionsCount, paymentStats, recentGigs] =
      await Promise.all([
        Gig.countDocuments({ startupId: startup._id }),
        Gig.countDocuments({ startupId: startup._id, status: 'open' }),
        Application.countDocuments({ startupId: startup._id }),
        Submission.countDocuments({ startupId: startup._id }),
        Payment.aggregate([
          { $match: { startupId: startup._id } },
          {
            $group: {
              _id: '$status',
              total: { $sum: '$amount' },
              count: { $sum: 1 },
            },
          },
        ]),
        Gig.find({ startupId: startup._id }).sort({ createdAt: -1 }).limit(5).lean(),
      ]);

    const summary = {
      gigsCount,
      openGigsCount,
      applicationsCount,
      submissionsCount,
      escrowHeld: 0,
      totalReleased: 0,
    };
    paymentStats.forEach((p) => {
      if (p._id === 'escrow_held') summary.escrowHeld = p.total;
      if (p._id === 'released') summary.totalReleased = p.total;
    });

    res.render('startups/dashboard', { startup, summary, recentGigs });
  })
);

// Edit startup profile
router.get(
  '/:startupId/editProfile',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    res.render('startups/editProfile', { startup: res.locals.startup });
  })
);

router.post(
  '/:startupId/editProfile',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { startup, startupId } = res.locals;
    const { name, email, industry, website, description } = req.body;
    startup.name = name || startup.name;
    startup.email = email || startup.email;
    startup.industry = industry || startup.industry;
    startup.website = website || '';
    startup.description = description || '';
    await startup.save();
    req.flash('success', 'Startup profile updated!');
    res.redirect(`/startups/${startupId}`);
  })
);

// List all applications for this startup
router.get(
  '/:startupId/applications',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { startup } = res.locals;
    const filter = { startupId: startup._id };
    if (req.query.status && ['pending', 'shortlisted', 'accepted', 'rejected'].includes(req.query.status)) {
      filter.status = req.query.status;
    }
    const applications = await Application.find(filter)
      .sort({ appliedAt: -1 })
      .limit(100)
      .populate('gigId')
      .populate('studentId')
      .lean();
    res.render('startups/applications', {
      applications,
      gig: null,
      selectedStatus: req.query.status || '',
    });
  })
);

// View specific application
router.get(
  '/:startupId/applications/:id',
  isLoggedIn,
  isOwner,
  validateObjectId('id'),
  wrapAsync(async (req, res) => {
    const application = await Application.findOne({
      _id: req.params.id,
      startupId: res.locals.startup._id,
    })
      .populate('studentId')
      .populate('gigId');
    if (!application) {
      return res.status(404).render('error', { statusCode: 404, message: 'Application not found.' });
    }
    const payment = await Payment.findOne({
      gigId: application.gigId._id,
      status: { $in: ['created', 'escrow_held', 'released'] },
    }).lean();
    res.render('startups/application', { application, payment });
  })
);

// Update application status (shortlist / accept / reject)
router.post(
  '/:startupId/applications/:id/status',
  isLoggedIn,
  isOwner,
  validateObjectId('id'),
  wrapAsync(async (req, res) => {
    const { startup, startupId } = res.locals;
    const { status } = req.body;
    const normalized =
      status === 'accept' ? 'accepted' : status === 'reject' ? 'rejected' : status;

    if (!['pending', 'shortlisted', 'accepted', 'rejected'].includes(normalized)) {
      req.flash('error', 'Invalid application status.');
      return res.redirect(`/startups/${startupId}/applications/${req.params.id}`);
    }

    const application = await Application.findOne({
      _id: req.params.id,
      startupId: startup._id,
    })
      .populate('gigId')
      .populate('studentId');

    if (!application) {
      return res.status(404).render('error', { statusCode: 404, message: 'Application not found.' });
    }

    application.status = normalized;
    await application.save();

    if (normalized === 'accepted') {
      await Gig.findByIdAndUpdate(application.gigId._id, {
        status: 'in_progress',
        assignedStudentId: application.studentId._id,
      });
      await Application.updateMany(
        {
          gigId: application.gigId._id,
          _id: { $ne: application._id },
          status: { $in: ['pending', 'shortlisted'] },
        },
        { $set: { status: 'rejected', updatedAt: new Date() } }
      );
      await Payment.updateMany(
        { gigId: application.gigId._id, status: { $in: ['created', 'escrow_held'] } },
        {
          $set: {
            studentId: application.studentId._id,
            payeeUserId: application.studentId.user,
          },
        }
      );
    }

    await sendEmail(
      application.studentId.email,
      `Application ${normalized.toUpperCase()} — ${application.gigId.title}`,
      `<p>Your application for <b>${application.gigId.title}</b> is now <b>${normalized}</b>.</p>`
    );

    req.flash('success', `Application marked as ${normalized}.`);
    res.redirect(`/startups/${startupId}/applications/${application._id}`);
  })
);

// List gigs for a startup
router.get(
  '/:startupId/gigs',
  wrapAsync(async (req, res) => {
    const { startup } = res.locals;
    const gigs = await Gig.find({ startupId: startup._id }).sort({ createdAt: -1 }).lean();
    res.render('startups/gigs', { startup, gigs });
  })
);

// Gig creation form
router.get('/:startupId/gigcreate', isLoggedIn, isOwner, (req, res) => {
  res.render('startups/newGig', { skillsList });
});

// Post new gig
router.post(
  '/:startupId/postGig',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { startup, startupId } = res.locals;
    const { title, description, budget, deadline, skills } = req.body;
    const normalizedSkills = Array.isArray(skills) ? skills : skills ? [skills] : [];

    const gig = new Gig({
      startupId: startup._id,
      title,
      description,
      budget: Number(budget),
      deadline: deadline || undefined,
      skillsReq: normalizedSkills,
    });
    await gig.save();
    req.flash('success', 'Gig posted successfully! Fund escrow to attract top applicants.');
    res.redirect(`/startups/${startupId}/gigs/${gig._id}`);
  })
);

// View specific gig
router.get(
  '/:startupId/gigs/:gigId',
  validateObjectId('gigId'),
  wrapAsync(async (req, res) => {
    const { gigId } = req.params;
    const gig = await Gig.findOne({ _id: gigId, startupId: res.locals.startup._id }).populate(
      'assignedStudentId',
      'name email averageRating'
    );
    if (!gig) {
      return res.status(404).render('error', { statusCode: 404, message: 'Gig not found.' });
    }
    const [existingPayment, hasApplied, myStudent] = await Promise.all([
      Payment.findOne({ gigId: gig._id }).sort({ createdAt: -1 }).lean(),
      req.user && req.user.type === 'student'
        ? Student.findOne({ user: req.user._id }).then((st) =>
            st ? Application.exists({ gigId: gig._id, studentId: st._id }) : null
          )
        : null,
      req.user && req.user.type === 'student' ? Student.findOne({ user: req.user._id }).lean() : null,
    ]);
    res.render('startups/gig', {
      gig,
      existingPayment,
      hasApplied: Boolean(hasApplied),
      myStudent,
    });
  })
);

// Apply to gig (POST recommended; GET kept for compatibility)
async function handleApply(req, res) {
  const { startupId, gigId } = req.params;
  const student = await Student.findOne({ user: req.user._id });
  if (!student) {
    req.flash('error', 'Student profile not found.');
    return res.redirect(`/startups/${startupId}/gigs/${gigId}`);
  }
  const gig = await Gig.findOne({ _id: gigId, startupId });
  if (!gig) {
    return res.status(404).render('error', { statusCode: 404, message: 'Gig not found.' });
  }
  if (gig.status !== 'open') {
    req.flash('error', 'This gig is no longer accepting applications.');
    return res.redirect(`/startups/${startupId}/gigs/${gigId}`);
  }

  const prev = await Application.findOne({ gigId, studentId: student._id });
  if (prev) {
    req.flash('error', 'You have already applied to this gig.');
    return res.redirect(`/startups/${startupId}/gigs/${gigId}`);
  }

  const application = new Application({
    startupId,
    gigId,
    studentId: student._id,
    coverLetter: req.body?.coverLetter || 'Excited to contribute to this project!',
    proposedBudget: req.body?.proposedBudget ? Number(req.body.proposedBudget) : gig.budget,
    resume: student.resume || '',
  });
  await application.save();
  await Gig.findByIdAndUpdate(gigId, { $inc: { applicationCount: 1 } });

  await sendEmail(
    res.locals.startup.email,
    `New Application for ${gig.title}`,
    `<p>${student.name} applied to <b>${gig.title}</b>.</p>`
  );

  req.flash('success', 'Application submitted!');
  return res.redirect(`/students/${student._id}/applications`);
}

router.post(
  '/:startupId/gigs/:gigId/apply',
  isLoggedIn,
  isStudent,
  validateObjectId('gigId'),
  wrapAsync(handleApply)
);

router.get(
  '/:startupId/gigs/:gigId/apply',
  isLoggedIn,
  isStudent,
  validateObjectId('gigId'),
  wrapAsync(handleApply)
);

// Applications for a specific gig
router.get(
  '/:startupId/gigs/:gigId/applications',
  isLoggedIn,
  isOwner,
  validateObjectId('gigId'),
  wrapAsync(async (req, res) => {
    const gig = await Gig.findOne({ _id: req.params.gigId, startupId: res.locals.startup._id });
    if (!gig) {
      return res.status(404).render('error', { statusCode: 404, message: 'Gig not found.' });
    }
    const applications = await Application.find({ gigId: gig._id })
      .sort({ appliedAt: -1 })
      .populate('studentId')
      .populate('gigId')
      .lean();
    res.render('startups/applications', { applications, gig, selectedStatus: '' });
  })
);

// Submissions list & status update
router.get(
  '/:startupId/submissions',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const submissions = await Submission.find({ startupId: res.locals.startup._id })
      .sort({ submittedAt: -1 })
      .populate('gigId')
      .populate('studentId')
      .lean();
    res.render('startups/submissions', { submissions });
  })
);

router.post(
  '/:startupId/submissions/:submissionId/status',
  isLoggedIn,
  isOwner,
  validateObjectId('submissionId'),
  wrapAsync(async (req, res) => {
    const { status } = req.body;
    if (!['approved', 'revision_requested'].includes(status)) {
      req.flash('error', 'Invalid submission status.');
      return res.redirect(`/startups/${res.locals.startupId}/submissions`);
    }
    const submission = await Submission.findOneAndUpdate(
      { _id: req.params.submissionId, startupId: res.locals.startup._id },
      { $set: { status } },
      { new: true }
    );
    if (!submission) {
      return res.status(404).render('error', { statusCode: 404, message: 'Submission not found.' });
    }
    if (status === 'approved') {
      await Gig.findByIdAndUpdate(submission.gigId, { status: 'completed', isCompleted: true });
    }
    req.flash('success', `Submission marked as ${status.replace('_', ' ')}.`);
    res.redirect(`/startups/${res.locals.startupId}/submissions`);
  })
);

// Reviews received & submit review for a student
router.get(
  '/:startupId/reviews',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { startup } = res.locals;
    const [reviews, completedGigs] = await Promise.all([
      Review.find({ toUser: startup.user })
        .sort({ createdAt: -1 })
        .populate('gigId')
        .populate('studentId')
        .lean(),
      Gig.find({ startupId: startup._id, assignedStudentId: { $ne: null } })
        .populate('assignedStudentId')
        .lean(),
    ]);
    res.render('startups/reviews', { reviews, completedGigs });
  })
);

router.post(
  '/:startupId/reviews',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { startup, startupId } = res.locals;
    const { gigId, studentId, rating, comment } = req.body;
    const student = await Student.findById(studentId);
    if (!student) {
      req.flash('error', 'Student not found.');
      return res.redirect(`/startups/${startupId}/reviews`);
    }

    const review = await Review.findOneAndUpdate(
      { gigId, fromUser: startup.user, toUser: student.user },
      {
        $set: {
          startupId: startup._id,
          studentId: student._id,
          rating: Number(rating),
          comment: comment || '',
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    await Student.findByIdAndUpdate(student._id, { $addToSet: { reviews: review._id } });
    await recalculateUserRating(student.user);

    req.flash('success', 'Review saved!');
    res.redirect(`/startups/${startupId}/reviews`);
  })
);

// Redirect legacy chat links cleanly
router.get('/:startupId/chat', isLoggedIn, isOwner, (req, res) => {
  res.redirect('/messages');
});

// Startup payment ledger alias
router.get('/:startupId/payments', isLoggedIn, isOwner, (req, res) => {
  res.redirect('/payments');
});

module.exports = router;

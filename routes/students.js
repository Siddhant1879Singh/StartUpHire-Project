const express = require('express');
const router = express.Router();

const { upload, resolveUploadedFileUrl } = require('../cloudinary/index');
const { isLoggedIn, isOwner, validateObjectId } = require('../utils/middleware');
const { recalculateUserRating } = require('../utils/rating');
const Student = require('../models/Student');
const Startup = require('../models/Startup');
const Application = require('../models/Application');
const Gig = require('../models/Gig');
const Submission = require('../models/Submission');
const Review = require('../models/Review');
const Payment = require('../models/Payment');
const wrapAsync = require('../utils/catchError');
const skillsList = require('../utils/skillsList');

// List all students (with pagination & skill filter)
router.get(
  '/all',
  wrapAsync(async (req, res) => {
    const page = Math.max(parseInt(req.query.page || '1', 10), 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit || '18', 10), 1), 60);
    const filter = {};
    if (req.query.skill) filter.skills = req.query.skill;

    const [students, total] = await Promise.all([
      Student.find(filter)
        .sort({ averageRating: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Student.countDocuments(filter),
    ]);

    res.render('students/students', {
      students,
      skillsList,
      selectedSkill: req.query.skill || '',
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  })
);

// Inject studentId, student, and isOwner
router.use(
  '/:studentId',
  validateObjectId('studentId'),
  wrapAsync(async (req, res, next) => {
    const { studentId } = req.params;
    const student = await Student.findById(studentId);
    if (!student) {
      return res.status(404).render('error', { statusCode: 404, message: 'Student not found.' });
    }
    res.locals.studentId = studentId;
    res.locals.student = student;
    res.locals.isOwner = Boolean(req.user && student.user.equals(req.user._id));
    next();
  })
);

// Dashboard / profile view
router.get(
  '/:studentId',
  wrapAsync(async (req, res) => {
    const { student } = res.locals;
    const [reviews, applicationsCount, submissionsCount, earningsAgg] = await Promise.all([
      Review.find({ toUser: student.user }).sort({ createdAt: -1 }).limit(5).populate('startupId').populate('gigId').lean(),
      Application.countDocuments({ studentId: student._id }),
      Submission.countDocuments({ studentId: student._id }),
      Payment.aggregate([
        { $match: { studentId: student._id, status: 'released' } },
        { $group: { _id: null, total: { $sum: '$netPayout' }, count: { $sum: 1 } } },
      ]),
    ]);
    const stats = {
      applicationsCount,
      submissionsCount,
      totalEarned: earningsAgg[0]?.total || student.totalEarned || 0,
      paidGigsCount: earningsAgg[0]?.count || 0,
    };
    res.render('students/dashboard', { student, reviews, stats });
  })
);

// Edit profile
router.get(
  '/:studentId/editProfile',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    res.render('students/editProfile', { student: res.locals.student, skillsList });
  })
);

router.post(
  '/:studentId/editProfile',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { student, studentId } = res.locals;
    const { name, institute, email, skills, portfolio } = req.body;
    student.name = name || student.name;
    student.institute = institute || student.institute;
    student.email = email || student.email;
    student.skills = Array.isArray(skills) ? skills : skills ? [skills] : [];
    student.portfolio = portfolio || '';
    await student.save();
    req.flash('success', 'Profile updated!');
    res.redirect(`/students/${studentId}`);
  })
);

// Resume upload (Cloudinary or local /uploads fallback)
router.post(
  '/:studentId/uploadResume',
  isLoggedIn,
  isOwner,
  upload.single('resume'),
  wrapAsync(async (req, res) => {
    const { student, studentId } = res.locals;
    if (!req.file) {
      req.flash('error', 'Please choose a resume file to upload.');
      return res.redirect(`/students/${studentId}`);
    }
    student.resume = resolveUploadedFileUrl(req.file);
    student.resumeFilename = req.file.originalname || req.file.filename;
    await student.save();
    req.flash('success', 'Resume uploaded successfully!');
    res.redirect(`/students/${studentId}`);
  })
);

// Applications list
router.get(
  '/:studentId/applications',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { student } = res.locals;
    const applications = await Application.find({ studentId: student._id })
      .sort({ appliedAt: -1 })
      .populate({
        path: 'gigId',
        populate: { path: 'startupId', select: 'name' },
      })
      .lean();
    res.render('students/applications', { applications, student });
  })
);

// Submissions list + upload form
router.get(
  '/:studentId/submissions',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { student } = res.locals;
    const [submissions, acceptedApps] = await Promise.all([
      Submission.find({ studentId: student._id })
        .sort({ submittedAt: -1 })
        .populate('gigId')
        .populate('startupId')
        .lean(),
      Application.find({ studentId: student._id, status: 'accepted' })
        .populate('gigId')
        .populate('startupId')
        .lean(),
    ]);
    res.render('students/submissions', { submissions, acceptedApps });
  })
);

router.post(
  '/:studentId/submissions',
  isLoggedIn,
  isOwner,
  upload.single('deliverable'),
  wrapAsync(async (req, res) => {
    const { student, studentId } = res.locals;
    const { gigId, externalUrl, notes } = req.body;
    const gig = await Gig.findById(gigId);
    if (!gig) {
      req.flash('error', 'Gig not found.');
      return res.redirect(`/students/${studentId}/submissions`);
    }
    const fileUrl = req.file ? resolveUploadedFileUrl(req.file) : (externalUrl || '').trim();
    if (!fileUrl) {
      req.flash('error', 'Please upload a deliverable file or provide a link.');
      return res.redirect(`/students/${studentId}/submissions`);
    }
    const submission = new Submission({
      gigId: gig._id,
      studentId: student._id,
      startupId: gig.startupId,
      fileUrl,
      notes: notes || '',
    });
    await submission.save();
    req.flash('success', 'Deliverable submitted successfully!');
    res.redirect(`/students/${studentId}/submissions`);
  })
);

// Reviews list + review startup
router.get(
  '/:studentId/reviews',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { student } = res.locals;
    const ratingFilter = req.query.rating ? Number(req.query.rating) : null;
    const query = { toUser: student.user };
    if (ratingFilter >= 1 && ratingFilter <= 5) query.rating = ratingFilter;

    const [reviews, eligibleApps] = await Promise.all([
      Review.find(query).sort({ createdAt: -1 }).populate('gigId').populate('startupId').lean(),
      Application.find({ studentId: student._id, status: 'accepted' })
        .populate('gigId')
        .populate('startupId')
        .lean(),
    ]);
    res.render('students/reviews', { reviews, student, eligibleApps, ratingFilter });
  })
);

router.post(
  '/:studentId/reviews',
  isLoggedIn,
  isOwner,
  wrapAsync(async (req, res) => {
    const { student, studentId } = res.locals;
    const { gigId, startupId, rating, comment } = req.body;
    const startup = await Startup.findById(startupId);
    if (!startup) {
      req.flash('error', 'Startup not found.');
      return res.redirect(`/students/${studentId}/reviews`);
    }
    const review = await Review.findOneAndUpdate(
      { gigId, fromUser: student.user, toUser: startup.user },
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
    await Startup.findByIdAndUpdate(startup._id, { $addToSet: { reviews: review._id } });
    await recalculateUserRating(startup.user);
    req.flash('success', 'Review submitted for startup!');
    res.redirect(`/students/${studentId}/reviews`);
  })
);

router.get('/:studentId/chat', isLoggedIn, isOwner, (req, res) => {
  res.redirect('/messages');
});

router.get('/:studentId/payments', isLoggedIn, isOwner, (req, res) => {
  res.redirect('/payments');
});

module.exports = router;

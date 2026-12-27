const express = require('express');
const router = express.Router();
const passport = require('passport');

const User = require('./models/User');
const Student = require('./models/Student');
const Startup = require('./models/Startup');
const Gig = require('./models/Gig');
const Application = require('./models/Application');
const Payment = require('./models/Payment');
const wrapAsync = require('./utils/catchError');
const sendEmail = require('./utils/emailSender');
const skillsList = require('./utils/skillsList');
const { validateObjectId } = require('./utils/middleware');
const { getGatewayInfo } = require('./utils/paymentGateway');

// Health & metrics API (useful for monitoring and load testing)
router.get(
  '/api/health',
  wrapAsync(async (req, res) => {
    res.json({
      status: 'ok',
      uptimeSec: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      paymentGateway: getGatewayInfo(),
    });
  })
);

router.get(
  '/api/stats',
  wrapAsync(async (req, res) => {
    const [gigs, openGigs, startups, students, applications, paymentAgg] = await Promise.all([
      Gig.countDocuments(),
      Gig.countDocuments({ status: 'open' }),
      Startup.countDocuments(),
      Student.countDocuments(),
      Application.countDocuments(),
      Payment.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            volume: { $sum: '$amount' },
            fees: { $sum: '$platformFee' },
          },
        },
      ]),
    ]);
    res.json({ gigs, openGigs, startups, students, applications, paymentsByStatus: paymentAgg });
  })
);

// Home Page
router.get(
  '/',
  wrapAsync(async (req, res) => {
    const [gigCount, startupCount, studentCount, latestGigs] = await Promise.all([
      Gig.countDocuments(),
      Startup.countDocuments(),
      Student.countDocuments(),
      Gig.find({ status: 'open' })
        .sort({ createdAt: -1 })
        .limit(6)
        .populate('startupId', 'name industry averageRating'),
    ]);
    res.render('home', {
      stats: { gigCount, startupCount, studentCount },
      latestGigs,
      skillsList,
    });
  })
);

// Static Pages
router.get('/aboutus', (req, res) => {
  res.render('aboutUs');
});

router.get('/resources', (req, res) => {
  res.render('resources', { skillsList });
});

// Authentication Pages
router.get('/login', (req, res) => {
  res.render('authentication/login');
});

router.get('/register', (req, res) => {
  res.render('authentication/chooseRegister');
});

router.get('/register/startup', (req, res) => {
  res.render('authentication/startupRegister');
});

router.get('/register/student', (req, res) => {
  res.render('authentication/studentRegister');
});

// Login Logic
router.post(
  '/login',
  passport.authenticate('local', {
    failureFlash: true,
    failureRedirect: '/login',
  }),
  wrapAsync(async (req, res) => {
    const returnTo = req.session.returnTo;
    delete req.session.returnTo;
    req.flash('success', 'Welcome back!');

    const user = req.user;
    if (returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
      return res.redirect(returnTo);
    }

    if (user.type === 'startup') {
      const startup = await Startup.findOne({ user: user._id });
      if (!startup) {
        req.flash('error', 'Startup profile not found');
        return res.redirect('/');
      }
      return res.redirect(`/startups/${startup._id}`);
    }

    if (user.type === 'student') {
      const student = await Student.findOne({ user: user._id });
      if (!student) {
        req.flash('error', 'Student profile not found');
        return res.redirect('/');
      }
      return res.redirect(`/students/${student._id}`);
    }

    req.flash('error', 'Invalid user type');
    return res.redirect('/');
  })
);

// Startup Registration
router.post(
  '/register/startup',
  wrapAsync(async (req, res, next) => {
    const { username, password, name, email, description, industry, website } = req.body;
    try {
      const user = new User({ username, type: 'startup' });
      const registeredUser = await User.register(user, password);
      const startup = new Startup({
        user: registeredUser._id,
        name,
        email,
        description: description || '',
        industry: industry || 'Technology',
        website: website || '',
      });
      await startup.save();
      await sendEmail(email, 'Welcome to StartUpHire (Gignite)!', `<p>Hi ${name}, your startup account is ready.</p>`);

      req.login(registeredUser, (err) => {
        if (err) return next(err);
        req.flash('success', 'Welcome Startup!');
        return res.redirect(`/startups/${startup._id}`);
      });
    } catch (e) {
      req.flash('error', e.message);
      return res.redirect('/register/startup');
    }
  })
);

// Student Registration
router.post(
  '/register/student',
  wrapAsync(async (req, res, next) => {
    const { username, password, name, email, institute } = req.body;
    try {
      const user = new User({ username, type: 'student' });
      const registeredUser = await User.register(user, password);
      const student = new Student({
        user: registeredUser._id,
        name,
        email,
        institute: institute || 'NIT Warangal',
      });
      await student.save();
      await sendEmail(email, 'Welcome to StartUpHire (Gignite)!', `<p>Hi ${name}, start exploring startup gigs today.</p>`);

      req.login(registeredUser, (err) => {
        if (err) return next(err);
        req.flash('success', 'Welcome Student!');
        return res.redirect(`/students/${student._id}`);
      });
    } catch (e) {
      req.flash('error', e.message);
      return res.redirect('/register/student');
    }
  })
);

// Logout
router.get('/logout', (req, res, next) => {
  req.logout((err) => {
    if (err) return next(err);
    req.flash('success', 'Goodbye!');
    res.redirect('/');
  });
});

// Public Gig Listing with search, skill/status/budget filtering & pagination
router.get(
  '/gigs',
  wrapAsync(async (req, res) => {
    const page = Math.max(parseInt(req.query.page || '1', 10), 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit || '18', 10), 1), 60);
    const { q = '', skill = '', status = '', minBudget = '', maxBudget = '', sort = 'newest' } = req.query;

    const filter = {};
    if (q.trim()) {
      filter.$text = { $search: q.trim() };
    }
    if (skill.trim()) {
      filter.skillsReq = skill.trim();
    }
    if (status && ['open', 'in_progress', 'completed', 'cancelled'].includes(status)) {
      filter.status = status;
    }
    if (minBudget !== '' || maxBudget !== '') {
      filter.budget = {};
      if (minBudget !== '' && Number.isFinite(Number(minBudget))) filter.budget.$gte = Number(minBudget);
      if (maxBudget !== '' && Number.isFinite(Number(maxBudget))) filter.budget.$lte = Number(maxBudget);
    }

    const sortMap = {
      newest: { createdAt: -1 },
      budget_desc: { budget: -1 },
      budget_asc: { budget: 1 },
      deadline: { deadline: 1 },
    };
    const sortSpec = sortMap[sort] || sortMap.newest;

    const [gigs, total] = await Promise.all([
      Gig.find(filter)
        .sort(sortSpec)
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('startupId', 'name industry averageRating')
        .lean(),
      Gig.countDocuments(filter),
    ]);

    const totalPages = Math.max(Math.ceil(total / limit), 1);

    if (req.query.format === 'json' || req.headers.accept?.includes('application/json')) {
      return res.json({ page, limit, total, totalPages, gigs });
    }

    res.render('gigs', {
      gigs,
      skillsList,
      pagination: { page, limit, total, totalPages },
      filters: { q, skill, status, minBudget, maxBudget, sort },
    });
  })
);

// Public Gig Detail
router.get(
  '/gigs/:gigId',
  validateObjectId('gigId'),
  wrapAsync(async (req, res) => {
    const gig = await Gig.findById(req.params.gigId)
      .populate('startupId', 'name email industry description averageRating user')
      .populate('assignedStudentId', 'name email averageRating');
    if (!gig) {
      return res.status(404).render('error', { statusCode: 404, message: 'Gig not found.' });
    }
    const existingPayment = await Payment.findOne({
      gigId: gig._id,
      status: { $in: ['escrow_held', 'released'] },
    }).lean();
    res.render('gigs/gig', { gig, existingPayment });
  })
);

// JSON API for gigs listing (used by benchmark & programmatic clients)
router.get(
  '/api/gigs',
  wrapAsync(async (req, res) => {
    const page = Math.max(parseInt(req.query.page || '1', 10), 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit || '20', 10), 1), 100);
    const filter = {};
    if (req.query.skill) filter.skillsReq = req.query.skill;
    if (req.query.status) filter.status = req.query.status;
    if (req.query.minBudget) filter.budget = { $gte: Number(req.query.minBudget) };
    const [gigs, total] = await Promise.all([
      Gig.find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('startupId', 'name industry averageRating')
        .lean(),
      Gig.countDocuments(filter),
    ]);
    res.json({ page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1), gigs });
  })
);

module.exports = router;

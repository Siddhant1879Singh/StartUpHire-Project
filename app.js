const express = require('express');
const mongoose = require('mongoose');
const path = require('path');
const methodOverride = require('method-override');
const ejsMate = require('ejs-mate');
const session = require('express-session');
const flash = require('connect-flash');
const passport = require('passport');
const LocalStrategy = require('passport-local').Strategy;

const config = require('./utils/config');
const User = require('./models/User');
const Startup = require('./models/Startup');
const Student = require('./models/Student');
const Router = require('./router');
const startupRouter = require('./routes/startups');
const studentRouter = require('./routes/students');
const paymentRouter = require('./routes/payments');
const messageRouter = require('./routes/messages');

function createApp() {
  const app = express();

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  app.engine('ejs', ejsMate);

  app.use(express.urlencoded({ extended: true }));
  // Preserve rawBody for HMAC webhook signature verification
  app.use(
    express.json({
      verify: (req, res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(methodOverride('_method'));
  app.use(express.static(path.join(__dirname, 'public')));

  const sessionConfig = {
    name: 'gignite.sid',
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.nodeEnv === 'production',
      maxAge: 1000 * 60 * 60 * 24 * 7,
    },
  };
  app.use(session(sessionConfig));
  app.use(flash());

  app.use(passport.initialize());
  app.use(passport.session());
  passport.use(new LocalStrategy(User.authenticate()));
  passport.serializeUser(User.serializeUser());
  passport.deserializeUser(User.deserializeUser());

  // Attach profile context for navbar links & templates
  app.use(async (req, res, next) => {
    res.locals.currentUser = req.user || null;
    res.locals.currentProfile = null;
    res.locals.success = req.flash('success');
    res.locals.error = req.flash('error');
    if (req.user) {
      try {
        if (req.user.type === 'startup') {
          res.locals.currentProfile = await Startup.findOne({ user: req.user._id }).select('_id name');
        } else if (req.user.type === 'student') {
          res.locals.currentProfile = await Student.findOne({ user: req.user._id }).select('_id name');
        }
      } catch (e) {
        // Non-fatal in template locals
      }
    }
    next();
  });

  app.use('/', Router);
  app.use('/startups', startupRouter);
  app.use('/students', studentRouter);
  app.use('/payments', paymentRouter);
  app.use('/messages', messageRouter);

  // 404 handler
  app.use((req, res) => {
    if (req.xhr || req.headers.accept?.includes('application/json') || req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Route not found' });
    }
    res.status(404).render('error', {
      statusCode: 404,
      message: `The page "${req.originalUrl}" could not be found.`,
    });
  });

  // Global error handler
  app.use((err, req, res, next) => {
    const statusCode = err.statusCode || (err.name === 'CastError' ? 400 : 500);
    const message = err.message || 'Internal Server Error';
    if (req.xhr || req.headers.accept?.includes('application/json') || req.path.startsWith('/api/')) {
      return res.status(statusCode).json({ error: message });
    }
    res.status(statusCode).render('error', { statusCode, message });
  });

  return app;
}

async function connectDb(uri = config.mongoUri) {
  await mongoose.connect(uri);
  return mongoose.connection;
}

if (require.main === module) {
  connectDb()
    .then(() => {
      console.log(`Connected to MongoDB: ${config.mongoUri}`);
      const app = createApp();
      app.listen(config.port, () => {
        console.log(`StartUpHire (Gignite) listening on http://localhost:${config.port}`);
      });
    })
    .catch((err) => {
      console.error('MongoDB connection error:', err);
      process.exit(1);
    });
}

module.exports = { createApp, connectDb };

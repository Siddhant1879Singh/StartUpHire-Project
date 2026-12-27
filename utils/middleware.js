const mongoose = require('mongoose');

module.exports.isLoggedIn = (req, res, next) => {
  if (!req.isAuthenticated()) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    req.session.returnTo = req.originalUrl;
    req.flash('error', 'You must be logged in!');
    return res.redirect('/login');
  }
  next();
};

module.exports.isOwner = (req, res, next) => {
  const { studentId, startupId } = req.params;
  if (!res.locals.isOwner) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(403).json({ error: 'Forbidden: owner access required' });
    }
    req.flash('error', 'You are not authorized to access this page.');
    if (studentId) return res.redirect(`/students/${studentId}`);
    if (startupId) return res.redirect(`/startups/${startupId}`);
    return res.redirect('/');
  }
  next();
};

module.exports.isStartup = (req, res, next) => {
  if (!req.user || req.user.type !== 'startup') {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(403).json({ error: 'Startup account required' });
    }
    req.flash('error', 'This action requires a startup account.');
    return res.redirect('/');
  }
  next();
};

module.exports.isStudent = (req, res, next) => {
  if (!req.user || req.user.type !== 'student') {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(403).json({ error: 'Student account required' });
    }
    req.flash('error', 'This action requires a student account.');
    return res.redirect('/');
  }
  next();
};

module.exports.validateObjectId = (paramName) => (req, res, next) => {
  const value = req.params[paramName];
  if (!mongoose.Types.ObjectId.isValid(value)) {
    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(400).json({ error: `Invalid ${paramName}` });
    }
    req.flash('error', `Invalid identifier: ${paramName}`);
    return res.status(400).render('error', {
      statusCode: 400,
      message: `Invalid identifier provided for ${paramName}.`,
    });
  }
  next();
};

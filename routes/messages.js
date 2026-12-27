const express = require('express');
const router = express.Router();

const Message = require('../models/Message');
const Gig = require('../models/Gig');
const Startup = require('../models/Startup');
const Student = require('../models/Student');
const Application = require('../models/Application');
const wrapAsync = require('../utils/catchError');
const { isLoggedIn, validateObjectId } = require('../utils/middleware');

// List conversations grouped by gig for the logged-in user
router.get(
  '/',
  isLoggedIn,
  wrapAsync(async (req, res) => {
    const userId = req.user._id;
    const threads = await Message.aggregate([
      { $match: { $or: [{ senderId: userId }, { receiverId: userId }] } },
      { $sort: { timestamp: -1 } },
      {
        $group: {
          _id: '$gigId',
          lastMessage: { $first: '$content' },
          lastTimestamp: { $first: '$timestamp' },
          otherUserId: {
            $first: {
              $cond: [{ $eq: ['$senderId', userId] }, '$receiverId', '$senderId'],
            },
          },
          unreadCount: {
            $sum: {
              $cond: [
                { $and: [{ $eq: ['$receiverId', userId] }, { $eq: ['$read', false] }] },
                1,
                0,
              ],
            },
          },
        },
      },
      { $sort: { lastTimestamp: -1 } },
      { $limit: 50 },
    ]);

    const populated = await Promise.all(
      threads.map(async (t) => {
        const gig = await Gig.findById(t._id).select('title startupId').populate('startupId', 'name user');
        return { ...t, gig };
      })
    );

    res.render('messages/inbox', { threads: populated.filter((t) => t.gig) });
  })
);

// View conversation thread for a specific gig
router.get(
  '/gig/:gigId',
  isLoggedIn,
  validateObjectId('gigId'),
  wrapAsync(async (req, res) => {
    const gig = await Gig.findById(req.params.gigId)
      .populate('startupId', 'name user')
      .populate('assignedStudentId', 'name user');
    if (!gig) {
      return res.status(404).render('error', { statusCode: 404, message: 'Gig not found.' });
    }

    // Mark incoming messages as read
    await Message.updateMany(
      { gigId: gig._id, receiverId: req.user._id, read: false },
      { $set: { read: true } }
    );

    const messages = await Message.find({ gigId: gig._id })
      .sort({ timestamp: 1 })
      .populate('senderId', 'username type')
      .populate('receiverId', 'username type')
      .lean();

    // Determine default recipient
    let recipientUserId = req.query.to || '';
    if (!recipientUserId) {
      if (req.user.type === 'student') {
        recipientUserId = gig.startupId.user.toString();
      } else if (gig.assignedStudentId) {
        recipientUserId = gig.assignedStudentId.user.toString();
      } else {
        const firstApp = await Application.findOne({ gigId: gig._id }).populate('studentId', 'user');
        if (firstApp?.studentId?.user) recipientUserId = firstApp.studentId.user.toString();
      }
    }

    res.render('messages/thread', { gig, messages, recipientUserId });
  })
);

// Send a message within a gig context
router.post(
  '/gig/:gigId',
  isLoggedIn,
  validateObjectId('gigId'),
  wrapAsync(async (req, res) => {
    const { content, receiverId } = req.body;
    const gig = await Gig.findById(req.params.gigId).populate('startupId', 'user');
    if (!gig) {
      return res.status(404).json({ error: 'Gig not found' });
    }
    if (!content || !content.trim()) {
      req.flash('error', 'Message cannot be empty.');
      return res.redirect(`/messages/gig/${gig._id}`);
    }

    const finalReceiver = receiverId || gig.startupId.user;
    const msg = new Message({
      senderId: req.user._id,
      receiverId: finalReceiver,
      gigId: gig._id,
      content: content.trim(),
    });
    await msg.save();

    if (req.xhr || req.headers.accept?.includes('application/json')) {
      return res.status(201).json({ message: msg });
    }
    res.redirect(`/messages/gig/${gig._id}?to=${finalReceiver}`);
  })
);

module.exports = router;

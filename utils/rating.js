const mongoose = require('mongoose');
const Review = require('../models/Review');
const Student = require('../models/Student');
const Startup = require('../models/Startup');

async function recalculateUserRating(toUserId) {
  const objectId =
    typeof toUserId === 'string' ? new mongoose.Types.ObjectId(toUserId) : toUserId;

  const stats = await Review.aggregate([
    { $match: { toUser: objectId } },
    {
      $group: {
        _id: '$toUser',
        avgRating: { $avg: '$rating' },
        count: { $sum: 1 },
      },
    },
  ]);

  const averageRating = stats.length ? Math.round(stats[0].avgRating * 100) / 100 : 0;
  const reviewCount = stats.length ? stats[0].count : 0;

  await Promise.all([
    Student.updateOne({ user: objectId }, { $set: { averageRating, reviewCount } }),
    Startup.updateOne({ user: objectId }, { $set: { averageRating, reviewCount } }),
  ]);

  return { averageRating, reviewCount };
}

module.exports = { recalculateUserRating };

const mongoose = require('mongoose');

const applicationSchema = new mongoose.Schema({
  startupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Startup',
    required: true,
    index: true,
  },
  gigId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Gig',
    required: true,
    index: true,
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Student',
    required: true,
    index: true,
  },
  resume: {
    type: String,
    default: '',
  },
  coverLetter: {
    type: String,
    default: '',
    trim: true,
  },
  proposedBudget: {
    type: Number,
    min: 0,
  },
  status: {
    type: String,
    enum: ['pending', 'shortlisted', 'accepted', 'rejected'],
    default: 'pending',
    index: true,
  },
  appliedAt: {
    type: Date,
    default: Date.now,
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
});

applicationSchema.index({ gigId: 1, studentId: 1 }, { unique: true });
applicationSchema.index({ startupId: 1, status: 1, appliedAt: -1 });
applicationSchema.index({ studentId: 1, status: 1, appliedAt: -1 });

applicationSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

const Application = mongoose.model('Application', applicationSchema);
module.exports = Application;

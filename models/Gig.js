const mongoose = require('mongoose');

const gigSchema = new mongoose.Schema(
  {
    startupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Startup',
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: [true, 'Gig title is required'],
      trim: true,
    },
    description: {
      type: String,
      default: '',
      trim: true,
    },
    skillsReq: {
      type: [String],
      default: [],
      index: true,
    },
    budget: {
      type: Number,
      required: [true, 'Budget is required'],
      min: [1, 'Budget must be positive'],
    },
    deadline: {
      type: Date,
      default: () => Date.now() + 7 * 24 * 60 * 60 * 1000,
    },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'completed', 'cancelled'],
      default: 'open',
      index: true,
    },
    isCompleted: {
      type: Boolean,
      default: false,
    },
    assignedStudentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Student',
      default: null,
    },
    applicationCount: {
      type: Number,
      default: 0,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

gigSchema.virtual('submissions', {
  ref: 'Submission',
  localField: '_id',
  foreignField: 'gigId',
});

gigSchema.index({ status: 1, createdAt: -1 });
gigSchema.index({ startupId: 1, status: 1 });
gigSchema.index({ skillsReq: 1, budget: 1 });
gigSchema.index({ title: 'text', description: 'text' });

const Gig = mongoose.model('Gig', gigSchema);
module.exports = Gig;

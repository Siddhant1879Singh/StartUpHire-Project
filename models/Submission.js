const mongoose = require('mongoose');

const submissionSchema = new mongoose.Schema({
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
  startupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Startup',
    required: true,
    index: true,
  },
  fileUrl: {
    type: String,
    required: [true, 'Submission file URL is required'],
  },
  notes: {
    type: String,
    default: '',
    trim: true,
  },
  status: {
    type: String,
    enum: ['submitted', 'revision_requested', 'approved'],
    default: 'submitted',
    index: true,
  },
  submittedAt: {
    type: Date,
    default: Date.now,
  },
});

submissionSchema.index({ gigId: 1, submittedAt: -1 });
submissionSchema.index({ startupId: 1, status: 1 });
submissionSchema.index({ studentId: 1, submittedAt: -1 });

const Submission = mongoose.model('Submission', submissionSchema);
module.exports = Submission;

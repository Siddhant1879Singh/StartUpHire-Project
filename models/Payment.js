const mongoose = require('mongoose');

const auditEntrySchema = new mongoose.Schema(
  {
    event: { type: String, required: true },
    status: { type: String, required: true },
    note: { type: String, default: '' },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const paymentSchema = new mongoose.Schema({
  orderId: {
    type: String,
    required: true,
    unique: true,
    index: true,
  },
  paymentId: {
    type: String,
    unique: true,
    sparse: true,
  },
  refundId: {
    type: String,
    default: null,
  },
  idempotencyKey: {
    type: String,
    unique: true,
    sparse: true,
  },
  receiptNumber: {
    type: String,
    unique: true,
    sparse: true,
  },
  gateway: {
    type: String,
    enum: ['sandbox', 'razorpay', 'stripe'],
    default: 'sandbox',
  },
  method: {
    type: String,
    enum: ['sandbox_escrow', 'upi', 'card', 'netbanking', 'wallet'],
    default: 'sandbox_escrow',
  },
  gigId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Gig',
    required: true,
    index: true,
  },
  startupId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Startup',
    required: true,
    index: true,
  },
  studentId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Student',
    default: null,
    index: true,
  },
  payerUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  payeeUserId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
  },
  amount: {
    type: Number,
    required: [true, 'Payment amount is required'],
    min: [1, 'Amount must be at least 1'],
  },
  currency: {
    type: String,
    default: 'INR',
    uppercase: true,
  },
  platformFee: {
    type: Number,
    required: true,
    min: 0,
    default: 0,
  },
  netPayout: {
    type: Number,
    required: true,
    min: 0,
    default: 0,
  },
  status: {
    type: String,
    enum: ['created', 'escrow_held', 'released', 'refunded', 'failed', 'disputed'],
    default: 'created',
    index: true,
  },
  signature: {
    type: String,
    default: '',
  },
  failureReason: {
    type: String,
    default: '',
  },
  auditLog: {
    type: [auditEntrySchema],
    default: [],
  },
  paidAt: { type: Date, default: null },
  releasedAt: { type: Date, default: null },
  refundedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

paymentSchema.index({ startupId: 1, status: 1, createdAt: -1 });
paymentSchema.index({ studentId: 1, status: 1, createdAt: -1 });
paymentSchema.index({ gigId: 1, status: 1 });

paymentSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

const Payment = mongoose.model('Payment', paymentSchema);
module.exports = Payment;

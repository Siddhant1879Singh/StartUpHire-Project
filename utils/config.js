require('dotenv').config();
const crypto = require('crypto');

const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/SUHire',
  sessionSecret:
    process.env.SESSION_SECRET ||
    crypto.createHash('sha256').update('gignite-dev-session-key').digest('hex'),
  payment: {
    mode: process.env.PAYMENT_MODE || 'sandbox',
    webhookSecret:
      process.env.PAYMENT_WEBHOOK_SECRET ||
      crypto.createHash('sha256').update('gignite-sandbox-webhook-secret').digest('hex'),
    platformFeePercent: Math.min(
      Math.max(parseFloat(process.env.PLATFORM_FEE_PERCENT || '5'), 0),
      25
    ),
    razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
    razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
    stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  },
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_KEY || '',
    apiSecret: process.env.CLOUDINARY_SECRET || '',
    enabled: Boolean(
      process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_KEY &&
        process.env.CLOUDINARY_SECRET
    ),
  },
  email: {
    user: process.env.EMAIL_USER || '',
    pass: process.env.EMAIL_PASS || '',
    mode: process.env.EMAIL_MODE || '',
    enabled:
      process.env.EMAIL_MODE !== 'mock' &&
      Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS),
  },
};

module.exports = config;

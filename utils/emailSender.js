const nodemailer = require('nodemailer');
const config = require('./config');

const sentLog = [];
let transporter = null;

if (config.email.enabled) {
  transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: config.email.user,
      pass: config.email.pass,
    },
  });
}

const sendEmail = async (to, subject, html) => {
  const entry = {
    to,
    subject,
    timestamp: new Date().toISOString(),
    mode: config.email.enabled ? 'smtp' : 'mock',
  };

  if (!config.email.enabled || !transporter) {
    sentLog.push(entry);
    if (sentLog.length > 200) sentLog.shift();
    return { ok: true, mocked: true, messageId: `mock_${Date.now()}` };
  }

  try {
    const info = await transporter.sendMail({
      from: `"StartUpHire (Gignite)" <${config.email.user}>`,
      to,
      subject,
      html,
    });
    sentLog.push({ ...entry, messageId: info.messageId });
    return { ok: true, mocked: false, messageId: info.messageId };
  } catch (error) {
    console.error('Failed to send email:', error.message);
    return { ok: false, error: error.message };
  }
};

sendEmail.getSentLog = () => sentLog.slice();
sendEmail.clearSentLog = () => {
  sentLog.length = 0;
};

module.exports = sendEmail;

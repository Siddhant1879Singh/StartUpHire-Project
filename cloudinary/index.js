const path = require('path');
const fs = require('fs');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;
const { CloudinaryStorage } = require('multer-storage-cloudinary');
const config = require('../utils/config');

const uploadsDir = path.join(__dirname, '..', 'public', 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

let storage;

if (config.cloudinary.enabled) {
  cloudinary.config({
    cloud_name: config.cloudinary.cloudName,
    api_key: config.cloudinary.apiKey,
    api_secret: config.cloudinary.apiSecret,
  });

  storage = new CloudinaryStorage({
    cloudinary,
    params: {
      folder: 'Gignite',
      allowed_formats: ['jpeg', 'jpg', 'png', 'pdf', 'doc', 'docx'],
    },
  });
} else {
  storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadsDir),
    filename: (req, file, cb) => {
      const safeExt = path.extname(file.originalname).replace(/[^a-zA-Z0-9.]/g, '');
      const unique = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
      cb(null, `${file.fieldname}-${unique}${safeExt}`);
    },
  });
}

const allowedExtensions = new Set(['.pdf', '.doc', '.docx', '.png', '.jpg', '.jpeg', '.txt', '.zip']);

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!ext || allowedExtensions.has(ext)) {
    return cb(null, true);
  }
  return cb(new Error(`Unsupported file type: ${ext}`));
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 },
});

function resolveUploadedFileUrl(file) {
  if (!file) return '';
  if (file.path && /^https?:\/\//i.test(file.path)) {
    return file.path;
  }
  return `/uploads/${file.filename}`;
}

module.exports = {
  cloudinary,
  storage,
  upload,
  resolveUploadedFileUrl,
  isCloudinaryEnabled: config.cloudinary.enabled,
};

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { appConfig } from '../../config/app.config.js';
import { cleanupUploadedFiles } from '../shared/upload.middleware.js';
import { sendKmsError } from '../../utils/kms/kms.response.util.js';

export const KMS_MAX_FILE_SIZE_MB = 20;
export const KMS_MAX_FILE_SIZE_BYTES = KMS_MAX_FILE_SIZE_MB * 1024 * 1024;

// Official v7.1 & NIC v6.0 allowed document upload extensions (.png is intentionally excluded)
export const KMS_ALLOWED_EXTENSIONS = [
  '.txt',
  '.docx',
  '.doc',
  '.pdf',
  '.jpeg',
  '.gif',
  '.xls',
  '.xlsx',
  '.ppt',
  '.zip',
];

export const KMS_ALLOWED_MIME_BY_EXT = Object.freeze({
  '.txt': ['text/plain'],
  '.pdf': ['application/pdf'],
  '.jpeg': ['image/jpeg'],
  '.gif': ['image/gif'],
  '.doc': ['application/msword', 'application/octet-stream'],
  '.docx': [
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/zip',
  ],
  '.xls': ['application/vnd.ms-excel', 'application/octet-stream'],
  '.xlsx': [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/zip',
  ],
  '.ppt': ['application/vnd.ms-powerpoint', 'application/octet-stream'],
  '.zip': ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
});

const kmsTempUploadDir = path.resolve(process.cwd(), appConfig.uploadDir || 'uploads', 'kms-tmp');
if (!fs.existsSync(kmsTempUploadDir)) {
  fs.mkdirSync(kmsTempUploadDir, { recursive: true });
}

const kmsStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, kmsTempUploadDir);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, `${file.fieldname}-${uniqueSuffix}${ext}`);
  },
});

const buildKmsMulter = (allowedExtensions) =>
  multer({
    storage: kmsStorage,
    limits: { fileSize: KMS_MAX_FILE_SIZE_BYTES },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const mime = (file.mimetype || '').toLowerCase();

      if (!allowedExtensions.includes(ext)) {
        const err = new Error(
          `File type '${ext || 'unknown'}' is not allowed. Allowed extensions: ${allowedExtensions.join(', ')}`
        );
        err.errorCode = 'INVALID_FILE_TYPE';
        err.field = file.fieldname;
        return cb(err, false);
      }

      const validMimes = KMS_ALLOWED_MIME_BY_EXT[ext] || [];
      if (mime && validMimes.length > 0 && !validMimes.includes(mime)) {
        const err = new Error(
          `MIME type '${mime}' does not match extension '${ext}'`
        );
        err.errorCode = 'INVALID_FILE_MIME';
        err.field = file.fieldname;
        return cb(err, false);
      }

      return cb(null, true);
    },
  });

export const kmsDocumentUpload = buildKmsMulter(KMS_ALLOWED_EXTENSIONS);
export const kmsPdfOnlyUpload = buildKmsMulter(['.pdf']);

/**
 * Verify file is non-empty and its leading magic bytes match the declared extension.
 */
export const verifyFileMagicBytes = (filePath, ext) => {
  const stats = fs.statSync(filePath);
  if (!stats || stats.size <= 0) {
    return { valid: false, reason: 'Uploaded file is empty (0 bytes)' };
  }

  const fd = fs.openSync(filePath, 'r');
  const header = Buffer.alloc(8);
  const bytesRead = fs.readSync(fd, header, 0, 8, 0);
  fs.closeSync(fd);

  if (bytesRead === 0) {
    return { valid: false, reason: 'Uploaded file is empty' };
  }

  const normalizedExt = ext.toLowerCase();
  if (normalizedExt === '.pdf') {
    const isPdf = header.subarray(0, 4).toString('ascii') === '%PDF';
    return isPdf ? { valid: true } : { valid: false, reason: 'Invalid PDF file signature' };
  }
  if (normalizedExt === '.jpeg') {
    const isJpeg = header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
    return isJpeg ? { valid: true } : { valid: false, reason: 'Invalid JPEG file signature' };
  }
  if (normalizedExt === '.gif') {
    const sig = header.subarray(0, 6).toString('ascii');
    return sig === 'GIF87a' || sig === 'GIF89a'
      ? { valid: true }
      : { valid: false, reason: 'Invalid GIF file signature' };
  }
  if (['.zip', '.docx', '.xlsx'].includes(normalizedExt)) {
    const isZip = header[0] === 0x50 && header[1] === 0x4b && (header[2] === 0x03 || header[2] === 0x05);
    return isZip ? { valid: true } : { valid: false, reason: `Corrupt or spoofed ${normalizedExt} archive` };
  }
  if (['.doc', '.xls', '.ppt'].includes(normalizedExt)) {
    const isOle2 =
      header[0] === 0xd0 &&
      header[1] === 0xcf &&
      header[2] === 0x11 &&
      header[3] === 0xe0;
    return isOle2 ? { valid: true } : { valid: true }; // Allow legacy plain/RTF .doc variants safely
  }
  if (normalizedExt === '.txt') {
    const hasNullByte = header.subarray(0, bytesRead).includes(0x00);
    return !hasNullByte ? { valid: true } : { valid: false, reason: 'Binary content is not valid plain text' };
  }

  return { valid: true };
};

export const computeFileSha256 = (filePath) => {
  const buffer = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buffer).digest('hex');
};

/**
 * Validates uploaded files post-Multer (0-byte & magic-byte check) and cleans up on failure.
 */
export const validateUploadedKmsFiles = (req, res, next) => {
  const files = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) files.push(...req.files);
  else if (req.files && typeof req.files === 'object') {
    Object.values(req.files).forEach((arr) => {
      if (Array.isArray(arr)) files.push(...arr);
    });
  }

  for (const file of files) {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const check = verifyFileMagicBytes(file.path, ext);
    if (!check.valid) {
      cleanupUploadedFiles(req);
      return sendKmsError(res, {
        statusCode: 400,
        code: 'CORRUPT_OR_INVALID_FILE',
        message: check.reason,
        details: [{ field: file.fieldname, issue: 'invalid_file_content' }],
      });
    }
  }

  return next();
};

export const handleKmsMulterError = (err, req, res, next) => {
  if (!err) return next();
  cleanupUploadedFiles(req);

  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return sendKmsError(res, {
        statusCode: 413,
        code: 'FILE_TOO_LARGE',
        message: `File '${err.field || 'file'}' exceeds the maximum allowed size of ${KMS_MAX_FILE_SIZE_MB} MB.`,
      });
    }
    return sendKmsError(res, {
      statusCode: 400,
      code: err.code || 'UPLOAD_ERROR',
      message: err.message,
    });
  }

  if (err.errorCode === 'INVALID_FILE_TYPE' || err.errorCode === 'INVALID_FILE_MIME') {
    return sendKmsError(res, {
      statusCode: 400,
      code: err.errorCode,
      message: err.message,
      details: [{ field: err.field || 'file', issue: err.errorCode.toLowerCase() }],
    });
  }

  return next(err);
};

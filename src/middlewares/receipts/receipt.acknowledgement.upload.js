import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { appConfig } from '../../config/app.config.js';
import { handleMulterError } from '../shared/upload.middleware.js';

const publicRoot = path.resolve(appConfig.uploadDir || 'uploads');
export const acknowledgementPrivateRoot = path.resolve(publicRoot, '..', path.basename(publicRoot) + '-private', 'receipt-acknowledgements');
fs.mkdirSync(acknowledgementPrivateRoot, { recursive: true, mode: 0o700 });

const upload = multer({
  storage: multer.diskStorage({
    destination: acknowledgementPrivateRoot,
    filename: (_req, _file, cb) => cb(null, randomUUID() + '.pdf'),
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (path.extname(file.originalname).toLowerCase() === '.pdf' && file.mimetype === 'application/pdf') return cb(null, true);
    const error = new Error('Only PDF files are allowed');
    error.code = 'INVALID_FILE_TYPE';
    return cb(error);
  },
});

export const acknowledgementPdfUpload = (field) => [
  upload.single(field), handleMulterError, (req, res, next) => {
    let cleaned = false;
    const cleanup = () => {
      if (!cleaned && req.file?.path && !req.keepAcknowledgementUpload) {
        cleaned = true;
        fs.unlink(req.file.path, () => {});
      }
    };
    res.once('finish', cleanup);
    res.once('close', cleanup);
    next();
  },
];

import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { KmsIdempotencyKey } from '../../models/kms/kms.idempotency.model.js';
import { sendKmsError } from '../../utils/kms/kms.response.util.js';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const computeRequestHash = (req) => {
  const fileFingerprint = [];
  if (req.file) {
    fileFingerprint.push({
      originalname: req.file.originalname,
      size: req.file.size,
      mimetype: req.file.mimetype,
    });
  }
  if (Array.isArray(req.files)) {
    for (const file of req.files) {
      fileFingerprint.push({
        originalname: file.originalname,
        size: file.size,
        mimetype: file.mimetype,
      });
    }
  }

  const payload = JSON.stringify({
    body: req.body || {},
    files: fileFingerprint,
  });

  return crypto.createHash('sha256').update(payload).digest('hex');
};

/**
 * Enforces optional Idempotency-Key header on create/batch/copy/upload endpoints.
 * Replays identical responses on retry; returns 409 if the same key is reused with a different payload.
 */
export const enforceKmsIdempotency = async (req, res, next) => {
  const rawKey = req.headers['idempotency-key'];
  if (!rawKey || typeof rawKey !== 'string' || !rawKey.trim()) {
    return next();
  }

  const key = rawKey.trim();
  const userId = req.user?.id || req.user?._id;
  if (!userId || mongoose.connection.readyState !== 1) {
    return next();
  }

  const method = req.method.toUpperCase();
  const path = req.baseUrl + req.path;
  const requestHash = computeRequestHash(req);

  try {
    const existing = await KmsIdempotencyKey.findOne({
      key,
      userId,
      method,
      path,
    }).lean();

    if (existing) {
      if (existing.requestHash !== requestHash) {
        return sendKmsError(res, {
          statusCode: 409,
          code: 'IDEMPOTENCY_KEY_CONFLICT',
          message: 'Idempotency-Key was already used with a different request payload',
        });
      }
      return res.status(existing.responseStatus).json(existing.responseBody);
    }

    const originalJson = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        KmsIdempotencyKey.create({
          key,
          userId,
          method,
          path,
          requestHash,
          responseStatus: res.statusCode,
          responseBody: body,
          expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
        }).catch(() => {});
      }
      return originalJson(body);
    };

    return next();
  } catch (error) {
    return next(error);
  }
};

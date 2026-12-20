import mongoose from 'mongoose';
import { KmsAuditLog } from '../../models/kms/kms.audit.log.model.js';

/**
 * Append-only KMS audit logger. Never throws to avoid blocking primary operations.
 */
export const recordKmsAudit = async ({
  user = null,
  actorId = null,
  action,
  entityType = '',
  targetType = '',
  entityId = null,
  targetId = null,
  metadata = null,
  req = null,
}) => {
  try {
    if (mongoose.connection.readyState !== 1) return null;

    const ipAddress =
      req?.headers?.['x-forwarded-for']?.split(',')[0]?.trim() ||
      req?.ip ||
      req?.socket?.remoteAddress ||
      '';

    const userAgent = req?.headers?.['user-agent'] || '';

    return await KmsAuditLog.create({
      userId: user?.id || user?._id || actorId || null,
      action,
      entityType: entityType || targetType || '',
      entityId: entityId || targetId || null,
      ipAddress,
      userAgent,
      metadata,
      timestamp: new Date(),
    });
  } catch (err) {
    console.warn('KMS audit log write warning:', err.message);
    return null;
  }
};

import { cleanupUploadedFiles } from '../shared/upload.middleware.js';
import { sendKmsError } from '../../utils/kms/kms.response.util.js';

/**
 * 404 handler scoped strictly to /api/kms/*
 */
export const kmsNotFoundHandler = (req, res, _next) => {
  return sendKmsError(res, {
    statusCode: 404,
    code: 'ROUTE_NOT_FOUND',
    message: `Route not found: ${req.method} ${req.originalUrl}`,
  });
};

/**
 * Centralized KMS v1 error handler returning { success: false, error: { code, message, details } }
 */
export const kmsErrorHandler = (err, req, res, _next) => {
  cleanupUploadedFiles(req);

  if (err?.code === 11000) {
    const duplicateField = Object.keys(err.keyPattern || err.keyValue || {})[0] || 'field';
    return sendKmsError(res, {
      statusCode: 409,
      code: 'DUPLICATE_RESOURCE',
      message: `A record with this ${duplicateField} already exists`,
      details: [{ field: duplicateField, issue: 'duplicate_value' }],
    });
  }

  if (err?.name === 'ValidationError') {
    const details = Object.values(err.errors || {}).map((item) => ({
      field: item.path,
      issue: item.message,
    }));
    return sendKmsError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: details[0]?.issue || err.message || 'Validation failed',
      details,
    });
  }

  if (err?.name === 'CastError') {
    return sendKmsError(res, {
      statusCode: 400,
      code: 'INVALID_IDENTIFIER',
      message: `Invalid ${err.path || 'id'} format`,
      details: [{ field: err.path || 'id', issue: 'invalid_object_id' }],
    });
  }

  const statusCode = err?.status || err?.statusCode || 500;
  return sendKmsError(res, {
    statusCode,
    code: err?.errorCode || (statusCode >= 500 ? 'INTERNAL_SERVER_ERROR' : 'REQUEST_ERROR'),
    message: err?.message || 'Internal Server Error',
    details: err?.details || null,
  });
};

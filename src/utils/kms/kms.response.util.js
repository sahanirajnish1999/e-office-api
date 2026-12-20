/**
 * Standardized KMS v1 Response & Pagination Helpers
 */

export const getKmsPagination = (query = {}, defaultLimit = 20, maxLimit = 100) => {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const rawLimit = query.limit ?? query.pageSize;
  const limit = Math.min(maxLimit, Math.max(1, parseInt(rawLimit, 10) || defaultLimit));
  const skip = (page - 1) * limit;

  return { page, limit, skip };
};

export const buildKmsMeta = ({ total = 0, page = 1, limit = 20 }) => {
  const safeTotal = Math.max(0, Number(total) || 0);
  const totalPages = Math.max(1, Math.ceil(safeTotal / limit));
  return {
    page,
    limit,
    total: safeTotal,
    totalPages,
  };
};

export const sendKmsSuccess = (
  res,
  { statusCode = 200, message = 'Success', data = null, meta = null } = {}
) => {
  const payload = {
    success: true,
    message,
    data,
  };
  if (meta) {
    payload.meta = meta;
  }
  return res.status(statusCode).json(payload);
};

export const sendKmsPaginated = (
  res,
  { statusCode = 200, message = 'Success', items = [], total = 0, page = 1, limit = 20 } = {}
) =>
  sendKmsSuccess(res, {
    statusCode,
    message,
    data: items,
    meta: buildKmsMeta({ total, page, limit }),
  });

export const sendKmsError = (
  res,
  { statusCode = 400, code = 'BAD_REQUEST', message = 'Request failed', details = null } = {}
) => {
  const error = { code, message };
  if (Array.isArray(details) && details.length > 0) {
    error.details = details;
  }
  return res.status(statusCode).json({
    success: false,
    error,
  });
};

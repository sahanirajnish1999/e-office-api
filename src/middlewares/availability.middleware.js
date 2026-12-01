const READ_ONLY_BREAK_ALLOWLIST = new Set([
  '/api/user-status/timeline',
  '/api/users/profile',
  '/api/users/dashboard-summary',
  '/api/documents/dashboard-summary',
  '/api/documents/my-counts',
  '/api/documents/counts',
  '/api/email-requests/my',
  '/api/notifications/my',
  '/api/notifications/counts',
]);

const SINGLE_NOTIFICATION_GET_REGEX = /^\/api\/notifications\/[a-fA-F0-9]{24}$/;

export const getNormalizedApiPath = (req) => {
  const raw = (req.originalUrl || `${req.baseUrl || ''}${req.path || ''}` || '/').split('?')[0];
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
};

/**
 * Determines whether the current request is permitted even when a user is on a break.
 * Only read-only profile/notification/timeline/dashboard routes and POST /api/user-status/break/resume are allowed.
 */
export const isAllowedDuringBreak = (req) => {
  const method = (req.method || 'GET').toUpperCase();
  const apiPath = getNormalizedApiPath(req);

  if (method === 'POST' && apiPath === '/api/user-status/break/resume') {
    return true;
  }

  if (method === 'GET') {
    if (READ_ONLY_BREAK_ALLOWLIST.has(apiPath)) {
      return true;
    }
    if (SINGLE_NOTIFICATION_GET_REGEX.test(apiPath)) {
      return true;
    }
  }

  return false;
};

/**
 * In-memory middleware checking req.user.currentStatus (loaded in authenticateToken).
 * Zero extra DB queries. Blocks non-allowlisted APIs with HTTP 403 until user calls /break/resume.
 */
export const checkUserAvailability = (req, res, next) => {
  if (!req.user) {
    return next();
  }

  if (isAllowedDuringBreak(req)) {
    return next();
  }

  const currentStatus = req.user.currentStatus || 'available';
  if (currentStatus === 'available') {
    return next();
  }

  return res.status(403).json({
    success: false,
    code: 'USER_ON_BREAK',
    message: `Action blocked: You are currently on '${currentStatus}'. Please resume work to unlock all APIs.`,
  });
};

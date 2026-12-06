import { appConfig } from '../config/app.config.js';

const ALLOWED_METHODS = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
const ALLOWED_HEADERS = 'Content-Type, Authorization, X-Requested-With, Accept, Origin';

const getAllowedOrigins = () =>
  (process.env.FRONTEND_URL ?? appConfig.frontendUrl)
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);

export const corsMiddleware = (req, res, next) => {
  res.vary('Origin');

  const rawOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
  const origins = getAllowedOrigins();
  const isWildcard = origins.includes('*');
  const isExactMatch = Boolean(rawOrigin) && origins.includes(rawOrigin.replace(/\/+$/, ''));

  if (rawOrigin && (isWildcard || isExactMatch)) {
    if (isWildcard && !isExactMatch) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else {
      res.setHeader('Access-Control-Allow-Origin', rawOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
    }

    res.setHeader('Access-Control-Allow-Methods', ALLOWED_METHODS);
    res.setHeader(
      'Access-Control-Allow-Headers',
      req.headers['access-control-request-headers'] || ALLOWED_HEADERS
    );
    res.setHeader('Access-Control-Max-Age', '86400');
  }

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  return next();
};

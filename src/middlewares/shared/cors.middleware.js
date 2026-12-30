import cors from 'cors';
import { appConfig } from '../../config/app.config.js';

export const isOriginAllowed = (origin) => {
  if (!origin) return true;

  const cleanOrigin = origin.trim().replace(/\/+$/, '');

  // Localhost & LAN
  if (
    /^https?:\/\/localhost(:\d+)?$/.test(cleanOrigin) ||
    /^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(cleanOrigin) ||
    /^https?:\/\/0\.0\.0\.0(:\d+)?$/.test(cleanOrigin) ||
    /^https?:\/\/10\.\d{1,3}\.\d{1,3}\.\d{1,3}(:\d+)?$/.test(cleanOrigin) ||
    /^https?:\/\/192\.168\.\d{1,3}\.\d{1,3}(:\d+)?$/.test(cleanOrigin) ||
    /^https?:\/\/172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}(:\d+)?$/.test(cleanOrigin)
  ) {
    return true;
  }

  // Vercel & Netlify deployment preview / prod
  if (
    /^https?:\/\/([a-zA-Z0-9-]+\.)*vercel\.app$/.test(cleanOrigin) ||
    /^https?:\/\/([a-zA-Z0-9-]+\.)*netlify\.app$/.test(cleanOrigin)
  ) {
    return true;
  }

  const rawEnvUrls = process.env.FRONTEND_URLS || process.env.FRONTEND_URL || appConfig.frontendUrl || '';
  const envUrls = rawEnvUrls
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (envUrls.length === 0 || envUrls.includes('*') || envUrls.includes(cleanOrigin)) {
    return true;
  }

  return envUrls.some((u) => {
    try {
      const allowedHostname = new URL(u).hostname;
      const incomingHostname = new URL(cleanOrigin).hostname;
      return (
        incomingHostname === allowedHostname ||
        incomingHostname.endsWith(`.${allowedHostname}`)
      );
    } catch {
      return false;
    }
  });
};

export const corsMiddleware = cors({
  origin: (origin, callback) => {
    if (!origin || isOriginAllowed(origin)) {
      callback(null, true);
    } else {
      callback(null, false);
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
});

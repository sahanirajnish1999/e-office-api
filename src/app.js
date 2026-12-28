import express from 'express';
import morgan from 'morgan';
import path from 'node:path';
import apiRoutes from './routes/api.routes.js';
import kmsRoutes from './routes/kms/kms.routes.js';
import { corsMiddleware } from './middlewares/shared/cors.middleware.js';
import { authenticateToken } from './middlewares/shared/auth.middleware.js';
import { notFoundHandler, errorHandler } from './middlewares/shared/error.middleware.js';
import { appConfig } from './config/app.config.js';

const app = express();
app.disable('x-powered-by');

// HTTP request logger
app.use(morgan('dev'));

// CORS configuration (reads allowed origin(s) from FRONTEND_URL)
app.use(corsMiddleware);

const stripJsonComments = (text) =>
  text.replace(
    /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    (match) => (match.startsWith('"') ? match : '')
  );

// Body parsers: fast-path standard JSON and only strip inline comments outside strings when needed
app.use(express.text({ type: ['application/json', 'text/plain'], limit: '2mb' }));
app.use((req, res, next) => {
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      req.body = JSON.parse(req.body);
    } catch {
      try {
        const stripped = stripJsonComments(req.body).trim();
        req.body = stripped ? JSON.parse(stripped) : {};
      } catch (err) {
        err.status = 400;
        return next(err);
      }
    }
  }
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Strip MongoDB operator keys (starting with '$' or containing '.') from request objects
const sanitizeMongoKeys = (target) => {
  if (!target || typeof target !== 'object') return;
  if (Array.isArray(target)) {
    target.forEach(sanitizeMongoKeys);
    return;
  }
  for (const key of Object.keys(target)) {
    if (key.startsWith('$') || key.includes('.')) {
      delete target[key];
    } else {
      sanitizeMongoKeys(target[key]);
    }
  }
};

app.use((req, _res, next) => {
  sanitizeMongoKeys(req.body);
  sanitizeMongoKeys(req.query);
  sanitizeMongoKeys(req.params);
  next();
});

// Block raw unauthenticated static access to protected KMS files
app.use('/uploads/kms', (_req, res) => {
  res.status(403).json({
    success: false,
    error: {
      code: 'FORBIDDEN_STATIC_ACCESS',
      message: 'Direct static access to KMS files is disabled. Use /api/kms/documents/:id/file.',
    },
  });
});

// Serve uploaded files statically for legacy eFile routes (authenticated users only)
app.use(
  '/uploads',
  authenticateToken,
  express.static(path.resolve(process.cwd(), appConfig.uploadDir || 'uploads'), {
    setHeaders: (res) => {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  })
);

// Root health check endpoint
app.get('/', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    message: 'Server is running and healthy.',
    timestamp: new Date().toISOString(),
  });
});

// Mount KMS v1 routes (isolated envelope & error pipeline)
app.use('/api/kms', kmsRoutes);

// Mount modular API routes
app.use('/api', apiRoutes);

// Error handling middlewares
app.use(notFoundHandler);
app.use(errorHandler);

export default app;

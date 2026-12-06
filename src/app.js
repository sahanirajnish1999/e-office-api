import express from 'express';
import morgan from 'morgan';
import path from 'node:path';
import apiRoutes from './routes/api.routes.js';
import { corsMiddleware } from './middlewares/cors.middleware.js';
import { notFoundHandler, errorHandler } from './middlewares/error.middleware.js';
import { appConfig } from './config/app.config.js';

const app = express();

// HTTP request logger
app.use(morgan('dev'));

// CORS configuration (reads allowed origin(s) from FRONTEND_URL)
app.use(corsMiddleware);

// Body parsers: fast-path standard JSON and only strip inline comments when present (e.g. Postman)
app.use(express.text({ type: ['application/json', 'text/plain'] }));
app.use((req, res, next) => {
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      const hasComments = req.body.includes('//') || req.body.includes('/*');
      const source = hasComments
        ? req.body.replace(/\/\*[\s\S]*?\*\/|([^:]|^)\/\/.*$/gm, '$1')
        : req.body;
      req.body = source.trim() ? JSON.parse(source) : {};
    } catch (err) {
      return next(err);
    }
  }
  next();
});
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files statically
app.use('/uploads', express.static(path.resolve(process.cwd(), appConfig.uploadDir)));

// Root health check endpoint
app.get('/', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    message: 'Ankit kashyap',
    timestamp: new Date().toISOString(),
  });
});

// Mount modular API routes
app.use('/api', apiRoutes);

// Error handling middlewares
app.use(notFoundHandler);
app.use(errorHandler);

export default app;

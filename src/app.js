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

const stripJsonComments = (text) =>
  text.replace(
    /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/.*$/gm,
    (match) => (match.startsWith('"') ? match : '')
  );

// Body parsers: fast-path standard JSON and only strip inline comments outside strings when needed
app.use(express.text({ type: ['application/json', 'text/plain'] }));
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
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve uploaded files statically
app.use('/uploads', express.static(path.resolve(process.cwd(), appConfig.uploadDir || 'uploads')));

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

import dotenv from 'dotenv';

dotenv.config();

export const appConfig = {
  port: process.env.PORT,
  frontendUrl: process.env.FRONTEND_URL?.trim(),
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN,
  smtp: {
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : undefined,
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
  uploadDir: process.env.UPLOAD_DIR,
  employeeIdPrefix: process.env.EMPLOYEE_ID_PREFIX?.trim().toUpperCase(),
  orgLogoUrl: process.env.ORG_LOGO_URL,
};

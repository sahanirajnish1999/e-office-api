import { Router } from 'express';
import authRoutes from './auth/auth.routes.js';
import userRoutes from './users/user.routes.js';
import ministryRoutes from './organization/ministry.routes.js';
import departmentRoutes from './organization/department.routes.js';
import employeeRoutes from './users/employee.routes.js';
import emailRequestRoutes from './auth/email.request.routes.js';
import documentRoutes from './documents/document.routes.js';
import virtualStickyRoutes from './collaboration/virtual.sticky.routes.js';
import notificationRoutes from './notifications/notification.routes.js';
import documentWorkflowStatusRoutes from './documents/document.workflow.status.routes.js';
import userStatusRoutes from './users/user.status.routes.js';
import documentOptionRoutes from './documents/document.option.routes.js';
import receiptRoutes from './receipts/receipt.routes.js';
import noteRoutes from './collaboration/note.routes.js';

const router = Router();

router.use('/auth', authRoutes);
router.use('/users', userRoutes);
router.use('/ministries', ministryRoutes);
router.use('/departments', departmentRoutes);
router.use('/employees', employeeRoutes);
router.use('/email-requests', emailRequestRoutes);
router.use('/documents', documentRoutes);
router.use('/document-statuses', documentWorkflowStatusRoutes);
router.use('/virtual-stickies', virtualStickyRoutes);
router.use('/notifications', notificationRoutes);
router.use('/user-status', userStatusRoutes);
router.use('/document-options', documentOptionRoutes);
router.use('/receipts', receiptRoutes);
router.use('/notes', noteRoutes);

export default router;

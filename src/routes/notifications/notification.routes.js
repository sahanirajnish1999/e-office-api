import { Router } from 'express';
import {
  getNotificationCounts,
  listNotifications,
  createNotification,
  getNotificationById,
  markAsRead,
  markAllAsRead,
  updateNotification,
  deleteNotification,
} from '../../controllers/notifications/notification.controller.js';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { checkPermission } from '../../middlewares/shared/permission.middleware.js';

const router = Router();

// All notification operations require authentication
router.use(authenticateToken);

// 1. Specific Counts API: total, global, specific user, self, unread (Admin Desk Only)
router.get('/counts', checkPermission('canViewNotifications'), getNotificationCounts);

// 2. Mark all notifications as read (All Users)
router.patch('/mark-all-read', checkPermission('canViewNotifications'), markAllAsRead);

// 3. Role-Based Paginated Notifications Feed (All Users - Own Feed Only)
router.get('/', checkPermission('canViewNotifications'), listNotifications);

// 5. Create notification / broadcast / reminder
router.post('/', checkPermission('canManageReminders'), createNotification);

// 6. Get notification details by ID
router.get('/:id', checkPermission('canViewNotifications'), getNotificationById);

// 7. Mark single notification as read
router.patch('/:id/read', checkPermission('canViewNotifications'), markAsRead);

// 8. Update notification (Super Admin can edit any; other users can edit own self notifications)
router.patch('/:id', checkPermission('canManageReminders'), updateNotification);

// 9. Delete notification (Sender, Receiver, or Super Admin)
router.delete('/:id', checkPermission('canViewNotifications'), deleteNotification);

export default router;

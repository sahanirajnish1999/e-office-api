import { Router } from 'express';
import {
  createSticky,
  getStickiesByDocument,
  approveSticky,
  updateSticky,
  deleteSticky,
} from '../controllers/document.sticky.controller.js';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { checkPermission } from '../middlewares/permission.middleware.js';
import { upload, handleMulterError, autoCleanupOnError } from '../middlewares/upload.middleware.js';

const router = Router();

// All sticky operations require authentication
router.use(authenticateToken);

// 1. Create a sticky note (supports optional attachment)
router.post(
  '/',
  checkPermission('canUseStickyNotes'),
  upload.single('attachment'),
  handleMulterError,
  autoCleanupOnError,
  createSticky
);

// 2. Get stickies for a document
router.get('/document/:documentId', checkPermission('canViewMyFiles'), getStickiesByDocument);

// 3. Edit an unlocked sticky note
router.patch(
  '/:id',
  checkPermission('canUseStickyNotes'),
  upload.single('attachment'),
  handleMulterError,
  autoCleanupOnError,
  updateSticky
);

// 4. Approve a sticky note (internal permission check in controller)
router.patch('/:id/approve', approveSticky);

// 5. Delete an unlocked sticky note
router.delete('/:id', checkPermission('canUseStickyNotes'), deleteSticky);

export default router;

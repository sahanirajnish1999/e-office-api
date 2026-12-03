import { Router } from 'express';
import {
  createReceipt,
  listReceipts,
  listAdminReceipts,
  getReceiptById,
  forwardReceipt,
  getReceiptMovements,
  createFileFromReceipt,
  closeReceipt,
} from '../controllers/receipt.controller.js';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { authorizeRoles } from '../middlewares/role.middleware.js';
import { upload, handleMulterError, autoCleanupOnError } from '../middlewares/upload.middleware.js';

const router = Router();

router.use(authenticateToken);

router.post('/', upload.single('file'), handleMulterError, autoCleanupOnError, createReceipt);
router.get('/', listReceipts);
router.get('/admin', authorizeRoles('super_admin', 'ministry_admin', 'department_admin'), listAdminReceipts);
router.get('/:id', getReceiptById);
router.post('/:id/forward', forwardReceipt);
router.get('/:id/movements', getReceiptMovements);
router.post('/:id/create-file', createFileFromReceipt);
router.patch('/:id/close', closeReceipt);

export default router;

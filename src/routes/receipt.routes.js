import { Router } from 'express';
import {
  createReceipt,
  getReceipts,
  getReceiptById,
  forwardReceipt,
  recallReceiptForward,
  getReceiptMovements,
  createFileFromReceipt,
  closeReceipt,
} from '../controllers/receipt.controller.js';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { upload, handleMulterError, autoCleanupOnError } from '../middlewares/upload.middleware.js';

const router = Router();

router.use(authenticateToken);

router.post('/', upload.single('file'), handleMulterError, autoCleanupOnError, createReceipt);
// Unified GET endpoint: supports ?receiptId=<id>, ?isAdmin=true, or ?scope=inbox|created|sent
router.get('/', getReceipts);
router.post('/:id/forward', forwardReceipt);
router.post('/:id/forward/:movementId/recall', recallReceiptForward);
router.get('/:id/movements', getReceiptMovements);
router.get('/:id', getReceiptById);
router.post('/:id/create-file', createFileFromReceipt);
router.patch('/:id/close', closeReceipt);

export default router;

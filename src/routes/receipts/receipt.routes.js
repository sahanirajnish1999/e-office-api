import { Router } from 'express';
import acknowledgementRoutes, { acknowledgementPdfUpload } from './receipt.acknowledgement.routes.js';
import { createAcknowledgement } from '../../controllers/receipts/receipt.acknowledgement.controller.js';
import {
  createReceipt,
  getReceipts,
  getForwardableReceiptOptions,
  getReceiptById,
  forwardReceipt,
  recallReceiptForward,
  getReceiptMovements,
  createFileFromReceipt,
  closeReceipt,
  bulkCloseReceipts,
  bulkReopenReceipts,
  getAllReceiptLogs,
} from '../../controllers/receipts/receipt.controller.js';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { upload, handleMulterError, autoCleanupOnError } from '../../middlewares/shared/upload.middleware.js';

const router = Router();

router.use(authenticateToken);

router.post('/', upload.single('file'), handleMulterError, autoCleanupOnError, createReceipt);
// Unified GET endpoint: supports ?receiptId=<id>, ?isAdmin=true, or ?scope=inbox|created|sent
router.get('/', getReceipts);
router.get('/logs', getAllReceiptLogs);
router.use('/acknowledgements', acknowledgementRoutes);
router.post('/:receiptId/acknowledgements', acknowledgementPdfUpload('acknowledgementFile'), createAcknowledgement);
router.post('/bulk-close', bulkCloseReceipts);
router.post('/bulk-reopen', bulkReopenReceipts);
router.get('/forward-options', getForwardableReceiptOptions);
router.post('/:id/forward', forwardReceipt);
router.post('/:id/forward/:movementId/recall', recallReceiptForward);
router.get('/:id/movements', getReceiptMovements);
router.get('/:id', getReceiptById);
router.post('/:id/create-file', createFileFromReceipt);
router.post('/:id/close', closeReceipt);

export default router;

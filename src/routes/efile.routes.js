import { Router } from 'express';
import {
  createEFile,
  listEFiles,
  getEFileById,
  addEFileNote,
  getEFileNotes,
  updateEFileNote,
  deleteEFileNote,
  getAvailableReceiptsForEFile,
  attachReceiptsToEFile,
  getEFileReceipts,
  getEFileSendPreview,
  sendEFile,
  getEFileMovements,
  receiveEFileMovement,
  recallEFileMovement,
} from '../controllers/efile.controller.js';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { upload, handleMulterError, autoCleanupOnError } from '../middlewares/upload.middleware.js';

const router = Router();

router.use(authenticateToken);

// 1. Create & List / Open e-Office Files (Images 2 & 3)
router.post('/', createEFile);
router.get('/', listEFiles);
router.get('/:id', getEFileById);

// 2. Green / Yellow Notes with Optional Attachment (Images 4 & 5)
router.post('/:id/notes', upload.single('attachment'), handleMulterError, autoCleanupOnError, addEFileNote);
router.get('/:id/notes', getEFileNotes);
router.patch('/:id/notes/:noteId', upload.single('attachment'), handleMulterError, autoCleanupOnError, updateEFileNote);
router.delete('/:id/notes/:noteId', deleteEFileNote);

// 3. Attach Receipt(s) & Table of Correspondences (Image 6)
router.get('/:id/receipts/available', getAvailableReceiptsForEFile);
router.post('/:id/receipts/attach', attachReceiptsToEFile);
router.get('/:id/receipts', getEFileReceipts);

// 4. Send Preview, Dropdowns & Movement (Images 7, 8 & 9)
router.get('/:id/send-preview', getEFileSendPreview);
router.post('/:id/send', sendEFile);
router.get('/:id/movements', getEFileMovements);
router.post('/:id/movements/:movementId/receive', receiveEFileMovement);
router.post('/:id/movements/:movementId/recall', recallEFileMovement);

export default router;

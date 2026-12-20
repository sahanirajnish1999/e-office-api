import { Router } from 'express';
import {
  createKmsDocument,
  listKmsDocuments,
  getKmsDocumentById,
  serveKmsDocumentFile,
  updateKmsDocument,
  deleteKmsDocument,
} from '../../controllers/kms/kms.document.controller.js';
import { changeKmsDocumentStatus } from '../../controllers/kms/kms.workflow.controller.js';
import {
  createKmsDocumentComment,
  updateOrDeleteKmsDocumentComment,
} from '../../controllers/kms/kms.engagement.controller.js';
import {
  kmsDocumentUpload,
  handleKmsMulterError,
  validateUploadedKmsFiles,
} from '../../middlewares/kms/kms.upload.middleware.js';
import { enforceKmsIdempotency } from '../../middlewares/kms/kms.idempotency.middleware.js';

const router = Router();

const uploadFields = kmsDocumentUpload.fields([
  { name: 'file', maxCount: 1 },
  { name: 'referenceDocument', maxCount: 1 },
  { name: 'files', maxCount: 10 },
]);

// Collection & Creation (handles single, OnlineDocument, Link, batch, copy; list handles all tabs & ?mode=relevant)
router.get('/', listKmsDocuments);
router.post(
  '/',
  uploadFields,
  handleKmsMulterError,
  validateUploadedKmsFiles,
  enforceKmsIdempotency,
  createKmsDocument
);

// Unified File Preview (?download=false inline) & Download (?download=true attachment)
router.get('/:id/file', serveKmsDocumentFile);

// Phase 4: Unified Workflow State Machine
router.post('/:id/change-status', changeKmsDocumentStatus);

// Phase 7: Threaded Comments Writes (read via GET /documents/:id?include=comments)
router.post('/:id/comments', createKmsDocumentComment);
router.patch('/:id/comments/:commentId', updateOrDeleteKmsDocumentComment);

// Single Document CRUD (GET supports ?include=history,comments,all; PATCH handles metadata, rename, move, restore, notice-board & attachments)
router.get('/:id', getKmsDocumentById);
router.patch(
  '/:id',
  uploadFields,
  handleKmsMulterError,
  validateUploadedKmsFiles,
  updateKmsDocument
);
router.delete('/:id', deleteKmsDocument);

export default router;

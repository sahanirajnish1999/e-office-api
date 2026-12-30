import { createVolume } from '../../controllers/documents/document.volume.controller.js';
import { createPart } from '../../controllers/documents/document.part.controller.js';
import mongoose from 'mongoose';
import { Router } from 'express';
import {
  parkFile,
  listParkedFiles,
  updateParkingDueDate,
  unparkFile,
} from '../../controllers/documents/document.parking.controller.js';
import {
  createDocument,
  updateDocument,
  getDocumentById,
  updatePermissions,
  listDocumentPermissions,
  grantDocumentPermissions,
  revokeDocumentPermission,
  forwardDocument,
  sendDraftForward,
  resendForward,
  recallForward,
  receiveForward,
  getPendingReceiptForwards,
  updateForwardedPermissions,
  addSticky,
  employeeSelfDelete,
  departmentDelete,
  permanentDelete,
  getDocumentLogs,
  getMyDocumentCounts,
  searchAndListDocumentsAlphabetical,
  archiveDocument,
  bulkArchiveDocuments,
  bulkReopenDocuments,
  listArchivedDocuments,
  upsertDocumentContact,
  getAvailableReceiptsForDocument,
  attachReceiptNumbersToFile,
  getDocumentReceipts,
  detachDocumentReceipt,
  getDocumentSendPreview,
  getUnifiedDocuments,
  getUnifiedDocumentCounts,
  getUnifiedDocumentLogs,
  deleteDocument,
  reviewDocument,
} from '../../controllers/documents/document.controller.js';
import {
  createReplica,
  listReplicas,
  reviewReplica,
} from '../../controllers/documents/document.replica.controller.js';
import {
  getStickiesByDocument,
  approveSticky,
  updateSticky,
  deleteSticky,
} from '../../controllers/documents/document.sticky.controller.js';
import {
  createDocumentNote,
  getDocumentNotes,
  signDocumentNote,
  getNoteSignatureImage,
  updateDocumentNoteRequestedSigners,
  deleteDocumentNote,
} from '../../controllers/documents/document.note.controller.js';
import {
  createDocumentForm,
  getDocumentForms,
  updateDocumentForm,
  deleteDocumentForm,
} from '../../controllers/documents/document.form.controller.js';
import {
  createRemark,
  getRemarksByDocument,
  updateRemark,
  deleteRemark,
} from '../../controllers/documents/document.remark.controller.js';
import {
  uploadDocumentFile,
  getDocumentFiles,
  getDocumentFileById,
  streamDocumentFile,
  reviewDocumentFile,
  deleteDocumentFile,
} from '../../controllers/documents/document.file.controller.js';
import {
  createVirtualSticky,
  getVirtualStickies,
} from '../../controllers/collaboration/virtual.sticky.controller.js';
import documentSignatureRoutes from './document.signature.routes.js';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { authorizeRoles } from '../../middlewares/shared/role.middleware.js';
import { checkDocumentAccess } from '../../middlewares/documents/document.access.middleware.js';
import { checkPermission } from '../../middlewares/shared/permission.middleware.js';
import { upload, documentUpload, createUpload, handleMulterError, autoCleanupOnError } from '../../middlewares/shared/upload.middleware.js';

const stickyAttachmentUpload = createUpload([
  '.pdf',
  '.docx',
  '.doc',
  '.odt',
  '.opendoc',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.ppsx',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.txt',
]);

const router = Router();

// All document operations require authentication
router.use(authenticateToken);

// Keep the static route before /:id.
router.get('/parked', checkPermission('canViewMyFiles'), listParkedFiles);
router.post('/:id/park', checkDocumentAccess('canView'), parkFile);
router.patch('/:id/parking/due-date', checkDocumentAccess('canView'), updateParkingDueDate);
router.post('/:id/unpark', checkDocumentAccess('canView'), unparkFile);

// 1. Upload & List
router.post(
  '/',
  checkPermission('canCreateFile'),
  documentUpload.fields([
    { name: 'files' },
    { name: 'file', maxCount: 1 },
    { name: 'logo', maxCount: 1 },
  ]),
  handleMulterError,
  autoCleanupOnError,
  createDocument
);
router.put(
  '/:id',
  checkPermission('canCreateFile'),
  checkDocumentAccess('canEdit'),
  documentUpload.fields([
    { name: 'files' },
    { name: 'file', maxCount: 1 },
    { name: 'logo', maxCount: 1 },
  ]),
  handleMulterError,
  autoCleanupOnError,
  updateDocument
);
router.get('/', checkPermission('canViewMyFiles'), getUnifiedDocuments);

const authorizeDocumentLogsQuery = (req, res, next) => {
  const { documentId } = req.query;
  if (documentId === undefined || String(documentId).trim() === '') {
    return next();
  }

  const trimmedDocumentId = String(documentId).trim();
  if (!mongoose.Types.ObjectId.isValid(trimmedDocumentId)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid document ID format',
    });
  }

  req.params.id = trimmedDocumentId;
  return checkPermission('canViewMyFiles')(req, res, (permErr) => {
    if (permErr) return next(permErr);
    return checkDocumentAccess('canView')(req, res, next);
  });
};

// 2. Document Details & Logs
router.get('/logs', authorizeDocumentLogsQuery, getUnifiedDocumentLogs);
router.get('/files/counts', getUnifiedDocumentCounts);
router.get('/my-counts', checkPermission('canViewMyFiles'), getMyDocumentCounts);
router.get('/alphabetical', checkPermission('canSearchFiles'), searchAndListDocumentsAlphabetical);
router.get('/archived', checkPermission('canViewMyFiles'), listArchivedDocuments);
router.patch('/archive', bulkArchiveDocuments);
router.patch('/reopen', bulkReopenDocuments);
router.get('/forward/pending-receipt', getPendingReceiptForwards);
router.get(
  '/:id',
  checkPermission('canViewMyFiles'),
  checkDocumentAccess('canView', { allowPendingReceiver: true }),
  getDocumentById
);
router.put('/:id/contact', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), upsertDocumentContact);
router.get('/:id/logs', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), getDocumentLogs);

// 3. Permissions Management (Pattern B: Handles 500 - 2,000+ users cleanly)
router.patch(
  '/:id/permissions',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkDocumentAccess('canView'),
  updatePermissions
);
router.get(
  '/:id/permissions',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkDocumentAccess('canView'),
  listDocumentPermissions
);
router.post(
  '/:id/permissions/grant',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkDocumentAccess('canView'),
  grantDocumentPermissions
);
router.delete(
  '/:id/permissions/:userId',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkDocumentAccess('canView'),
  revokeDocumentPermission
);

// 4. Department / User Forwarding & Custody Lifecycle
router.get(
  '/:id/send-preview',
  checkPermission('canViewMyFiles'),
  checkDocumentAccess('canView'),
  getDocumentSendPreview
);
router.post(
  '/:id/forward',
  checkDocumentAccess('canView'),
  forwardDocument
);
router.post(
  '/:id/forward/:forwardId/send',
  checkDocumentAccess('canView'),
  sendDraftForward
);
router.post(
  '/:id/forward/:forwardId/resend',
  checkDocumentAccess('canView'),
  resendForward
);
router.post(
  '/:id/forward/:forwardId/recall',
  checkDocumentAccess('canView'),
  recallForward
);
router.post(
  '/:id/forward/:forwardId/receive',
  receiveForward
);
router.patch(
  '/:id/forwarded-permissions/:departmentId',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkDocumentAccess('canView'),
  updateForwardedPermissions
);

// 5. Interactive Collaboration: Remarks & Stickies
router.post('/:id/remarks', checkPermission('canAddRemarks'), checkDocumentAccess('canRemark'), createRemark);
router.get('/:id/remarks', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), getRemarksByDocument);
router.patch('/:id/remarks/:remarkId', checkPermission('canAddRemarks'), checkDocumentAccess('canRemark'), updateRemark);
router.delete('/:id/remarks/:remarkId', checkPermission('canAddRemarks'), checkDocumentAccess('canRemark'), deleteRemark);
router.post(
  '/:id/stickies',
  checkPermission('canUseStickyNotes'),
  checkDocumentAccess('canView'),
  stickyAttachmentUpload.single('attachment'),
  handleMulterError,
  autoCleanupOnError,
  addSticky
);
router.get('/:id/stickies', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), getStickiesByDocument);
router.patch(
  '/:id/stickies/:stickyId',
  checkPermission('canUseStickyNotes'),
  checkDocumentAccess('canView'),
  upload.single('attachment'),
  handleMulterError,
  autoCleanupOnError,
  updateSticky
);
router.patch('/:id/stickies/:stickyId/approve', checkDocumentAccess('canView'), approveSticky);
router.delete('/:id/stickies/:stickyId', checkPermission('canUseStickyNotes'), checkDocumentAccess('canView'), deleteSticky);

// 5.2 Attach Receipts (Table of Correspondences)
router.get('/:id/receipts/available', checkDocumentAccess('canView'), getAvailableReceiptsForDocument);
router.post('/:id/receipts/attach-numbers', checkDocumentAccess('canView'), attachReceiptNumbersToFile);
router.get('/:id/receipts', checkDocumentAccess('canView'), getDocumentReceipts);
router.delete('/:id/receipts/:attachmentId', checkDocumentAccess('canView'), detachDocumentReceipt);

// 5.5 Digital Signatures (OTP email verification & Admin review)
router.use('/:id/signatures', documentSignatureRoutes);

// 5.5.1 Document Notes & Note Signatures
router.post('/:id/notes', checkDocumentAccess('canView'), createDocumentNote);
router.get('/:id/notes', checkDocumentAccess('canView'), getDocumentNotes);
router.patch('/:id/notes/:noteId/requested-signers', checkDocumentAccess('canView'), updateDocumentNoteRequestedSigners);
router.post('/:id/notes/:noteId/sign', checkDocumentAccess('canView'), signDocumentNote);
router.get('/:id/notes/:noteId/signatures/:sigId/image', checkDocumentAccess('canView'), getNoteSignatureImage);
router.delete('/:id/notes/:noteId', checkDocumentAccess('canView'), deleteDocumentNote);

// 5.5.2 Document Forms (Attached to Document by pageNumber, with one-way lock)
router.post('/:id/forms', checkDocumentAccess('canView'), createDocumentForm);
router.get('/:id/forms', checkDocumentAccess('canView'), getDocumentForms);
router.patch('/:id/forms/:formId', checkDocumentAccess('canView'), updateDocumentForm);
router.delete('/:id/forms/:formId', checkDocumentAccess('canView'), deleteDocumentForm);

// 5.6 Attached Document Files
router.post(
  '/:id/files',
  checkPermission('canUploadDocuments'),
  checkDocumentAccess('canView'),
  upload.single('file'),
  handleMulterError,
  autoCleanupOnError,
  uploadDocumentFile
);
router.get('/:id/files', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), getDocumentFiles);
router.get('/:id/files/:fileId/stream', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), streamDocumentFile);
router.get('/:id/files/:fileId', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), getDocumentFileById);
router.patch(
  '/:id/files/:fileId/review',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkPermission('canViewApprovals'),
  checkDocumentAccess('canView'),
  reviewDocumentFile
);
router.delete('/:id/files/:fileId', checkDocumentAccess('canView'), deleteDocumentFile);

// 5.7 Personal Virtual Sticky Notes
router.post('/:id/virtual-stickies', checkDocumentAccess('canView'), createVirtualSticky);
router.get('/:id/virtual-stickies', checkDocumentAccess('canView'), getVirtualStickies);

router.post('/:id/volumes', checkDocumentAccess('canView'), createVolume);

router.post('/:id/parts', checkPermission('canCreateFile'), checkDocumentAccess('canView'), createPart);

// 6. Replicas / Suggested Changes
router.post(
  '/:id/replicas',
  checkPermission('canCreateReplica'),
  checkDocumentAccess('canSuggestChange'),
  upload.single('file'),
  handleMulterError,
  autoCleanupOnError,
  createReplica
);
router.get('/:id/replicas', checkPermission('canViewMyFiles'), checkDocumentAccess('canView'), listReplicas);
router.patch(
  '/replicas/:replicaId/review',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  checkPermission('canViewApprovals'),
  reviewReplica
);

// 7. Deletions & Retention
router.patch('/:id/review', checkDocumentAccess('canView'), reviewDocument);
router.patch('/:id/archive', archiveDocument);
router.delete('/:id/my-access', checkPermission('canDeletePartial'), checkDocumentAccess('canView'), employeeSelfDelete);
router.delete(
  '/:id/department',
  authorizeRoles('super_admin', 'department_admin'),
  checkPermission('canDeletePartial'),
  checkDocumentAccess('canView'),
  departmentDelete
);
router.delete('/:id/permanent', authorizeRoles('super_admin'), checkPermission('canDeletePermanent'), permanentDelete);
router.delete('/:id', checkDocumentAccess('canView'), deleteDocument);

export default router;

import { Router } from 'express';
import {
  listDocumentWorkflowStatuses,
  getDocumentStatusHistory,
} from '../../controllers/documents/document.workflow.status.controller.js';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';

const router = Router();

// All status endpoints require authentication
router.use(authenticateToken);

// 1. List document workflow statuses backed by DocumentForward
router.get('/', listDocumentWorkflowStatuses);

// 2. Document status timeline/history backed by DocumentForward
router.get('/document/:documentId', getDocumentStatusHistory);

export default router;

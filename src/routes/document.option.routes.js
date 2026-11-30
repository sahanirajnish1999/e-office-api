import { Router } from 'express';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { authorizeRoles } from '../middlewares/role.middleware.js';
import {
  getPublicDocumentOptions,
  getDocumentOptions,
  createDocumentOptions,
  updateDocumentOption,
  deleteDocumentOption,
} from '../controllers/document.option.controller.js';

const router = Router();

// Public endpoint for UI / users (no authentication required, lean payload only)
router.get('/public', getPublicDocumentOptions);

// Protected Admin management endpoints
router.use(authenticateToken, authorizeRoles('super_admin'));

router.get('/', getDocumentOptions);
router.post('/', createDocumentOptions);
router.put('/:id', updateDocumentOption);
router.patch('/:id', updateDocumentOption);
router.delete('/:id', deleteDocumentOption);

export default router;

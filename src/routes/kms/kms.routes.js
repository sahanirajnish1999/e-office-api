import { Router } from 'express';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { checkPermission } from '../../middlewares/shared/permission.middleware.js';
import {
  kmsNotFoundHandler,
  kmsErrorHandler,
} from '../../middlewares/kms/kms.error.middleware.js';
import {
  updateKmsPreferences,
  listKmsContentTypes,
  createKmsContentType,
  updateKmsContentType,
  deleteKmsContentType,
} from '../../controllers/kms/kms.admin.controller.js';
import kmsFolderRoutes from './kms.folder.routes.js';
import kmsDocumentRoutes from './kms.document.routes.js';
import {
  listKmsContactsOrPicker,
  createKmsContact,
  deleteKmsContact,
  listKmsGroups,
  createKmsGroup,
  updateKmsGroup,
  deleteKmsGroup,
  getKmsShares,
  updateKmsShares,
  removeOrQuitKmsShare,
} from '../../controllers/kms/kms.collaboration.controller.js';
import { searchKms } from '../../controllers/kms/kms.discovery.controller.js';
import {
  listKmsBookmarks,
  upsertKmsBookmark,
  deleteKmsBookmark,
  getKmsAnalytics,
} from '../../controllers/kms/kms.engagement.controller.js';

const router = Router();

// All KMS routes require valid JWT authentication
router.use(authenticateToken);

// Phase 1: Bootstrap Config (ContentTypes + ?include=preferences,departments,all) & Preferences Update
router.get('/content-types', listKmsContentTypes);
router.put('/preferences', updateKmsPreferences);
router.post('/content-types', checkPermission('canManageKmsTaxonomy'), createKmsContentType);
router.put('/content-types/:id', checkPermission('canManageKmsTaxonomy'), updateKmsContentType);
router.delete('/content-types/:id', checkPermission('canManageKmsTaxonomy'), deleteKmsContentType);

// Phase 2: Folders & Collections (Central Docs + My Docs)
router.use('/folders', kmsFolderRoutes);

// Phase 3 & 4: Core Documents, Discovery Tabs, Files, Workflow & Comments
router.use('/documents', kmsDocumentRoutes);

// Phase 5: Contact Book, Share Picker, My Groups & Unified Document/Folder Shares
router.get('/contacts', listKmsContactsOrPicker);
router.post('/contacts', createKmsContact);
router.delete('/contacts/:id', deleteKmsContact);
router.get('/groups', listKmsGroups);
router.post('/groups', createKmsGroup);
router.put('/groups/:id', updateKmsGroup);
router.delete('/groups/:id', deleteKmsGroup);
router.get('/shares', getKmsShares);
router.put('/shares', updateKmsShares);
router.delete('/shares', removeOrQuitKmsShare);

// Phase 6: Unified Search (Quick Search, 12-Field Advance Search & ?mode=browse Facets)
router.get('/search', searchKms);

// Phase 7: Unified Bookmarks (Subscriptions & Favorites) & Unified Analytics (Dashboard, MIS JSON/CSV, Audit Logs)
router.get('/bookmarks', listKmsBookmarks);
router.post('/bookmarks', upsertKmsBookmark);
router.delete('/bookmarks/:id', deleteKmsBookmark);
router.get('/analytics', getKmsAnalytics);

// Scoped KMS 404 and structured error handlers
router.use(kmsNotFoundHandler);
router.use(kmsErrorHandler);

export default router;

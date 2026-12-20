import { Router } from 'express';
import { getDocumentOptions } from '../../controllers/documents/document.option.controller.js';

const router = Router();

// Public endpoint returning static enum option lists from src/config/document.options.js
router.get('/', getDocumentOptions);

export default router;

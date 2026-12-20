import { Router } from 'express';
import {
  listKmsFolders,
  getKmsFolderById,
  createKmsFolder,
  updateKmsFolder,
  deleteKmsFolder,
} from '../../controllers/kms/kms.folder.controller.js';

const router = Router();

router.get('/', listKmsFolders);
router.post('/', createKmsFolder);
router.get('/:id', getKmsFolderById);
router.put('/:id', updateKmsFolder);
router.delete('/:id', deleteKmsFolder);

export default router;

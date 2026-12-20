import { Router } from 'express';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import {
  createNote,
  listNotes,
  getNoteById,
  updateNote,
  deleteNote,
} from '../../controllers/collaboration/note.controller.js';

const router = Router();

router.use(authenticateToken);

router.post('/', createNote);
router.get('/', listNotes);
router.get('/:id', getNoteById);
router.patch('/:id', updateNote);
router.delete('/:id', deleteNote);

export default router;

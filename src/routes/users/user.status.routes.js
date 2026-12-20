import { Router } from 'express';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { authorizeRoles } from '../../middlewares/shared/role.middleware.js';
import {
  startBreak,
  resumeWork,
  getUserTimeline,
  getUserSummaryById,
  getTeamStatus,
} from '../../controllers/users/user.status.controller.js';

const router = Router();

router.use(authenticateToken);

// Self status & timeline tracking
router.post('/break/start', startBreak);
router.post('/break/resume', resumeWork);
router.get('/timeline', getUserTimeline);

// Admin team & user-specific timeline/summary visibility (role-scoped)
router.get(
  '/team',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  getTeamStatus
);
router.get(
  '/users/:userId/summary',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  getUserSummaryById
);

export default router;

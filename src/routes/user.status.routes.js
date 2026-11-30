import { Router } from 'express';
import { authenticateToken } from '../middlewares/auth.middleware.js';
import { authorizeRoles } from '../middlewares/role.middleware.js';
import {
  startBreak,
  resumeWork,
  getCurrentStatus,
  getUserTimelineSummary,
  getUserTimeline,
  getUserTimelineById,
  getUserSummaryById,
  getTeamStatus,
} from '../controllers/user.status.controller.js';

const router = Router();

router.use(authenticateToken);

// Self status & timeline tracking
router.post('/break/start', startBreak);
router.post('/break/resume', resumeWork);
router.get('/current', getCurrentStatus);
router.get('/summary', getUserTimelineSummary);
router.get('/timeline', getUserTimeline);

// Admin team & user-specific timeline/summary visibility (role-scoped)
router.get(
  '/team',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  getTeamStatus
);
router.get(
  '/users/:userId/timeline',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  getUserTimelineById
);
router.get(
  '/users/:userId/summary',
  authorizeRoles('super_admin', 'ministry_admin', 'department_admin'),
  getUserSummaryById
);

export default router;

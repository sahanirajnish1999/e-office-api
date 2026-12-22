import { Router } from 'express';
import {
  getProfile,
  updateProfile,
  listUsers,
  getUserCounts,
  updateLastActiveTime,
  createDepartmentAdmin,
  createMinistryAdmin,
  superAdminUpdatePermissions,
  deptAdminUpdatePermissions,
  getUserDashboardSummary,
  getTargetUserOptions,
} from '../../controllers/users/user.controller.js';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { authorizeRoles } from '../../middlewares/shared/role.middleware.js';
import { checkPermission } from '../../middlewares/shared/permission.middleware.js';

const router = Router();

router.use(authenticateToken);

// Super admin creates ministry admins
router.post('/ministry-admins', authorizeRoles('super_admin'), createMinistryAdmin);

// Super admin and Ministry Admin create department admins
router.post('/department-admins', authorizeRoles('super_admin', 'ministry_admin'), createDepartmentAdmin);

// Super admin and Ministry Admin: update user's permissions
router.patch('/:userId/permissions', authorizeRoles('super_admin', 'ministry_admin'), superAdminUpdatePermissions);

// Department admin: update own department employee's permissions
router.post('/department/:userId/permissions', authorizeRoles('department_admin'), deptAdminUpdatePermissions);

// Profile and user queries
router.get('/profile', checkPermission('canViewProfile'), getProfile);
router.patch('/profile', updateProfile);
router.get('/dashboard', getUserDashboardSummary);
router.get('/target-user-options', getTargetUserOptions);
router.post('/last-active', updateLastActiveTime);
router.get('/counts', authorizeRoles('super_admin', 'ministry_admin'), getUserCounts);
router.get('/', authorizeRoles('super_admin', 'ministry_admin', 'department_admin'), listUsers);

export default router;

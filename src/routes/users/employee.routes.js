import { Router } from 'express';
import { createEmployee, listEmployees } from '../../controllers/users/employee.controller.js';
import { authenticateToken } from '../../middlewares/shared/auth.middleware.js';
import { authorizeRoles } from '../../middlewares/shared/role.middleware.js';

const router = Router();

router.use(authenticateToken);

// Super admin, Ministry Admin, and Department Admin can create and view employees
router.post('/', authorizeRoles('super_admin', 'ministry_admin', 'department_admin'), createEmployee);
router.get('/', authorizeRoles('super_admin', 'ministry_admin', 'department_admin'), listEmployees);

export default router;

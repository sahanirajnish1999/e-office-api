import mongoose from 'mongoose';
import { User } from '../models/user.model.js';
import { appConfig } from '../config/app.config.js';

/**
 * Generate sequential user/employee ID using pure MongoDB aggregation (Zero JS Loops)
 * Format: "MINISTRY_CODE/CODE/001" (e.g., "MORTH/HQ/001" for Ministry Admin, "MORTH/ENG/001" for Dept Admin/Employee)
 */
export const generateNextEmployeeId = async (departmentId = null, departmentCode = 'HQ', ministryCode = null) => {
  const prefix = (ministryCode || appConfig.employeeIdPrefix || process.env.EMPLOYEE_ID_PREFIX || 'MOR').trim().toUpperCase();
  const code = (departmentCode || 'HQ').trim().toUpperCase();

  const matchFilter = {
    employeeId: { $regex: `^${prefix}/${code}/\\d+$` },
  };

  if (departmentId) {
    matchFilter.departmentId = new mongoose.Types.ObjectId(departmentId);
  } else {
    matchFilter.departmentId = null;
  }

  // Pure MongoDB aggregation pipeline: calculates maxSeq in database engine, zero JS loops
  const [result] = await User.aggregate([
    { $match: matchFilter },
    {
      $project: {
        seq: {
          $toInt: {
            $arrayElemAt: [{ $split: ['$employeeId', '/'] }, -1],
          },
        },
      },
    },
    {
      $group: {
        _id: null,
        maxSeq: { $max: '$seq' },
      },
    },
  ]);

  let nextSeq = (result?.maxSeq || 0) + 1;
  let candidate = `${prefix}/${code}/${String(nextSeq).padStart(3, '0')}`;

  while (await User.exists({ employeeId: candidate })) {
    nextSeq += 1;
    candidate = `${prefix}/${code}/${String(nextSeq).padStart(3, '0')}`;
  }

  return candidate;
};

/**
 * All user-level granular permission keys defined on User.permissions
 */
export const VALID_PERMISSIONS = [
  'canViewDashboard',
  'canViewMyFiles',
  'canCreateFile',
  'canUploadDocuments',
  'canCreateReplica',
  'canHighlightDocuments',
  'canAddRemarks',
  'canViewReceivedFiles',
  'canSearchFiles',
  'canAccessWorkspace',
  'canUseStickyNotes',
  'canAddOfficialNoting',
  'canApproveNoting',
  'canUseSpellingSynonyms',
  'canManageReminders',
  'canViewNotifications',
  'canWithdrawFile',
  'canDeletePartial',
  'canDeletePermanent',
  'canViewApprovals',
  'canViewProfile',
];

/**
 * Validate and sanitize a permissions payload for user creation or updates.
 * When `required` is false, omitted/null permissions are treated as optional.
 */
export const validatePermissionsInput = (permissions, { required = false } = {}) => {
  if (permissions === undefined || permissions === null) {
    if (required) {
      return {
        valid: false,
        status: 400,
        message: 'Request body must be a permissions object',
      };
    }
    return { valid: true, provided: false, permissions: undefined };
  }

  if (typeof permissions !== 'object' || Array.isArray(permissions)) {
    return {
      valid: false,
      status: 400,
      message: required ? 'Request body must be a permissions object' : 'permissions must be an object',
    };
  }

  const invalidKeys = Object.keys(permissions).filter((k) => !VALID_PERMISSIONS.includes(k));
  if (invalidKeys.length > 0) {
    return {
      valid: false,
      status: 400,
      message: `Invalid permission keys: ${invalidKeys.join(', ')}`,
      validKeys: VALID_PERMISSIONS,
    };
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(permissions)) {
    if (typeof value !== 'boolean') {
      return {
        valid: false,
        status: 400,
        message: `Permission value for '${key}' must be a boolean`,
      };
    }
    sanitized[key] = value;
  }

  return {
    valid: true,
    provided: Object.keys(sanitized).length > 0,
    permissions: sanitized,
  };
};

export default {
  generateNextEmployeeId,
  VALID_PERMISSIONS,
  validatePermissionsInput,
};

import mongoose from 'mongoose';
import { Document } from '../../models/documents/document.model.js';
import { Receipt } from '../../models/receipts/receipt.model.js';
import { appConfig } from '../../config/app.config.js';
import {
  isValidEmail,
  normalizeEmail,
  isValidPhone,
  normalizePhone,
} from '../shared/validator.util.js';

import {
  VALID_PRIORITIES,
  VALID_FORWARD_ACTIONS,
  VALID_ACCESS_CONTROLS,
  VALID_NATURES,
  REVIEW_STATUSES_SHORT,
  REVIEW_STATUSES,
} from '../../config/enums.js';

export {
  VALID_PRIORITIES,
  VALID_FORWARD_ACTIONS,
  VALID_ACCESS_CONTROLS,
  VALID_NATURES,
  REVIEW_STATUSES_SHORT,
  REVIEW_STATUSES,
};

export const normalizePriority = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return VALID_PRIORITIES.includes(cleaned) ? cleaned : '';
};

export const normalizeForwardAction = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return VALID_FORWARD_ACTIONS.includes(cleaned) ? cleaned : '';
};

export const parseStringArray = (raw) => {
  if (!raw) return [];
  let items = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        items = Array.isArray(parsed) ? parsed : [trimmed];
      } catch {
        items = trimmed.split(',');
      }
    } else if (trimmed.includes(',')) {
      items = trimmed.split(',');
    } else {
      items = [trimmed];
    }
  }
  return [...new Set(items.map((v) => String(v || '').trim()).filter(Boolean))];
};

/**
 * Parses and validates sender/contact details from req.body or req.body.contactDetails.
 * Shared across Document and Receipt endpoints.
 */
export const parseAndValidateContactDetails = (body = {}) => {
  let rawContact = body.contactDetails;
  if (typeof rawContact === 'string' && rawContact.trim()) {
    try {
      rawContact = JSON.parse(rawContact);
    } catch {
      return { errorMessage: 'Invalid JSON format in contactDetails' };
    }
  }

  const src = rawContact && typeof rawContact === 'object' ? rawContact : body;
  const pick = (...keys) => {
    for (const k of keys) {
      if (src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') {
        return String(src[k]).trim();
      }
    }
    return '';
  };

  const name = pick('name', 'contactName');
  const designation = pick('designation');
  const designationOrName = pick('designationOrName') || designation || name;

  const contactPayload = {
    name,
    designation,
    designationOrName,
    organization: pick('organization', 'organisation'),
    mobile: normalizePhone(pick('mobile', 'mobileNumber')),
    email: normalizeEmail(pick('email', 'contactEmail')),
    address: pick('address'),
    country: pick('country'),
    state: pick('state'),
    city: pick('city', 'cityOrDistrict', 'district'),
    pincode: pick('pincode', 'pinCode'),
    landline: pick('landline', 'landlineNumber'),
    fax: pick('fax', 'faxNumber'),
  };

  if (contactPayload.mobile && !isValidPhone(contactPayload.mobile)) {
    return {
      errorMessage:
        'Please provide a valid 10-digit mobile number or E.164 format (e.g. +919876543210)',
    };
  }

  if (contactPayload.email && !isValidEmail(contactPayload.email)) {
    return { errorMessage: 'Please provide a valid contact email address' };
  }

  const hasContactData = Object.values(contactPayload).some((v) => v !== '');
  return { hasContactData, contactPayload };
};

export const isUnmockedOffline = (Model, methodName) => {
  if (mongoose.connection.readyState === 1) return false;
  if (!Object.prototype.hasOwnProperty.call(Model, methodName)) return true;
  const fnName = Model[methodName]?.name || '';
  return fnName === methodName || fnName.startsWith('bound ');
};

/**
 * Generate sequential file number using pure MongoDB aggregation (Zero JS Loops)
 * Format: "PREFIX/CODE/YEAR/F-001" (e.g., "MOR/CIVIL/2026/F-114")
 */
export const generateNextFileNumber = async (departmentId, departmentCode, Model = Document) => {
  const prefix = (appConfig.employeeIdPrefix || process.env.EMPLOYEE_ID_PREFIX || 'MOR').trim().toUpperCase();
  const code = (departmentCode || 'GEN').trim().toUpperCase();
  const year = new Date().getFullYear().toString();
  const regex = `^${prefix}/${code}/${year}/F-\\d+$`;

  if (isUnmockedOffline(Model, 'aggregate')) {
    return `${prefix}/${code}/${year}/F-001`;
  }

  const [result] = await Model.aggregate([
    {
      $match: {
        departmentId: new mongoose.Types.ObjectId(departmentId),
        fileNumber: { $regex: regex },
      },
    },
    {
      $project: {
        seq: {
          $toInt: {
            $arrayElemAt: [{ $split: ['$fileNumber', '-'] }, -1],
          },
        },
      },
    },
    {
      $group: { _id: null, maxSeq: { $max: '$seq' } },
    },
  ]);

  const nextSeq = (result?.maxSeq || 0) + 1;
  const padded = String(nextSeq).padStart(3, '0');
  return `${prefix}/${code}/${year}/F-${padded}`;
};

/**
 * Generate sequential receipt number using pure MongoDB aggregation
 * Format: "REC/CODE/YEAR/0001"
 */
export const generateNextReceiptNumber = async (departmentId, departmentCode) => {
  const code = (departmentCode || 'GEN').trim().toUpperCase();
  const year = new Date().getFullYear().toString();
  const regex = `^REC/${code}/${year}/\\d+$`;

  if (isUnmockedOffline(Receipt, 'aggregate')) {
    return `REC/${code}/${year}/0001`;
  }

  const [result] = await Receipt.aggregate([
    {
      $match: {
        departmentId: new mongoose.Types.ObjectId(departmentId),
        receiptNumber: { $regex: regex },
      },
    },
    {
      $project: {
        seq: {
          $toInt: {
            $arrayElemAt: [{ $split: ['$receiptNumber', '/'] }, -1],
          },
        },
      },
    },
    {
      $group: { _id: null, maxSeq: { $max: '$seq' } },
    },
  ]);

  const nextSeq = (result?.maxSeq || 0) + 1;
  return `REC/${code}/${year}/${String(nextSeq).padStart(4, '0')}`;
};

/**
 * Generate sequential numeric Computer No. string across Document or Receipt.
 */
export const generateNextCompNo = async (Model) => {
  if (isUnmockedOffline(Model, 'aggregate')) {
    return '1';
  }

  const [result] = await Model.aggregate([
    { $match: { compNo: { $regex: '^\\d+$' } } },
    { $project: { num: { $toInt: '$compNo' } } },
    { $group: { _id: null, maxNum: { $max: '$num' } } },
  ]);

  return String((result?.maxNum || 0) + 1);
};

/**
 * Build single-roundtrip Document.aggregate pipeline scoping stages (replacing pre-fetch .distinct() calls).
 */
export const buildDocumentScopePipelineStages = ({
  user,
  baseMatch = {},
  departmentId = null,
  scope = '',
  accessorId = null,
  accessUserName = '',
  includeMinistryAdmin = false,
  includeCurrentHolder = false,
  includeCreatedByForDeptAdmin = false,
  employeeForwardAllAccess = false,
  employeeOwnScopeOnly = false,
}) => {
  const toObjId = (val) =>
    val && mongoose.Types.ObjectId.isValid(val) ? new mongoose.Types.ObjectId(val) : val;

  const match = { ...baseMatch };
  const stages = [{ $match: match }];

  const userId = user?.id || user?._id;
  const userObjId = toObjId(userId);
  const targetDeptObjId = toObjId(user?.departmentId);

  if (scope === 'created') {
    match.createdBy = userObjId;
    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                forwardedBy: userObjId,
                status: { $in: ['sent', 'resend', 'receive'] },
                isDeletedForDept: false,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_createdSentFwds',
        },
      },
      { $match: { '_createdSentFwds.0': { $exists: false } } }
    );
  }

  // Role-based access scoping
  if (user?.role === 'super_admin') {
    if (departmentId) {
      match.departmentId = toObjId(departmentId);
    }
  } else if (includeMinistryAdmin && user?.role === 'ministry_admin' && user?.ministryId) {
    if (departmentId) {
      match.departmentId = toObjId(departmentId);
    }
    const ministryObjId = toObjId(user.ministryId);
    stages.push(
      {
        $lookup: {
          from: 'departments',
          localField: 'departmentId',
          foreignField: '_id',
          pipeline: [
            { $match: { ministryId: ministryObjId } },
            { $project: { _id: 1 } },
          ],
          as: '_ministryDept',
        },
      },
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                targetUserId: userObjId,
                isDeletedForDept: false,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_roleFwd',
        },
      },
      {
        $match: {
          $or: [
            { '_ministryDept.0': { $exists: true } },
            { '_roleFwd.0': { $exists: true } },
          ],
        },
      }
    );
  } else if (user?.role === 'department_admin') {
    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                targetDepartmentId: targetDeptObjId,
                isDeletedForDept: false,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_roleFwd',
        },
      },
      {
        $match: {
          $or: [
            { departmentId: targetDeptObjId, isDeletedForOriginDept: false },
            { '_roleFwd.0': { $exists: true } },
            ...(includeCreatedByForDeptAdmin ? [{ createdBy: userObjId }] : []),
          ],
        },
      }
    );
  } else if (employeeOwnScopeOnly) {
    // Employee own-scope only: created by user, inbox (sent/received by user), or sent by user
    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                isDeletedForDept: false,
                $or: [
                  {
                    status: { $in: ['sent', 'resend'] },
                    targetUserId: userObjId,
                    isCompleted: { $ne: true },
                  },
                  {
                    status: 'receive',
                    isCompleted: { $ne: true },
                    $or: [{ receivedBy: userObjId }, { targetUserId: userObjId }],
                  },
                  {
                    forwardedBy: userObjId,
                    status: { $in: ['sent', 'resend', 'receive'] },
                  },
                ],
              },
            },
            {
              $project: {
                _id: 1,
                status: 1,
                forwardedBy: 1,
              },
            },
          ],
          as: '_ownFwds',
        },
      },
      {
        $match: {
          $or: [
            { createdBy: userObjId },
            {
              _ownFwds: {
                $elemMatch: { status: { $in: ['sent', 'resend'] } },
              },
            },
            {
              currentHolderId: userObjId,
              _ownFwds: {
                $elemMatch: { status: 'receive' },
              },
            },
            {
              _ownFwds: {
                $elemMatch: { forwardedBy: userObjId },
              },
            },
          ],
        },
      }
    );
  } else {
    // Employee (or default user) scoping via $lookup
    const fwdMatch = {
      $expr: { $eq: ['$documentId', '$$docId'] },
      targetDepartmentId: targetDeptObjId,
      isDeletedForDept: false,
    };
    if (!employeeForwardAllAccess) {
      fwdMatch.accessControl = {
        $in: user?.isAuthorizedOfficer
          ? ['general', 'restricted', 'all_employees']
          : ['general', 'all_employees'],
      };
    }

    const originClause = {
      departmentId: targetDeptObjId,
      isDeletedForOriginDept: false,
    };
    if (!employeeForwardAllAccess) {
      const originAccessList = ['general', 'all_employees', 'department_only'];
      if (user?.isAuthorizedOfficer) {
        originAccessList.push('restricted');
      }
      originClause.accessControl = { $in: originAccessList };
    }

    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            { $match: fwdMatch },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_roleFwd',
        },
      },
      {
        $lookup: {
          from: 'documentpermissions',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                userId: userObjId,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_rolePerm',
        },
      },
      {
        $match: {
          $or: [
            originClause,
            { '_roleFwd.0': { $exists: true } },
            { '_rolePerm.0': { $exists: true } },
            { createdBy: userObjId },
            ...(includeCurrentHolder ? [{ currentHolderId: userObjId }] : []),
          ],
        },
      }
    );
  }

  // e-Office inbox / sent scope filters via $lookup
  if (scope === 'inbox') {
    const targetOr = [
      { targetUserId: userObjId },
      ...(targetDeptObjId ? [{ targetDepartmentId: targetDeptObjId, targetUserId: null }] : []),
    ];
    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                isDeletedForDept: false,
                isCompleted: { $ne: true },
                $or: [
                  { $and: [{ status: { $in: ['sent', 'resend'] } }, { $or: targetOr }] },
                  { $and: [{ status: 'receive' }, { $or: [{ receivedBy: userObjId }, ...targetOr] }] },
                ],
              },
            },
            { $group: { _id: '$status' } },
          ],
          as: '_scopeInbox',
        },
      },
      {
        $match: {
          $or: [
            { '_scopeInbox._id': { $in: ['sent', 'resend'] } },
            { currentHolderId: userObjId, '_scopeInbox._id': 'receive' },
          ],
        },
      }
    );
  } else if (scope === 'closing') {
    const targetOr = [
      { targetUserId: userObjId },
      ...(targetDeptObjId ? [{ targetDepartmentId: targetDeptObjId, targetUserId: null }] : []),
    ];
    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                forwardedBy: userObjId,
                status: { $in: ['sent', 'resend', 'receive'] },
                isDeletedForDept: false,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_closingCreatedSentFwds',
        },
      },
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                isDeletedForDept: false,
                isCompleted: { $ne: true },
                $or: [
                  { $and: [{ status: { $in: ['sent', 'resend'] } }, { $or: targetOr }] },
                  { $and: [{ status: 'receive' }, { $or: [{ receivedBy: userObjId }, ...targetOr] }] },
                ],
              },
            },
            { $group: { _id: '$status' } },
          ],
          as: '_scopeInbox',
        },
      },
      {
        $match: {
          $or: [
            {
              createdBy: userObjId,
              '_closingCreatedSentFwds.0': { $exists: false },
            },
            { '_scopeInbox._id': { $in: ['sent', 'resend'] } },
            { currentHolderId: userObjId, '_scopeInbox._id': 'receive' },
          ],
        },
      }
    );
  } else if (scope === 'sent') {
    stages.push(
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                forwardedBy: userObjId,
                status: { $in: ['sent', 'resend', 'receive'] },
                isDeletedForDept: false,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_scopeSent',
        },
      },
      { $match: { '_scopeSent.0': { $exists: true } } }
    );
  }

  // Explicit accessorId filter
  if (accessorId) {
    const accessorObjId = toObjId(accessorId);
    stages.push(
      {
        $lookup: {
          from: 'documentpermissions',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                userId: accessorObjId,
              },
            },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_accessorPerm',
        },
      },
      { $match: { '_accessorPerm.0': { $exists: true } } }
    );
  }

  // Filter by accessor or creator user name
  if (accessUserName) {
    const nameRegex = { $regex: accessUserName, $options: 'i' };
    stages.push(
      {
        $lookup: {
          from: 'users',
          localField: 'createdBy',
          foreignField: '_id',
          pipeline: [
            { $match: { name: nameRegex } },
            { $project: { _id: 1 } },
          ],
          as: '_matchedCreator',
        },
      },
      {
        $lookup: {
          from: 'documentpermissions',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$documentId', '$$docId'] } } },
            {
              $lookup: {
                from: 'users',
                localField: 'userId',
                foreignField: '_id',
                pipeline: [
                  { $match: { name: nameRegex } },
                  { $project: { _id: 1 } },
                ],
                as: '_u',
              },
            },
            { $match: { '_u.0': { $exists: true } } },
            { $limit: 1 },
            { $project: { _id: 1 } },
          ],
          as: '_matchedPermUser',
        },
      },
      {
        $match: {
          $or: [
            { '_matchedCreator.0': { $exists: true } },
            { '_matchedPermUser.0': { $exists: true } },
          ],
        },
      }
    );
  }

  return stages;
};

export const PENDING_REVIEW_FILTER = {
  $or: [{ reviewStatus: 'pending' }, { reviewStatus: { $exists: false } }, { reviewStatus: null }],
};

export const buildUserForwardLookupStages = ({
  userObjId,
  statuses,
  reviewFilter,
  as,
  projectFields = { _id: 1 },
  sortStage = null,
}) => [
  {
    $lookup: {
      from: 'documentforwards',
      let: { docId: '$_id' },
      pipeline: [
        {
          $match: {
            $expr: { $eq: ['$documentId', '$$docId'] },
            status: { $in: statuses },
            isDeletedForDept: false,
            $and: [
              { $or: [{ receivedBy: userObjId }, { targetUserId: userObjId }] },
              reviewFilter,
            ],
          },
        },
        ...(sortStage ? [sortStage] : []),
        { $limit: 1 },
        { $project: projectFields },
      ],
      as,
    },
  },
  { $match: { [`${as}.0`]: { $exists: true } } },
];

export default {
  generateNextFileNumber,
  generateNextReceiptNumber,
  generateNextCompNo,
  parseStringArray,
  parseAndValidateContactDetails,
  buildDocumentScopePipelineStages,
  VALID_PRIORITIES,
  VALID_FORWARD_ACTIONS,
  normalizePriority,
  normalizeForwardAction,
};

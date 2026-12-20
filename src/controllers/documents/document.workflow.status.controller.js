import mongoose from 'mongoose';
import { Document } from '../../models/documents/document.model.js';
import { DocumentForward } from '../../models/documents/document.forward.model.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';

export const VALID_WORKFLOW_STATUSES = ['draft', 'sent', 'resend', 'receive', 'recalled'];

const USER_PROJECT = { _id: 1, name: 1, employeeId: 1, designation: 1, email: 1 };
const DEPT_PROJECT = { _id: 1, name: 1, code: 1, ministryId: 1 };
const DOC_PROJECT = {
  _id: 1,
  title: 1,
  fileNumber: 1,
  status: 1,
  departmentId: 1,
  accessControl: 1,
  createdBy: 1,
  currentHolderId: 1,
  isDeletedForOriginDept: 1,
};

const toObjectId = (val) =>
  val && isValidObjectId(val.toString()) ? new mongoose.Types.ObjectId(val.toString()) : null;

const normalizeForwardStatus = (raw) => {
  const s = String(raw || '').trim().toLowerCase();
  return s === 'received' ? 'receive' : s;
};

const lookupSingle = (from, localField, as, project) => [
  {
    $lookup: {
      from,
      localField,
      foreignField: '_id',
      as,
      pipeline: [{ $project: project }],
    },
  },
  { $unwind: { path: `$${as}`, preserveNullAndEmptyArrays: true } },
];

const COMPUTED_STATUS_FIELDS = {
  statusUpdateTime: {
    $ifNull: [
      '$receivedTime',
      {
        $ifNull: [
          '$recalledAt',
          {
            $ifNull: [
              '$lastResentAt',
              { $ifNull: ['$sentAt', { $ifNull: ['$forwardedAt', '$createdAt'] }] },
            ],
          },
        ],
      },
    ],
  },
  effectiveRemarks: {
    $switch: {
      branches: [
        {
          case: { $eq: ['$status', 'receive'] },
          then: {
            $cond: [
              { $ne: [{ $ifNull: ['$receiveRemarks', ''] }, ''] },
              '$receiveRemarks',
              { $ifNull: ['$remarks', ''] },
            ],
          },
        },
        {
          case: { $eq: ['$status', 'recalled'] },
          then: {
            $cond: [
              { $ne: [{ $ifNull: ['$recallReason', ''] }, ''] },
              '$recallReason',
              { $ifNull: ['$remarks', ''] },
            ],
          },
        },
        {
          case: { $eq: ['$status', 'resend'] },
          then: {
            $cond: [
              { $ne: [{ $ifNull: ['$resendRemarks', ''] }, ''] },
              '$resendRemarks',
              { $ifNull: ['$remarks', ''] },
            ],
          },
        },
      ],
      default: { $ifNull: ['$remarks', ''] },
    },
  },
};

const buildForwardEntityLookupStages = () => [
  ...lookupSingle('departments', 'fromDepartmentId', 'fromDepartmentId', DEPT_PROJECT),
  ...lookupSingle('departments', 'targetDepartmentId', 'targetDepartmentId', DEPT_PROJECT),
  ...lookupSingle('users', 'forwardedBy', 'forwardedBy', USER_PROJECT),
  ...lookupSingle('users', 'targetUserId', 'targetUserId', USER_PROJECT),
  ...lookupSingle('users', 'receivedBy', 'receivedBy', USER_PROJECT),
  ...lookupSingle('users', 'recalledBy', 'recalledBy', USER_PROJECT),
];

const formatForwardWorkflowItem = (fwd, isCurrentOverride = undefined) => {
  const status = fwd.status || 'sent';
  const employee = fwd.receivedBy || fwd.recalledBy || fwd.forwardedBy || fwd.targetUserId || null;
  const dept = fwd.targetDepartmentId || fwd.fromDepartmentId || null;
  const statusUpdateTime =
    fwd.statusUpdateTime ||
    fwd.receivedTime ||
    fwd.recalledAt ||
    fwd.lastResentAt ||
    fwd.sentAt ||
    fwd.forwardedAt ||
    fwd.updatedAt ||
    fwd.createdAt ||
    null;

  const remarks =
    fwd.effectiveRemarks !== undefined
      ? fwd.effectiveRemarks
      : status === 'receive'
        ? fwd.receiveRemarks || fwd.remarks || ''
        : status === 'recalled'
          ? fwd.recallReason || fwd.remarks || ''
          : status === 'resend'
            ? fwd.resendRemarks || fwd.remarks || ''
            : fwd.remarks || '';

  return {
    _id: fwd._id,
    documentId: fwd.documentId || fwd._doc || null,
    employeeId: employee,
    departmentId: dept,
    fromDepartmentId: fwd.fromDepartmentId || null,
    targetDepartmentId: fwd.targetDepartmentId || null,
    forwardedBy: fwd.forwardedBy || null,
    targetUserId: fwd.targetUserId || null,
    receivedBy: fwd.receivedBy || null,
    recalledBy: fwd.recalledBy || null,
    status,
    action: fwd.action || '',
    priority: fwd.priority || 'routine',
    remarks,
    statusUpdateTime,
    isCurrent: isCurrentOverride !== undefined ? isCurrentOverride : Boolean(fwd.isCurrent),
    isPhysicalFileReceived: Boolean(fwd.isPhysicalFileReceived),
    physicalFileReceivedTime: fwd.physicalFileReceivedTime || null,
    forwardedAt: fwd.forwardedAt || null,
    sentAt: fwd.sentAt || null,
    lastResentAt: fwd.lastResentAt || null,
    receivedTime: fwd.receivedTime || null,
    recalledAt: fwd.recalledAt || null,
  };
};

const getIdStr = (val) => (val && typeof val === 'object' && val._id ? val._id : val)?.toString() || null;

/**
 * Evaluate document view access synchronously using fields gathered in a single Document aggregation.
 */
const hasDocumentAccessFromAgg = (user, docAgg) => {
  if (!user || !docAgg) return false;
  if (user.role === 'super_admin') return true;

  const userIdStr = (user.id || user._id)?.toString();
  const userDeptStr = user.departmentId ? user.departmentId.toString() : null;
  const forwards = Array.isArray(docAgg._accessForwards) ? docAgg._accessForwards : docAgg.forwards || [];

  if (
    userIdStr &&
    (getIdStr(docAgg.createdBy) === userIdStr || getIdStr(docAgg.currentHolderId) === userIdStr)
  ) {
    return true;
  }

  if (user.role === 'ministry_admin') {
    const userMinistryStr = user.ministryId ? user.ministryId.toString() : null;
    if (userMinistryStr && getIdStr(docAgg._originDept?.ministryId) === userMinistryStr) {
      return true;
    }
    if (
      userIdStr &&
      forwards.some(
        (f) =>
          (getIdStr(f.targetUserId) === userIdStr ||
            getIdStr(f.forwardedBy) === userIdStr ||
            getIdStr(f.receivedBy) === userIdStr) &&
          ['sent', 'resend', 'receive'].includes(f.status) &&
          !f.isDeletedForDept
      )
    ) {
      return true;
    }
    if (
      userMinistryStr &&
      forwards.some(
        (f) =>
          f.status === 'receive' &&
          !f.isDeletedForDept &&
          getIdStr(f.targetDepartmentId?.ministryId) === userMinistryStr
      )
    ) {
      return true;
    }
  }

  if (userDeptStr && getIdStr(docAgg.departmentId) === userDeptStr && !docAgg.isDeletedForOriginDept) {
    if (user.role === 'department_admin') return true;
    const docAccess = docAgg.accessControl || docAgg.targetAudience;
    if (['general', 'all_employees', 'department_only'].includes(docAccess)) return true;
    if (docAccess === 'restricted' && user.isAuthorizedOfficer) return true;
  }

  if (
    userIdStr &&
    forwards.some(
      (f) =>
        (getIdStr(f.targetUserId) === userIdStr ||
          getIdStr(f.receivedBy) === userIdStr ||
          getIdStr(f.forwardedBy) === userIdStr) &&
        ['sent', 'resend', 'receive'].includes(f.status) &&
        !f.isDeletedForDept
    )
  ) {
    return true;
  }

  if (userDeptStr) {
    const deptForward = forwards.find(
      (f) => getIdStr(f.targetDepartmentId) === userDeptStr && f.status === 'receive' && !f.isDeletedForDept
    );
    if (deptForward) {
      if (user.role === 'department_admin') return true;
      const fwdAccess = deptForward.accessControl;
      if (['general', 'all_employees'].includes(fwdAccess)) return true;
      if (fwdAccess === 'restricted' && user.isAuthorizedOfficer) return true;
    }
  }

  if (userIdStr && Array.isArray(docAgg._userPerms) && docAgg._userPerms.length > 0) {
    return true;
  }

  return false;
};

/**
 * Build single-roundtrip Document aggregation pipeline to verify existence, access, and optionally load populated timeline.
 */
const buildDocumentAccessAndTimelinePipeline = (documentId, user, includeTimeline = false) => {
  const docObjId = toObjectId(documentId);
  const userObjId = toObjectId(user?.id || user?._id);
  const pipeline = [
    { $match: { _id: docObjId } },
    { $project: DOC_PROJECT },
  ];

  if (user?.role === 'ministry_admin') {
    pipeline.push(...lookupSingle('departments', 'departmentId', '_originDept', { ministryId: 1 }));
  }

  if (user?.role === 'employee' && userObjId) {
    pipeline.push({
      $lookup: {
        from: 'documentpermissions',
        let: { docId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$documentId', '$$docId'] }, { $eq: ['$userId', userObjId] }],
              },
            },
          },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
        as: '_userPerms',
      },
    });
  }

  const forwardSubPipeline = includeTimeline
    ? [
        { $addFields: COMPUTED_STATUS_FIELDS },
        { $sort: { statusUpdateTime: -1, createdAt: -1 } },
        ...buildForwardEntityLookupStages(),
      ]
    : [
        {
          $match: {
            status: user?.role === 'ministry_admin' ? { $in: ['sent', 'resend', 'receive'] } : 'receive',
          },
        },
        ...(user?.role === 'ministry_admin'
          ? lookupSingle('departments', 'targetDepartmentId', 'targetDepartmentId', { _id: 1, ministryId: 1 })
          : []),
        { $project: { targetUserId: 1, targetDepartmentId: 1, status: 1, accessControl: 1, isDeletedForDept: 1 } },
      ];

  pipeline.push({
    $lookup: {
      from: 'documentforwards',
      let: { docId: '$_id' },
      pipeline: [
        {
          $match: {
            $expr: { $eq: ['$documentId', '$$docId'] },
            isDeletedForDept: false,
          },
        },
        ...forwardSubPipeline,
      ],
      as: includeTimeline ? 'forwards' : '_accessForwards',
    },
  });

  return pipeline;
};

/**
 * 1. List Document Workflow Statuses (backed by DocumentForward via single aggregation pipeline)
 * Route: GET /api/document-statuses
 */
export const listDocumentWorkflowStatuses = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query);
    const {
      documentId,
      employeeId,
      status,
      isCurrent,
      isPhysicalFileReceived,
      isphysicalfilereceived,
      dateFrom,
      dateTo,
    } = req.query;

    if (documentId && !isValidObjectId(documentId)) {
      return res.status(400).json({ success: false, message: 'Invalid document ID format' });
    }

    const baseMatch = { isDeletedForDept: false };
    if (documentId) {
      baseMatch.documentId = toObjectId(documentId);
    }

    const pipeline = [
      { $match: baseMatch },
      ...lookupSingle('documents', 'documentId', '_doc', DOC_PROJECT),
    ];

    // Enforce user role scoping inside pipeline when listing across documents
    if (!documentId) {
      if (req.user.role === 'ministry_admin' && req.user.ministryId) {
        const userObjId = toObjectId(req.user.id || req.user._id);
        pipeline.push(...lookupSingle('departments', '_doc.departmentId', '_originDept', { ministryId: 1 }));
        pipeline.push({
          $match: {
            $or: [
              { '_originDept.ministryId': toObjectId(req.user.ministryId) },
              { targetUserId: userObjId },
              { forwardedBy: userObjId },
            ],
          },
        });
      } else if (req.user.role === 'department_admin' && req.user.departmentId) {
        const deptObjId = toObjectId(req.user.departmentId);
        pipeline.push({
          $match: {
            $or: [
              { targetDepartmentId: deptObjId },
              { fromDepartmentId: deptObjId },
              { '_doc.departmentId': deptObjId, '_doc.isDeletedForOriginDept': { $ne: true } },
            ],
          },
        });
      } else if (req.user.role === 'employee') {
        const userObjId = toObjectId(req.user.id || req.user._id);
        const deptObjId = toObjectId(req.user.departmentId);
        const allowedOriginAccess = req.user.isAuthorizedOfficer
          ? ['general', 'all_employees', 'department_only', 'restricted']
          : ['general', 'all_employees', 'department_only'];
        const allowedFwdAccess = req.user.isAuthorizedOfficer
          ? ['general', 'all_employees', 'restricted']
          : ['general', 'all_employees'];

        pipeline.push({
          $lookup: {
            from: 'documentpermissions',
            let: { docId: '$documentId' },
            pipeline: [
              {
                $match: {
                  $expr: {
                    $and: [{ $eq: ['$documentId', '$$docId'] }, { $eq: ['$userId', userObjId] }],
                  },
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: '_userPerm',
          },
        });

        pipeline.push({
          $match: {
            $or: [
              { forwardedBy: userObjId },
              { targetUserId: userObjId },
              { receivedBy: userObjId },
              { recalledBy: userObjId },
              { '_userPerm.0': { $exists: true } },
              ...(deptObjId
                ? [
                    {
                      '_doc.departmentId': deptObjId,
                      '_doc.isDeletedForOriginDept': { $ne: true },
                      '_doc.accessControl': { $in: allowedOriginAccess },
                    },
                    {
                      targetDepartmentId: deptObjId,
                      status: 'receive',
                      accessControl: { $in: allowedFwdAccess },
                    },
                  ]
                : []),
            ],
          },
        });
      }
    }

    // Derive statusUpdateTime, effectiveRemarks & compute isCurrent per documentId before optional filters
    pipeline.push(
      { $addFields: COMPUTED_STATUS_FIELDS },
      { $sort: { statusUpdateTime: -1, createdAt: -1 } },
      { $group: { _id: '$documentId', docs: { $push: '$$ROOT' } } },
      { $unwind: { path: '$docs', includeArrayIndex: '_docRank' } },
      { $replaceRoot: { newRoot: { $mergeObjects: ['$docs', { isCurrent: { $eq: ['$_docRank', 0] } }] } } }
    );

    // Optional post-filters
    const postMatch = {};
    if (employeeId && isValidObjectId(employeeId)) {
      const empObjId = toObjectId(employeeId);
      postMatch.$or = [
        { forwardedBy: empObjId },
        { targetUserId: empObjId },
        { receivedBy: empObjId },
        { recalledBy: empObjId },
      ];
    }

    if (status) {
      const normStatus = normalizeForwardStatus(status);
      postMatch.status = normStatus;
    }

    const rawPhysicalFilter =
      isPhysicalFileReceived !== undefined ? isPhysicalFileReceived : isphysicalfilereceived;
    if (rawPhysicalFilter !== undefined) {
      postMatch.isPhysicalFileReceived = rawPhysicalFilter === 'true' || rawPhysicalFilter === true;
    }

    if (isCurrent !== undefined) {
      postMatch.isCurrent = isCurrent === 'true' || isCurrent === true;
    }

    if (dateFrom || dateTo) {
      postMatch.statusUpdateTime = {};
      if (dateFrom) {
        const from = new Date(dateFrom);
        if (!Number.isNaN(from.getTime())) postMatch.statusUpdateTime.$gte = from;
      }
      if (dateTo) {
        const to = new Date(dateTo);
        if (!Number.isNaN(to.getTime())) {
          to.setHours(23, 59, 59, 999);
          postMatch.statusUpdateTime.$lte = to;
        }
      }
      if (Object.keys(postMatch.statusUpdateTime).length === 0) {
        delete postMatch.statusUpdateTime;
      }
    }

    if (Object.keys(postMatch).length > 0) {
      pipeline.push({ $match: postMatch });
    }

    // Single $facet computes total count & populates only the paginated slice
    pipeline.push({
      $facet: {
        totalCount: [{ $count: 'total' }],
        paginatedData: [
          { $sort: { statusUpdateTime: -1, createdAt: -1 } },
          { $skip: skip },
          { $limit: pageSize },
          ...buildForwardEntityLookupStages(),
          { $addFields: { documentId: '$_doc' } },
          { $project: { _doc: 0, _originDept: 0, _userPerm: 0, __v: 0 } },
        ],
      },
    });

    // Run document access verification in parallel when filtered by a specific documentId
    const [docAggList, forwardAggList] = await Promise.all([
      documentId
        ? Document.aggregate(buildDocumentAccessAndTimelinePipeline(documentId, req.user, false))
        : Promise.resolve(null),
      DocumentForward.aggregate(pipeline),
    ]);

    if (documentId) {
      const docAgg = docAggList?.[0];
      if (!docAgg) {
        return res.status(404).json({ success: false, message: 'Document not found' });
      }
      if (!hasDocumentAccessFromAgg(req.user, docAgg)) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: You do not have permission to view status for this document',
        });
      }
    }

    const aggResult = forwardAggList?.[0] || {};
    const total = aggResult.totalCount?.[0]?.total || 0;
    const rawItems = aggResult.paginatedData || [];
    const statuses = rawItems.map((item) => formatForwardWorkflowItem(item));

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: statuses,
      })
    );
  } catch (error) {
    next(error);
  }
};

/**
 * 2. Get Status Timeline for a Document (single-roundtrip Document + DocumentForward aggregation)
 * Route: GET /api/document-statuses/document/:documentId
 */
export const getDocumentStatusHistory = async (req, res, next) => {
  try {
    const { documentId } = req.params;

    if (!isValidObjectId(documentId)) {
      return res.status(400).json({ success: false, message: 'Invalid document ID format' });
    }

    const [docAgg] = await Document.aggregate(
      buildDocumentAccessAndTimelinePipeline(documentId, req.user, true)
    );

    if (!docAgg) {
      return res.status(404).json({ success: false, message: 'Document not found' });
    }

    if (!hasDocumentAccessFromAgg(req.user, docAgg)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: You do not have permission to view this document history',
      });
    }

    const docSummary = {
      _id: docAgg._id,
      title: docAgg.title,
      fileNumber: docAgg.fileNumber,
      status: docAgg.status || 'active',
      departmentId: docAgg.departmentId,
      currentHolderId: docAgg.currentHolderId || null,
    };

    const history = (docAgg.forwards || []).map((fwd, index) =>
      formatForwardWorkflowItem({ ...fwd, documentId: docSummary }, index === 0)
    );

    res.status(200).json({
      success: true,
      data: {
        document: {
          _id: docAgg._id,
          title: docAgg.title,
          fileNumber: docAgg.fileNumber,
          status: docAgg.status || 'active',
          currentStatus: history[0]?.status || 'draft',
          currentHolderId: docAgg.currentHolderId || null,
        },
        totalHistory: history.length,
        history,
      },
    });
  } catch (error) {
    next(error);
  }
};

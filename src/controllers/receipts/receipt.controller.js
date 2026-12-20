import { validateReceiptBulkRequest, runReceiptBulk, summarizeReceiptBulk } from '../../utils/receipts/receipt.bulk.util.js';
import mongoose from 'mongoose';
import { escapeRegex } from '../../utils/kms/kms.document.util.js';
import { Receipt } from '../../models/receipts/receipt.model.js';
import { ReceiptLog } from '../../models/receipts/receipt.log.model.js';
import { recordReceiptLog } from '../../utils/receipts/receipt.logger.js';
import { receiptLogScope, buildReceiptLogFilters } from '../../utils/receipts/receipt.log.query.js';
import { canReadReceiptLogs } from '../../utils/receipts/receipt.log.access.js';
import { validateReceiptReopening } from '../../utils/receipts/receipt.reopen.util.js';
import { ReceiptFile } from '../../models/receipts/receipt.file.model.js';
import { ReceiptMovement } from '../../models/receipts/receipt.movement.model.js';
import { ReceiptInboxItem } from '../../models/receipts/receipt.inbox.item.model.js';
import { Document } from '../../models/documents/document.model.js';
import { DocumentContact } from '../../models/documents/document.contact.model.js';
import { DocumentPermission } from '../../models/documents/document.permission.model.js';
import { Department } from '../../models/organization/department.model.js';
import { User } from '../../models/users/user.model.js';
import { Notification } from '../../models/notifications/notification.model.js';
import { sendReceiptForwardNotification } from '../../utils/shared/mail.util.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { moveToDocumentFolder } from '../../utils/shared/file.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import {
  generateNextReceiptNumber,
  generateNextFileNumber,
  generateNextCompNo,
  isUnmockedOffline,
  parseStringArray,
  parseAndValidateContactDetails,
  normalizePriority,
  VALID_PRIORITIES,
} from '../../utils/documents/document.util.js';

const toNotificationPriority = (p) =>
  ['routine', 'urgent', 'immediate'].includes(p) ? p : 'urgent';

const resolveCcUsers = async (rawCc, excludeUserIds = []) => {
  const excludedSet = new Set(
    (Array.isArray(excludeUserIds) ? excludeUserIds : [excludeUserIds])
      .filter(Boolean)
      .map((id) => id.toString())
  );
  const ccList = parseStringArray(rawCc).filter((uid) => !excludedSet.has(uid.toString()));
  if (ccList.length === 0) {
    return { users: [], userIds: [] };
  }

  const invalidId = ccList.find((uid) => !isValidObjectId(uid));
  if (invalidId) {
    return { errorStatus: 400, errorMessage: `Invalid CC user id: ${invalidId}` };
  }

  if (isUnmockedOffline(User, 'find')) {
    return {
      users: ccList.map((uid) => ({ _id: uid })),
      userIds: ccList,
    };
  }

  const foundUsers = await User.find({ _id: { $in: ccList } });
  if (foundUsers.length !== ccList.length) {
    const foundSet = new Set(foundUsers.map((u) => u._id.toString()));
    const missing = ccList.find((uid) => !foundSet.has(uid.toString()));
    return { errorStatus: 404, errorMessage: `CC target user not found: ${missing}` };
  }

  return {
    users: foundUsers,
    userIds: foundUsers.map((u) => u._id),
  };
};

/**
 * POST /api/receipts
 * Diarize / create a new Receipt (supports Generate & Generate & Send).
 */
export const createReceipt = async (req, res, next) => {
  try {
    const {
      receiptNumber,
      compNo,
      nature,
      diaryDate,
      receivedDate,
      letterDate,
      number,
      letterRefNo,
      modeNumber,
      formsOfCommunication,
      forms_of_communication,
      language,
      deliveryMode,
      delivery_mode,
      senderType,
      sender_type,
      vip,
      mainCategory,
      main_category,
      subCategory,
      sub_category,
      subject,
      remarks,
      pageNumber,
      departmentId,
      action,
      targetUserId,
      forwardRemarks,
    } = req.body || {};

    const cleanSubject = String(subject || '').trim();
    if (!cleanSubject) {
      return res.status(400).json({
        success: false,
        message: 'Receipt subject is required',
      });
    }

    const chosenNature = String(nature || 'electronic').trim().toLowerCase();
    if (!['electronic', 'physical'].includes(chosenNature)) {
      return res.status(400).json({
        success: false,
        message: "Invalid nature. Allowed values: 'electronic', 'physical'",
      });
    }

    const { hasContactData, contactPayload, errorMessage: contactError } =
      parseAndValidateContactDetails(req.body);
    if (contactError) {
      return res.status(400).json({
        success: false,
        message: contactError,
      });
    }

    let targetDeptId = departmentId || req.user.departmentId;
    if (req.user.role === 'department_admin') {
      targetDeptId = req.user.departmentId;
    }

    if (!targetDeptId || !isValidObjectId(targetDeptId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid departmentId is required for the receipt',
      });
    }

    const dept = await Department.findById(targetDeptId);
    if (!dept) {
      return res.status(404).json({
        success: false,
        message: 'Target department does not exist',
      });
    }

    const userId = req.user.id || req.user._id;
    let forwardTargetUser = null;
    const isGenerateAndSend = String(action || '').trim().toLowerCase() === 'generate_and_send';
    if (isGenerateAndSend) {
      if (!targetUserId || !isValidObjectId(targetUserId)) {
        return res.status(400).json({
          success: false,
          message: 'A valid targetUserId is required for generate_and_send',
        });
      }
      if (targetUserId.toString() === userId.toString()) {
        return res.status(400).json({
          success: false,
          message: 'Cannot forward a receipt to yourself',
        });
      }
      forwardTargetUser = await User.findById(targetUserId);
      if (!forwardTargetUser) {
        return res.status(404).json({
          success: false,
          message: 'Target user to forward receipt to not found',
        });
      }
    }

    let finalReceiptNumber = String(receiptNumber || '').trim().toUpperCase();
    if (!finalReceiptNumber) {
      finalReceiptNumber = await generateNextReceiptNumber(targetDeptId, dept.code);
    }

    const existingReceipt = await Receipt.findOne({ receiptNumber: finalReceiptNumber });
    if (existingReceipt) {
      return res.status(409).json({
        success: false,
        message: `Receipt '${finalReceiptNumber}' already exists`,
      });
    }

    const finalCompNo = String(compNo || '').trim() || (await generateNextCompNo(Receipt));
    const receiptId = new mongoose.Types.ObjectId();
    const now = new Date();

    let fileName = '';
    let fileUrl = '';
    let originalName = '';
    let mimeType = '';
    let fileSize = 0;

    if (req.file) {
      const moved = moveToDocumentFolder(req.file.path, receiptId, 'receipts');
      fileName = moved ? moved.filename : req.file.filename;
      fileUrl = moved ? moved.fileUrl : `/uploads/${req.file.filename}`;
      originalName = req.file.originalname || '';
      mimeType = req.file.mimetype || '';
      fileSize = req.file.size || 0;
    }

    const receipt = await Receipt.create({
      _id: receiptId,
      receiptNumber: finalReceiptNumber,
      compNo: finalCompNo,
      nature: chosenNature,
      diaryDate: diaryDate ? new Date(diaryDate) : now,
      receivedDate: receivedDate ? new Date(receivedDate) : now,
      letterDate: letterDate ? new Date(letterDate) : null,
      number: String(number || letterRefNo || '').trim(),
      modeNumber: String(modeNumber || '').trim(),
      formsOfCommunication: parseStringArray(
        formsOfCommunication !== undefined ? formsOfCommunication : forms_of_communication
      ),
      language: String(language || 'English').trim(),
      deliveryMode: String(deliveryMode || delivery_mode || '').trim(),
      senderType: String(senderType || sender_type || '').trim(),
      vip: String(vip ?? '').trim(),
      mainCategory: String(mainCategory || main_category || '').trim(),
      subCategory: String(subCategory || sub_category || '').trim(),
      subject: cleanSubject,
      remarks: String(remarks || '').trim(),
      departmentId: targetDeptId,
      ministryId: dept.ministryId || req.user.ministryId || null,
      createdBy: userId,
      currentHolderId: forwardTargetUser ? forwardTargetUser._id : userId,
      status: forwardTargetUser ? 'sent' : 'created',
    });

    let createdFile = null;
    if (req.file) {
      createdFile = await ReceiptFile.create({
        receiptId: receipt._id,
        uploadUserId: userId,
        fileName,
        fileUrl,
        originalName,
        mimeType,
        fileSize,
        pageNumber: parseInt(pageNumber, 10) || 1,
      });
    }

    let createdMovement = null;
    if (forwardTargetUser && !isUnmockedOffline(ReceiptMovement, 'create')) {
      createdMovement = await ReceiptMovement.create({
        receiptId: receipt._id,
        fromUserId: userId,
        toUserId: forwardTargetUser._id,
        remarks: String(forwardRemarks || '').trim(),
        status: 'sent',
        sentAt: now,
      });
    }

    if (forwardTargetUser && !isUnmockedOffline(ReceiptInboxItem, 'create')) {
      await ReceiptInboxItem.create({
        receiptId: receipt._id,
        movementId: createdMovement?._id || null,
        recipientUserId: forwardTargetUser._id,
        senderUserId: userId,
        deliveryType: 'TO',
        isRead: false,
        isArchived: false,
        isRecalled: false,
        deliveredAt: now,
      });
    }

    let createdContact = null;
    if (hasContactData) {
      createdContact = await DocumentContact.create({
        receiptId: receipt._id,
        ...contactPayload,
      });
    }

    if (forwardTargetUser) {
      await Notification.create({
        title: `New Receipt Forwarded: ${receipt.receiptNumber}`,
        message: `Receipt "${receipt.subject}" was forwarded to you by ${req.user.name || req.user.email}.`,
        fileReferenceNumber: receipt.receiptNumber,
        priority: 'urgent',
        broadcast: 'specific_user',
        targetUser: forwardTargetUser._id,
        targetEmployeeId: forwardTargetUser.employeeId || '',
        createdBy: userId,
        classification: 'Workflow Directive',
        status: 'active',
      }).catch((err) => console.warn('Warning creating receipt notification:', err.message));
    }

    await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_CREATED', req });
    if (forwardTargetUser) {
      await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_FORWARDED', details: `To ${forwardTargetUser._id}`, req });
    }

    const responseData = receipt.toObject ? receipt.toObject() : { ...receipt };
    if (createdFile) {
      responseData.file = createdFile;
    }
    if (createdMovement) {
      responseData.movement = createdMovement;
    }
    if (createdContact) {
      responseData.contactDetails = createdContact;
    }

    res.status(201).json({
      success: true,
      message: forwardTargetUser
        ? `Receipt '${receipt.receiptNumber}' generated and sent to ${forwardTargetUser.name}`
        : `Receipt '${receipt.receiptNumber}' generated successfully`,
      data: responseData,
    });
  } catch (error) {
    next(error);
  }
};

const applyCommonReceiptFilters = (filter, { year, nature, mainCategory } = {}) => {
  if (year && /^\d{4}$/.test(String(year).trim())) {
    const y = String(year).trim();
    filter.diaryDate = {
      $gte: new Date(`${y}-01-01T00:00:00.000Z`),
      $lte: new Date(`${y}-12-31T23:59:59.999Z`),
    };
  }
  if (nature && ['electronic', 'physical'].includes(String(nature).trim().toLowerCase())) {
    filter.nature = String(nature).trim().toLowerCase();
  }
  if (mainCategory) {
    filter.mainCategory = String(mainCategory).trim();
  }
};

const toObjId = (val) => (val && isValidObjectId(val) ? new mongoose.Types.ObjectId(val) : val);

const RECEIPT_RESPONSE_PROJECTION = {
  _id: 1,
  receiptNumber: 1,
  number: 1,
  subject: 1,
  mainCategory: 1,
  language: 1,
  formsOfCommunication: 1,
  contactDetails: 1,
  nature: 1,
  deliveryMode: 1,
  departmentId: 1,
  file: 1,
};

const buildDeptAndContactLookups = () => [
  {
    $lookup: {
      from: 'departments',
      localField: 'departmentId',
      foreignField: '_id',
      pipeline: [{ $project: { _id: 1, code: 1, name: 1 } }],
      as: 'departmentId',
    },
  },
  { $unwind: { path: '$departmentId', preserveNullAndEmptyArrays: true } },
  {
    $lookup: {
      from: 'documentcontacts',
      localField: '_id',
      foreignField: 'receiptId',
      pipeline: [{ $limit: 1 }, { $project: { _id: 1, name: 1, email: 1 } }],
      as: 'contactDetails',
    },
  },
  { $unwind: { path: '$contactDetails', preserveNullAndEmptyArrays: true } },
];

const buildFileLookup = () => [
  {
    $lookup: {
      from: 'receiptfiles',
      localField: '_id',
      foreignField: 'receiptId',
      pipeline: [{ $limit: 1 }, { $project: { _id: 0, originalName: 1, fileUrl: 1 } }],
      as: 'file',
    },
  },
  { $unwind: { path: '$file', preserveNullAndEmptyArrays: true } },
];

const buildReceiptPopulationLookups = () => [
  ...buildDeptAndContactLookups(),
  ...buildFileLookup(),
];

const buildSearchStages = (search) => {
  const cleanSearch = search !== undefined ? String(search).trim() : '';
  if (!cleanSearch) return [];
  const regex = new RegExp(escapeRegex(cleanSearch), 'i');
  return [
    ...buildDeptAndContactLookups(),
    {
      $match: {
        $or: [
          { receiptNumber: regex },
          { subject: regex },
          { number: regex },
          { 'contactDetails.name': regex },
          { 'contactDetails.email': regex },
          { 'departmentId.name': regex },
          { 'departmentId.code': regex },
        ],
      },
    },
  ];
};

const buildReceiptFacetStage = ({ skip, pageSize, hasSearch = false }) => {
  const paginatedData = [
    { $sort: { diaryDate: -1, createdAt: -1 } },
    { $skip: skip },
    { $limit: pageSize },
    ...(hasSearch ? buildFileLookup() : buildReceiptPopulationLookups()),
    { $project: RECEIPT_RESPONSE_PROJECTION },
  ];

  return {
    $facet: {
      totalCount: [{ $count: 'total' }],
      paginatedData,
    },
  };
};

/**
 * GET /api/receipts
 * Search & list receipts (scope: inbox | created | sent).
 */
/**
 * Helper: Fetch paginated receipts within a User's workflow view & role scope.
 * Triggered by default when neither ?receiptId nor ?isAdmin=true is provided.
 * Supports ?scope=inbox | created | sent (or omitted for all role-accessible receipts).
 */
const runTimelineReceiptAggregation = async (
  req,
  res,
  {
    model,
    initialMatch,
    sortField,
    receiptStatusFilter = null,
    groupFields = {},
    mergeFields = {},
    projectionExtra = {},
    page,
    pageSize,
    skip,
  }
) => {
  const { year, nature, mainCategory, search, view } = req.query;
  const cleanView = view !== undefined ? String(view).trim().toLowerCase() : 'timeline';
  if (cleanView && !['timeline', 'thread'].includes(cleanView)) {
    return res.status(400).json({
      success: false,
      message: "Invalid view. Allowed values: 'timeline', 'thread'",
    });
  }

  const receiptMatch = {
    $expr: { $eq: ['$_id', '$$receiptId'] },
    ...(receiptStatusFilter ? { status: receiptStatusFilter } : {}),
  };
  applyCommonReceiptFilters(receiptMatch, { year, nature, mainCategory });

  const pipeline = [{ $match: initialMatch }, { $sort: { [sortField]: -1, _id: -1 } }];

  if (cleanView === 'thread') {
    pipeline.push(
      {
        $group: {
          _id: '$receiptId',
          receiptId: { $first: '$receiptId' },
          ...groupFields,
        },
      },
      { $sort: { [sortField]: -1, _id: -1 } }
    );
  }

  pipeline.push(
    {
      $lookup: {
        from: 'receipts',
        let: { receiptId: '$receiptId' },
        pipeline: [{ $match: receiptMatch }, { $limit: 1 }],
        as: '_receipt',
      },
    },
    { $unwind: '$_receipt' },
    {
      $replaceRoot: {
        newRoot: {
          $mergeObjects: ['$_receipt', mergeFields],
        },
      },
    }
  );

  const searchStages = buildSearchStages(search);
  const hasSearch = searchStages.length > 0;
  pipeline.push(
    ...searchStages,
    {
      $facet: {
        totalCount: [{ $count: 'total' }],
        paginatedData: [
          { $sort: { _timelineAt: -1, diaryDate: -1, createdAt: -1 } },
          { $skip: skip },
          { $limit: pageSize },
          ...(hasSearch ? buildFileLookup() : buildReceiptPopulationLookups()),
          { $project: { ...RECEIPT_RESPONSE_PROJECTION, ...projectionExtra } },
        ],
      },
    }
  );

  const [result] = await model.aggregate(pipeline);
  const total = result?.totalCount?.[0]?.total || 0;
  const data = result?.paginatedData || [];

  return res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data }));
};

const getInboxScopedReceipts = (req, res, pagination) =>
  runTimelineReceiptAggregation(req, res, {
    model: ReceiptInboxItem,
    initialMatch: {
      recipientUserId: toObjId(req.user.id || req.user._id),
      isRecalled: false,
      isArchived: false,
    },
    sortField: 'deliveredAt',
    receiptStatusFilter: { $ne: 'closed' },
    groupFields: {
      deliveryType: { $first: '$deliveryType' },
      deliveredAt: { $first: '$deliveredAt' },
    },
    mergeFields: { deliveryType: '$deliveryType', _timelineAt: '$deliveredAt' },
    projectionExtra: { deliveryType: 1, arrivedAt: '$_timelineAt' },
    ...pagination,
  });

const getClosedScopedReceipts = (req, res, pagination) =>
  runTimelineReceiptAggregation(req, res, {
    model: ReceiptInboxItem,
    initialMatch: {
      recipientUserId: toObjId(req.user.id || req.user._id),
      isRecalled: false,
      isArchived: true,
    },
    sortField: 'archivedAt',
    groupFields: {
      deliveryType: { $first: '$deliveryType' },
      archivedAt: { $first: '$archivedAt' },
    },
    mergeFields: { deliveryType: '$deliveryType', _timelineAt: '$archivedAt' },
    projectionExtra: { deliveryType: 1, closedAt: '$_timelineAt' },
    ...pagination,
  });

const getSentScopedReceipts = (req, res, pagination) =>
  runTimelineReceiptAggregation(req, res, {
    model: ReceiptMovement,
    initialMatch: {
      fromUserId: toObjId(req.user.id || req.user._id),
      status: { $ne: 'recalled' },
    },
    sortField: 'sentAt',
    groupFields: {
      sentAt: { $first: '$sentAt' },
    },
    mergeFields: { _timelineAt: '$sentAt' },
    projectionExtra: { sentAt: '$_timelineAt' },
    ...pagination,
  });

const getUserScopedReceipts = async (req, res) => {
  const { scope, year, nature, mainCategory, search } = req.query;
  const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
  const userId = req.user.id || req.user._id;
  const userObjId = toObjId(userId);

  // 1. Validate optional workflow scope
  const cleanScope = scope !== undefined ? String(scope).trim().toLowerCase() : '';
  if (cleanScope && !['inbox', 'created', 'sent', 'closed'].includes(cleanScope)) {
    return res.status(400).json({
      success: false,
      message: "Invalid scope. Allowed values: 'inbox', 'created', 'sent', 'closed'",
    });
  }

  if (cleanScope === 'inbox') {
    return getInboxScopedReceipts(req, res, { page, pageSize, skip });
  }
  if (cleanScope === 'sent') {
    return getSentScopedReceipts(req, res, { page, pageSize, skip });
  }
  if (cleanScope === 'closed') {
    return getClosedScopedReceipts(req, res, { page, pageSize, skip });
  }

  // 2. Build base MongoDB filter for the requested workflow scope
  const filter = {};
  if (cleanScope === 'created') {
    filter.createdBy = userObjId;
    filter.status = 'created';
  }

  // 3. Apply role-based organizational visibility when not restricted solely to created/sent
  if (req.user.role === 'department_admin' && req.user.departmentId) {
    const deptObjId = toObjId(req.user.departmentId);
    filter.$or = [
      { departmentId: deptObjId },
      { currentHolderId: userObjId },
      { createdBy: userObjId },
    ];
  } else if (req.user.role === 'ministry_admin' && req.user.ministryId) {
    const minObjId = toObjId(req.user.ministryId);
    filter.$or = [
      { ministryId: minObjId },
      { currentHolderId: userObjId },
      { createdBy: userObjId },
    ];
  }

  // 4. Apply shared receipt query filters (year, nature, mainCategory)
  applyCommonReceiptFilters(filter, { year, nature, mainCategory });

  const pipeline = [{ $match: filter }];
  const needMovementLookup = req.user.role === 'employee';

  // 5. Lookup active (non-recalled) movement records involving this user to determine inbox/sent/CC visibility
  if (needMovementLookup) {
    pipeline.push({
      $lookup: {
        from: 'receiptmovements',
        let: { receiptId: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: { $eq: ['$receiptId', '$$receiptId'] },
              status: { $ne: 'recalled' },
              $or: [
                { toUserId: userObjId },
                { fromUserId: userObjId },
                { ccUsers: userObjId },
              ],
            },
          },
          {
            $project: {
              _id: 0,
              isTo: { $eq: ['$toUserId', userObjId] },
              isFrom: { $eq: ['$fromUserId', userObjId] },
              isCc: { $in: [userObjId, { $ifNull: ['$ccUsers', []] }] },
            },
          },
        ],
        as: '_userMovs',
      },
    });
  }

  // 6. Apply post-lookup filters for employee-level access
  const postLookupAnd = [];

  if (req.user.role === 'employee') {
    postLookupAnd.push({
      $or: [
        { createdBy: userObjId },
        { currentHolderId: userObjId },
        { '_userMovs.isCc': true },
        { '_userMovs.isFrom': true },
      ],
    });
  }

  if (postLookupAnd.length > 0) {
    pipeline.push({ $match: postLookupAnd.length === 1 ? postLookupAnd[0] : { $and: postLookupAnd } });
  }

  // 7. Apply post-RBAC text search, then paginate and project response fields
  const searchStages = buildSearchStages(search);
  pipeline.push(
    ...searchStages,
    buildReceiptFacetStage({
      skip,
      pageSize,
      hasSearch: searchStages.length > 0,
    })
  );

  const [result] = await Receipt.aggregate(pipeline);
  const total = result?.totalCount?.[0]?.total || 0;
  const annotated = result?.paginatedData || [];

  return res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: annotated }));
};

/**
 * Helper: Fetch paginated receipts within an Admin's organizational scope.
 * Triggered when ?isAdmin=true is provided.
 * Allowed roles: super_admin, ministry_admin, department_admin (employees receive 403 Forbidden).
 */
const getAdminScopedReceipts = async (req, res) => {
  const role = req.user?.role;

  // 1. Enforce admin-only access
  if (!['super_admin', 'ministry_admin', 'department_admin'].includes(role)) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Only Super Admin, Ministry Admin, or Department Admin can access admin receipts',
    });
  }

  const { ministryId, departmentId, scope } = req.query;
  const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
  const userObjId = toObjId(req.user.id || req.user._id);
  const filter = {};
  const postStages = [];

  const cleanScope = scope !== undefined ? String(scope).trim().toLowerCase() : '';
  if (cleanScope && !['inbox', 'created', 'sent', 'closed'].includes(cleanScope)) {
    return res.status(400).json({
      success: false,
      message: "Invalid scope. Allowed values: 'inbox', 'created', 'sent', 'closed'",
    });
  }
  if (cleanScope === 'inbox') {
    filter.status = 'inbox';
  } else if (cleanScope === 'sent') {
    filter.status = 'sent';
  } else if (cleanScope === 'created') {
    filter.status = 'created';
  } else if (cleanScope === 'closed') {
    filter.status = 'closed';
  }

  // 2. Apply role-based organizational boundaries
  if (role === 'super_admin') {
    // Super Admin can optionally filter by any ministryId and/or departmentId
    if (ministryId) {
      if (!isValidObjectId(ministryId)) {
        return res.status(400).json({ success: false, message: 'Invalid ministryId format' });
      }
      filter.ministryId = toObjId(ministryId);
    }
    if (departmentId) {
      if (!isValidObjectId(departmentId)) {
        return res.status(400).json({ success: false, message: 'Invalid departmentId format' });
      }
      filter.departmentId = toObjId(departmentId);
    }
  } else if (role === 'ministry_admin') {
    // Ministry Admin is locked to their assigned ministry and its departments
    if (!req.user.ministryId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Ministry Admin is not assigned to any ministry',
      });
    }
    const userMinistryObjId = toObjId(req.user.ministryId);

    if (departmentId) {
      if (!isValidObjectId(departmentId)) {
        return res.status(400).json({ success: false, message: 'Invalid departmentId format' });
      }
      filter.departmentId = toObjId(departmentId);
    }

    postStages.push(
      {
        $lookup: {
          from: 'departments',
          localField: 'departmentId',
          foreignField: '_id',
          pipeline: [
            { $match: { ministryId: userMinistryObjId } },
            { $project: { _id: 1 } },
          ],
          as: '_minDept',
        },
      },
      {
        $match: departmentId
          ? { '_minDept.0': { $exists: true } }
          : { $or: [{ ministryId: userMinistryObjId }, { '_minDept.0': { $exists: true } }] },
      }
    );
  } else if (role === 'department_admin') {
    // Department Admin is locked to their assigned department (plus receipts they created/hold)
    if (!req.user.departmentId) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Department Admin is not assigned to any department',
      });
    }
    filter.$or = [
      { departmentId: toObjId(req.user.departmentId) },
      { currentHolderId: userObjId },
      { createdBy: userObjId },
    ];
  }

  // 3. Apply shared receipt query filters (year, nature, mainCategory)
  applyCommonReceiptFilters(filter, req.query);

  // 4. Apply post-RBAC text search, then paginate and populate references
  const searchStages = buildSearchStages(req.query.search);
  const [result] = await Receipt.aggregate([
    { $match: filter },
    ...postStages,
    ...searchStages,
    buildReceiptFacetStage({ skip, pageSize, hasSearch: searchStages.length > 0 }),
  ]);

  const total = result?.totalCount?.[0]?.total || 0;
  const receipts = result?.paginatedData || [];

  return res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: receipts }));
};

/**
 * Helper: Fetch a single receipt by ID with populated references and chronological movements.
 * Triggered when ?receiptId=<objectId> is provided.
 */
const getSingleReceiptDetails = async (req, res, receiptId, { includeDetailFields = false } = {}) => {
  // 1. Validate MongoDB ObjectId format before querying
  if (!isValidObjectId(receiptId)) {
    return res.status(400).json({ success: false, message: 'Invalid receiptId format' });
  }

  const pipeline = [
    { $match: { _id: toObjId(receiptId) } },
    { $limit: 1 },
    {
      $lookup: {
        from: 'departments',
        localField: 'departmentId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 1, code: 1, name: 1 } }],
        as: 'departmentId',
      },
    },
    { $unwind: { path: '$departmentId', preserveNullAndEmptyArrays: true } },
    {
      $lookup: {
        from: 'documentcontacts',
        localField: '_id',
        foreignField: 'receiptId',
        pipeline: [
          { $limit: 1 },
          {
            $project: includeDetailFields
              ? { _id: 1, name: 1, email: 1, designation: 1, address: 1 }
              : { _id: 1, name: 1, email: 1 },
          },
        ],
        as: 'contactDetails',
      },
    },
    { $unwind: { path: '$contactDetails', preserveNullAndEmptyArrays: true } },
    ...buildFileLookup(),
  ];

  if (includeDetailFields) {
    pipeline.push(
      {
        $lookup: {
          from: 'users',
          localField: 'createdBy',
          foreignField: '_id',
          pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
          as: 'createdBy',
        },
      },
      { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },
      {
        $lookup: {
          from: 'receiptmovements',
          let: { receiptId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$receiptId', '$$receiptId'] } } },
            { $sort: { sentAt: -1 } },
            { $limit: 1 },
            { $project: { _id: 1, status: 1, toUserId: 1 } },
          ],
          as: '_latestMov',
        },
      }
    );
  }

  pipeline.push({ $project: { __v: 0 } });

  const [receipt] = await Receipt.aggregate(pipeline);

  if (!receipt) {
    return res.status(404).json({ success: false, message: 'Receipt not found' });
  }

  if (includeDetailFields) {
    const userId = req.user?.id || req.user?._id;
    const latestMovement = receipt._latestMov?.[0];

    if (
      userId &&
      latestMovement &&
      latestMovement.status === 'sent' &&
      latestMovement.toUserId?.toString() === userId.toString() &&
      !isUnmockedOffline(ReceiptMovement, 'findOneAndUpdate')
    ) {
      const now = new Date();
      const [receivedMovement] = await Promise.all([
        ReceiptMovement.findOneAndUpdate(
          { _id: latestMovement._id, status: 'sent', toUserId: toObjId(userId) },
          { $set: { status: 'received', receivedAt: now } },
          { new: true }
        ),
        !isUnmockedOffline(Receipt, 'updateOne')
          ? Receipt.updateOne(
            { _id: receipt._id, status: 'sent' },
            { $set: { status: 'inbox' } }
          )
          : Promise.resolve(),
      ]);
      if (receivedMovement) {
        await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_RECEIVED', details: `Movement ${latestMovement._id}`, req });
      }
    }

    if (userId && !isUnmockedOffline(ReceiptInboxItem, 'updateMany')) {
      const inboxReadFilter = {
        receiptId: receipt._id,
        recipientUserId: toObjId(userId),
        isRead: false,
        isRecalled: false,
      };
      if (req.query?.inboxItemId && isValidObjectId(req.query.inboxItemId)) {
        inboxReadFilter._id = toObjId(req.query.inboxItemId);
      } else if (req.query?.deliveryType && ['TO', 'CC'].includes(String(req.query.deliveryType).toUpperCase())) {
        inboxReadFilter.deliveryType = String(req.query.deliveryType).toUpperCase();
      }
      await ReceiptInboxItem.updateMany(inboxReadFilter, {
        $set: { isRead: true, readAt: new Date() },
      }).catch(() => null);
    }

    const detailData = {
      _id: receipt._id,
      receiptNumber: receipt.receiptNumber,
      nature: receipt.nature,
      number: receipt.number,
      senderType: receipt.senderType,
      diaryDate: receipt.diaryDate,
      letterDate: receipt.letterDate,
      remarks: receipt.remarks,
      receivedDate: receipt.receivedDate,
      createdBy: receipt.createdBy,
      formsOfCommunication: receipt.formsOfCommunication,
      language: receipt.language,
      deliveryMode: receipt.deliveryMode,
      mainCategory: receipt.mainCategory,
      subCategory: receipt.subCategory,
      compNo: receipt.compNo,
      subject: receipt.subject,
      departmentId: receipt.departmentId,
      contactDetails: receipt.contactDetails,
      file: receipt.file,
    };

    return res.status(200).json({ success: true, data: detailData });
  }

  const responseData = {
    _id: receipt._id,
    receiptNumber: receipt.receiptNumber,
    number: receipt.number,
    subject: receipt.subject,
    mainCategory: receipt.mainCategory,
    language: receipt.language,
    formsOfCommunication: receipt.formsOfCommunication,
    contactDetails: receipt.contactDetails,
    nature: receipt.nature,
    deliveryMode: receipt.deliveryMode,
    departmentId: receipt.departmentId,
    file: receipt.file,
  };

  return res.status(200).json({ success: true, data: responseData });
};

/**
 * GET /api/receipts/:id
 * Single receipt detail endpoint with auto-receive for the current recipient.
 */
export const getReceiptById = async (req, res, next) => {
  try {
    return await getSingleReceiptDetails(req, res, String(req.params.id || '').trim(), {
      includeDetailFields: true,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/receipts
 * Unified Receipt Retrieval Endpoint.
 *
 * Query Parameter Routing Priority:
 *  1. ?receiptId=<id>  -> Single receipt detail + movements
 *  2. ?isAdmin=true    -> Admin-scoped paginated receipt list
 *  3. Default / ?scope -> User-scoped paginated receipt list (inbox | created | sent)
 */
export const getReceipts = async (req, res, next) => {
  try {
    const { receiptId, isAdmin } = req.query;

    // Priority 1: Single receipt lookup by ID
    if (receiptId !== undefined && String(receiptId).trim() !== '') {
      return await getSingleReceiptDetails(req, res, String(receiptId).trim());
    }

    // Priority 2: Admin-scoped receipt listing
    if (String(isAdmin).trim().toLowerCase() === 'true') {
      return await getAdminScopedReceipts(req, res);
    }

    // Priority 3: Standard user workflow listing (inbox / created / sent / role-accessible)
    return await getUserScopedReceipts(req, res);
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/receipts/forward-options
 * Lightweight paginated list of receipts available for the authenticated user to forward.
 * Matches forwardReceipt & getInboxScopedReceipts rules: includes inbox (TO), attached
 * receipts held by the user, unforwarded created receipts, and receipts recalled by the user;
 * excludes forwarded, CC-only, and closed receipts.
 */
export const getForwardableReceiptOptions = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const { search, q } = req.query;
    const userId = req.user.id || req.user._id;
    const userObjId = toObjId(userId);

    const matchStage = {
      status: { $ne: 'closed' },
      $or: [
        { currentHolderId: userObjId },
        { currentHolderId: null, status: 'created', createdBy: userObjId },
      ],
    };

    const searchText = String(search || q || '').trim();
    if (searchText) {
      const escaped = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      matchStage.$and = [{ $or: [{ receiptNumber: regex }, { subject: regex }] }];
    }

    const [result] = await Receipt.aggregate([
      { $match: matchStage },
      { $sort: { diaryDate: -1, createdAt: -1 } },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [
            { $skip: skip },
            { $limit: pageSize },
            {
              $project: {
                _id: 1,
                receiptNumber: 1,
                subject: 1,
              },
            },
          ],
        },
      },
    ]);

    const total = result?.metadata?.[0]?.total || 0;
    const data = result?.data || [];

    return res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data,
      })
    );
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/receipts/:id/forward
 */
export const forwardReceipt = async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      targetUserId,
      cc,
      ccUsers,
      ccUserIds,
      remarks = '',
      notifyThrough = {},
      dueDate = null,
      action = '',
      priority = '',
    } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    }
    if (!targetUserId || !isValidObjectId(targetUserId)) {
      return res.status(400).json({ success: false, message: 'A valid targetUserId is required' });
    }

    const cleanRemarks = String(remarks || '').trim();
    if (cleanRemarks.length > 1000) {
      return res.status(400).json({ success: false, message: 'Remarks cannot exceed 1000 characters' });
    }

    let chosenPriority = '';
    if (priority) {
      chosenPriority = normalizePriority(priority);
      if (!chosenPriority) {
        return res.status(400).json({
          success: false,
          message: `Invalid priority '${priority}'. Allowed values: ${VALID_PRIORITIES.join(', ')}`,
        });
      }
    }

    const userId = req.user.id || req.user._id;
    const userObjId = toObjId(userId);
    const rawCc = cc !== undefined ? cc : ccUsers !== undefined ? ccUsers : ccUserIds;
    const ccResult = await resolveCcUsers(rawCc, [targetUserId, userId]);
    if (ccResult.errorStatus) {
      return res.status(ccResult.errorStatus).json({
        success: false,
        message: ccResult.errorMessage,
      });
    }

    const [receipt, targetUser] = await Promise.all([
      Receipt.findById(id),
      User.findById(targetUserId),
    ]);

    if (!receipt) {
      return res.status(404).json({ success: false, message: 'Receipt not found' });
    }
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'Target user not found' });
    }
    if (receipt.status === 'closed') {
      return res.status(400).json({ success: false, message: 'Closed receipt cannot be forwarded' });
    }

    if (targetUserId.toString() === userId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Cannot forward a receipt to yourself',
      });
    }

    const holderId = receipt.currentHolderId?.toString();
    const creatorId = receipt.createdBy?.toString();
    const isCurrentHolder =
      holderId === userId.toString() ||
      (!holderId && receipt.status === 'created' && creatorId === userId.toString());

    if (!isCurrentHolder) {
      const priorSent = !isUnmockedOffline(ReceiptMovement, 'findOne')
        ? await ReceiptMovement.findOne({
          receiptId: receipt._id,
          fromUserId: userObjId,
          status: { $ne: 'recalled' },
        }).select('_id')
        : null;

      if (priorSent || creatorId === userId.toString()) {
        return res.status(400).json({
          success: false,
          message:
            'Receipt has already been forwarded and is currently with another officer. You cannot send it again until it is returned or recalled.',
        });
      }
      return res.status(403).json({
        success: false,
        message: 'Only the current holder of this receipt can forward it',
      });
    }

    const nextStatus = receipt.status === 'attached' ? 'attached' : 'sent';
    const updatedReceipt = !isUnmockedOffline(Receipt, 'findOneAndUpdate')
      ? await Receipt.findOneAndUpdate(
        {
          _id: receipt._id,
          status: { $ne: 'closed' },
          $or: [
            { currentHolderId: userObjId },
            { currentHolderId: null, status: 'created', createdBy: userObjId },
          ],
        },
        { $set: { currentHolderId: targetUser._id, status: nextStatus } },
        { new: true }
      )
      : (() => {
        receipt.currentHolderId = targetUser._id;
        receipt.status = nextStatus;
        return receipt;
      })();

    if (!updatedReceipt) {
      return res.status(409).json({
        success: false,
        message: 'Receipt was already forwarded or closed by another request',
      });
    }

    const now = new Date();
    const cleanAction = String(action || '').trim();
    const parsedNotifyThrough = {
      email: Boolean(notifyThrough?.email ?? req.body?.notifyEmail),
      sms: Boolean(notifyThrough?.sms ?? req.body?.notifySms),
    };

    let movement = null;
    if (!isUnmockedOffline(ReceiptMovement, 'create')) {
      movement = await ReceiptMovement.create({
        receiptId: receipt._id,
        fromUserId: userId,
        toUserId: targetUser._id,
        ccUsers: ccResult.userIds,
        notifyThrough: parsedNotifyThrough,
        dueDate: dueDate ? new Date(dueDate) : null,
        action: cleanAction,
        priority: chosenPriority,
        remarks: cleanRemarks,
        status: 'sent',
        sentAt: now,
      });
    }

    if (!isUnmockedOffline(ReceiptInboxItem, 'updateMany')) {
      await ReceiptInboxItem.updateMany(
        {
          receiptId: receipt._id,
          recipientUserId: userObjId,
          deliveryType: 'TO',
          isArchived: false,
          isRecalled: false,
        },
        { $set: { isArchived: true, archivedAt: now } }
      ).catch(() => null);
    }

    if (!isUnmockedOffline(ReceiptInboxItem, 'insertMany')) {
      const inboxPayloads = [
        {
          receiptId: receipt._id,
          movementId: movement?._id || null,
          recipientUserId: targetUser._id,
          senderUserId: userId,
          deliveryType: 'TO',
          isRead: false,
          isArchived: false,
          isRecalled: false,
          deliveredAt: now,
        },
        ...ccResult.userIds.map((ccUserId) => ({
          receiptId: receipt._id,
          movementId: movement?._id || null,
          recipientUserId: ccUserId,
          senderUserId: userId,
          deliveryType: 'CC',
          isRead: false,
          isArchived: false,
          isRecalled: false,
          deliveredAt: now,
        })),
      ];
      await ReceiptInboxItem.insertMany(inboxPayloads, { ordered: false }).catch((err) =>
        console.warn('Warning creating receipt inbox items:', err.message)
      );
    }

    const notifPriority = toNotificationPriority(chosenPriority);
    const senderName = req.user.name || req.user.email;
    const remarksSuffix = cleanRemarks ? ` Remarks: ${cleanRemarks}` : '';
    const notifPayloads = [
      {
        title: `Receipt Forwarded: ${receipt.receiptNumber}`,
        message: `Receipt "${receipt.subject}" forwarded to you by ${senderName}.${remarksSuffix}`,
        fileReferenceNumber: receipt.receiptNumber,
        priority: notifPriority,
        broadcast: 'specific_user',
        targetUser: targetUser._id,
        targetEmployeeId: targetUser.employeeId || '',
        createdBy: userId,
        classification: 'Workflow Directive',
        status: 'active',
      },
      ...ccResult.users.map((ccUser) => ({
        title: `CC Receipt Forwarded: ${receipt.receiptNumber}`,
        message: `You were CC'd on receipt "${receipt.subject}" forwarded to ${targetUser.name} by ${senderName}.${remarksSuffix}`,
        fileReferenceNumber: receipt.receiptNumber,
        priority: notifPriority,
        broadcast: 'specific_user',
        targetUser: ccUser._id,
        targetEmployeeId: ccUser.employeeId || '',
        createdBy: userId,
        classification: 'Workflow Directive',
        status: 'active',
      })),
    ];

    await Notification.insertMany(notifPayloads, { ordered: false }).catch((err) =>
      console.warn('Warning creating receipt forward notifications:', err.message)
    );

    if (parsedNotifyThrough.email && targetUser.email) {
      const ccEmails = ccResult.users.map((u) => u.email).filter(Boolean);
      const senderDisplayName = req.user.employeeId
        ? `${senderName}(${req.user.employeeId})`
        : senderName;
      await sendReceiptForwardNotification({
        toEmail: targetUser.email,
        toName: targetUser.name || targetUser.email,
        ccEmails,
        senderName: senderDisplayName,
        receiptNumber: receipt.receiptNumber,
        subject: receipt.subject,
        priority: chosenPriority,
        remarks: cleanRemarks,
      }).catch((err) =>
        console.warn('Warning sending receipt forward email notification:', err.message)
      );
    }

    await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_FORWARDED', details: `To ${targetUser._id}; ${cleanRemarks}`, req });

    const responseData = updatedReceipt.toObject ? updatedReceipt.toObject() : { ...updatedReceipt };
    if (movement) {
      responseData.movement = movement;
    }

    res.status(200).json({
      success: true,
      message:
        ccResult.users.length > 0
          ? `Receipt forwarded to ${targetUser.name} (CC: ${ccResult.users.length} user(s))`
          : `Receipt forwarded to ${targetUser.name}`,
      data: responseData,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/receipts/:id/movements
 * List full movement history for a receipt.
 */
export const getReceiptMovements = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    }

    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const filter = { receiptId: id };

    const [total, movements] = await Promise.all([
      ReceiptMovement.countDocuments(filter),
      ReceiptMovement.find(filter)
        .populate('fromUserId', 'name email employeeId designation')
        .populate('toUserId', 'name email employeeId designation')
        .populate('ccUsers', 'name email employeeId designation')
        .sort({ sentAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
    ]);

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: movements }));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/receipts/:id/create-file
 * Converts a Receipt directly into a new Document (File) and links the Receipt into its TOC.
 */
export const createFileFromReceipt = async (req, res, next) => {
  try {
    const { id } = req.params;
    const {
      title,
      remarks = '',
      previousReferences = [],
      laterReferences = [],
      fileType = 'non_sfs',
      accessControl = 'general',
      priority = 'routine',
    } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    }

    const receipt = await Receipt.findById(id);
    if (!receipt) {
      return res.status(404).json({ success: false, message: 'Receipt not found' });
    }
    if (receipt.attachedToFileId) {
      return res.status(409).json({
        success: false,
        message: 'Receipt is already attached to a file',
      });
    }

    const deptQuery = Department.findById(receipt.departmentId);
    const selectedDeptQuery = typeof deptQuery?.select === 'function' ? deptQuery.select('_id code') : deptQuery;
    const dept = typeof selectedDeptQuery?.lean === 'function' ? await selectedDeptQuery.lean() : await selectedDeptQuery;
    if (!dept) {
      return res.status(404).json({ success: false, message: 'Department not found' });
    }

    const [fileNumber, compNo] = await Promise.all([
      generateNextFileNumber(dept._id, dept.code),
      generateNextCompNo(Document),
    ]);

    const userId = req.user.id || req.user._id;
    const now = new Date();
    const receiptFile = !isUnmockedOffline(ReceiptFile, 'findOne')
      ? await ReceiptFile.findOne({ receiptId: receipt._id }).select('pageNumber').lean()
      : null;

    const doc = await Document.create({
      fileNumber,
      compNo,
      nature: receipt.nature || 'electronic',
      fileType,
      title: String(title || receipt.subject).trim(),
      subject: receipt.subject,
      priority,
      accessControl,
      registrationDate: now,
      openingRemarks: String(remarks || receipt.remarks || '').trim(),
      previousReferences: parseStringArray(previousReferences),
      laterReferences: parseStringArray(laterReferences),
      language: receipt.language,
      mainCategory: receipt.mainCategory,
      subCategory: receipt.subCategory,
      pageNumber: receiptFile?.pageNumber || 1,
      departmentId: dept._id,
      createdBy: userId,
      currentHolderId: userId,
    });

    await DocumentPermission.create({
      documentId: doc._id,
      userId,
      departmentId: dept._id,
      permissions: {
        canView: true,
        canRemark: true,
        canSuggestChange: true,
        canDownload: true,
        canHighlightDocuments: true,
        canUseStickyNotes: true,
        canAddOfficialNoting: true,
        canApproveNoting: true,
        canWithdrawFile: true,
        canDeletePartial: true,
      },
      grantedBy: userId,
    }).catch(() => null);

    const receiptContact = await DocumentContact.findOne({ receiptId: receipt._id }).lean();
    if (receiptContact) {
      const { _id, receiptId: _rid, createdAt: _createdAt, updatedAt: _updatedAt, ...contactFields } = receiptContact;
      await DocumentContact.create({ documentId: doc._id, ...contactFields }).catch(() => null);
    }

    receipt.attachedToFileId = doc._id;
    receipt.attachedBy = userId;
    receipt.attachedOn = now;
    receipt.attachmentRemarks = String(remarks || 'File created from receipt').trim();
    receipt.status = 'attached';
    await receipt.save();
    await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_ATTACHED', details: `File ${doc.fileNumber}`, req });

    await recordDocumentLog({
      fileId: doc._id,
      fileNumber: doc.fileNumber,
      user: req.user,
      action: 'File Created from Receipt',
      details: `Created file ${doc.fileNumber} from receipt ${receipt.receiptNumber}`,
      req,
    });

    res.status(201).json({
      success: true,
      message: `File '${doc.fileNumber}' created from receipt '${receipt.receiptNumber}'`,
      data: { document: doc, receipt },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/receipts/:id/close
 */
export const closeReceipt = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { remarks = '' } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    }

    const receipt = await Receipt.findById(id);
    if (!receipt) {
      return res.status(404).json({ success: false, message: 'Receipt not found' });
    }

    if (receipt.status === 'closed') {
      return res.status(400).json({ success: false, message: 'Receipt is already closed' });
    }

    const userId = req.user.id || req.user._id;
    const holderId = receipt.currentHolderId?.toString();
    const creatorId = receipt.createdBy?.toString();
    const isCurrentHolder =
      holderId === userId.toString() ||
      (!holderId && receipt.status === 'created' && creatorId === userId.toString());

    if (!isCurrentHolder) {
      return res.status(403).json({
        success: false,
        message: 'Only the current holder of this receipt can close it',
      });
    }

    const now = new Date();
    receipt.status = 'closed';
    if (remarks) {
      receipt.remarks = String(remarks).trim();
    }
    await receipt.save();

    if (!isUnmockedOffline(ReceiptInboxItem, 'updateMany')) {
      const archiveResult = await ReceiptInboxItem.updateMany(
        {
          receiptId: receipt._id,
          recipientUserId: toObjId(userId),
          deliveryType: 'TO',
          isArchived: false,
          isRecalled: false,
        },
        { $set: { isArchived: true, archivedAt: now } }
      ).catch(() => null);

      if (
        archiveResult &&
        archiveResult.matchedCount === 0 &&
        !isUnmockedOffline(ReceiptInboxItem, 'create')
      ) {
        await ReceiptInboxItem.create({
          receiptId: receipt._id,
          movementId: null,
          recipientUserId: toObjId(userId),
          senderUserId: receipt.createdBy || toObjId(userId),
          deliveryType: 'TO',
          isRead: true,
          readAt: now,
          isArchived: true,
          archivedAt: now,
          isRecalled: false,
          deliveredAt: receipt.createdAt || now,
        }).catch(() => null);
      }
    }

    await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_CLOSED', details: String(remarks).trim(), req });

    res.status(200).json({
      success: true,
      message: `Receipt '${receipt.receiptNumber}' closed successfully`,
      data: receipt,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/receipts/logs
 * Search activity across receipts within the caller's role scope.
 */
export const getAllReceiptLogs = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    let filters;
    try {
      filters = buildReceiptLogFilters(req.query);
    } catch (error) {
      return res.status(400).json({ success: false, message: error.message });
    }
    let scope;
    if (filters.receiptId) {
      const receipt = await Receipt.findById(filters.receiptId);
      if (!receipt) return res.status(404).json({ success: false, message: 'Receipt not found' });
      const userId = req.user.id || req.user._id;
      if (!canReadReceiptLogs(req.user, receipt)) {
        const participation = await ReceiptInboxItem.exists({
          receiptId: receipt._id, recipientUserId: userId, isRecalled: false,
        });
        if (!participation) return res.status(403).json({ success: false, message: 'Access denied' });
      }
      scope = {};
    } else {
      scope = await receiptLogScope(req.user);
    }
    const sort = req.query.sort || req.query.sortBy || 'newest';
    const order = sort === 'oldest' || sort === 'asc' ? 1 : -1;
    if (!scope) return res.status(200).json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    const filter = { $and: [scope, filters] };
    const [total, data] = await Promise.all([
      ReceiptLog.countDocuments(filter),
      ReceiptLog.find(filter).sort({ timestamp: order, _id: order }).skip(skip).limit(pageSize),
    ]);
    return res.status(200).json({
      ...formatPaginatedResponse({ total, page, pageSize, data }),
      timeRangeApplied: req.query.timeRange || 'all_time',
      sortOrder: order === 1 ? 'oldest' : 'newest',
    });
  } catch (error) {
    next(error);
  }
};

const reopenReceipt = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { remarks } = req.body || {};
    if (!isValidObjectId(id)) return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    const receipt = await Receipt.findById(id);
    if (!receipt) return res.status(404).json({ success: false, message: 'Receipt not found' });
    const userId = req.user.id || req.user._id;
    const validationError = validateReceiptReopening(receipt, userId, remarks);
    if (validationError) return res.status(validationError.status).json({ success: false, message: validationError.message });
    const reopened = await Receipt.findOneAndUpdate(
      { _id: id, status: 'closed', currentHolderId: receipt.currentHolderId || null },
      { $set: { status: 'inbox', currentHolderId: userId } },
      { new: true, runValidators: true }
    );
    if (!reopened) return res.status(409).json({ success: false, message: 'Receipt changed concurrently' });
    await recordReceiptLog({ receipt: reopened, user: req.user, action: 'RECEIPT_REOPENED', details: remarks.trim(), req });
    await ReceiptInboxItem.updateMany(
      { receiptId: id, recipientUserId: userId, deliveryType: 'TO', isArchived: true, isRecalled: false },
      { $set: { isArchived: false, archivedAt: null } }
    );
    return res.status(200).json({
      success: true, message: `Receipt '${reopened.receiptNumber}' reopened successfully`, data: reopened,
    });
  } catch (error) {
    next(error);
  }
};

const createBulkReceiptHandler = (singleHandler, closing = false) => async (req, res, next) => {
  try {
    const error = validateReceiptBulkRequest(req.body, isValidObjectId);
    if (error) return res.status(400).json({ success: false, message: error });
    const { receiptIds, remarks } = req.body;
    const results = await runReceiptBulk(receiptIds, async (id) => {
      if (closing) {
        const receipt = await Receipt.findById(id);
        if (!receipt) return { success: false, status: 404, message: 'Receipt not found' };
        if (receipt.status === 'closed') return { success: false, status: 400, reason: 'alreadyClosed' };
        if (!['created', 'inbox'].includes(receipt.status)) {
          return { success: false, status: 400, message: 'Only created or inbox receipts can be bulk closed' };
        }
        if (receipt.attachedToFileId) {
          return { success: false, status: 400, message: 'Detach the receipt before closing' };
        }
        if (receipt.nature === 'physical' && receipt.status === 'inbox') {
          const movement = await ReceiptMovement.findOne({ receiptId: id }).sort({ sentAt: -1 });
          if (!movement || movement.status !== 'received') {
            return { success: false, status: 400, message: 'Physical receipt must be received before closing' };
          }
        }
      }
      let status = 200;
      let payload;
      let failure;
      const response = {
        status(code) { status = code; return this; },
        json(body) { payload = body; return this; },
      };
      await singleHandler(
        { params: { id }, body: { remarks: remarks.trim() }, user: req.user, headers: req.headers, ip: req.ip, socket: req.socket },
        response,
        (err) => { failure = err; }
      );
      if (failure || !payload) throw failure || new Error('Missing response');
      return { success: Boolean(payload.success), status, message: payload.message };
    });
    const data = summarizeReceiptBulk(results, closing);
    const message = closing
      ? `Bulk close completed: ${data.closedCount} closed`
      : `Bulk reopen completed: ${data.reopenedCount} reopened`;
    return res.status(200).json({ success: true, message, data });
  } catch (error) {
    next(error);
  }
};

export const bulkCloseReceipts = createBulkReceiptHandler(closeReceipt, true);
export const bulkReopenReceipts = createBulkReceiptHandler(reopenReceipt);

/**
 * POST /api/receipts/:id/forward/:movementId/recall (or POST /api/receipts/:id/recall)
 * Pull back an unreceived receipt forward before the recipient accepts/opens it.
 */
export const recallReceiptForward = async (req, res, next) => {
  try {
    const { id, movementId } = req.params;
    const { remarks = '' } = req.body || {};

    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    }
    if (movementId && !isValidObjectId(movementId)) {
      return res.status(400).json({ success: false, message: 'Invalid movement id' });
    }

    const cleanRemarks = String(remarks || '').trim();
    if (!cleanRemarks) {
      return res.status(400).json({
        success: false,
        message: 'Remarks are required to recall a forwarded receipt',
      });
    }
    if (cleanRemarks.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Remarks cannot exceed 1000 characters',
      });
    }

    const receipt = await Receipt.findById(id);
    if (!receipt) {
      return res.status(404).json({ success: false, message: 'Receipt not found' });
    }
    if (receipt.status === 'closed') {
      return res.status(400).json({ success: false, message: 'Closed receipt cannot be recalled' });
    }

    const movementQuery = movementId
      ? ReceiptMovement.findOne({ _id: movementId, receiptId: receipt._id })
      : ReceiptMovement.findOne({ receiptId: receipt._id, status: 'sent' }).sort({ sentAt: -1 });
    const movement = await movementQuery;

    if (!movement) {
      return res.status(404).json({ success: false, message: 'Receipt forward movement not found' });
    }

    const userId = req.user.id || req.user._id;
    if (movement.fromUserId?.toString() !== userId?.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to recall this receipt forward',
      });
    }

    if (movement.status === 'received') {
      return res.status(400).json({
        success: false,
        message: 'Cannot recall a receipt that has already been received by the recipient',
      });
    }
    if (movement.status === 'recalled') {
      return res.status(400).json({
        success: false,
        message: 'Receipt forward has already been recalled',
      });
    }

    if (!isUnmockedOffline(ReceiptMovement, 'findOne') && movement.sentAt) {
      const newerMovement = await ReceiptMovement.findOne({
        receiptId: receipt._id,
        _id: { $ne: movement._id },
        sentAt: { $gt: movement.sentAt },
      });
      if (newerMovement && newerMovement._id?.toString() !== movement._id?.toString()) {
        return res.status(400).json({
          success: false,
          message: 'Cannot recall: a newer forward already exists for this receipt',
        });
      }
    }

    const recalledAt = new Date();
    movement.status = 'recalled';
    movement.recalledAt = recalledAt;
    movement.remarks = cleanRemarks;
    await movement.save();

    if (!isUnmockedOffline(ReceiptInboxItem, 'deleteMany')) {
      await ReceiptInboxItem.deleteMany({ movementId: movement._id }).catch(() => null);
    }

    if (!isUnmockedOffline(ReceiptInboxItem, 'findOneAndUpdate')) {
      await ReceiptInboxItem.findOneAndUpdate(
        {
          receiptId: receipt._id,
          recipientUserId: movement.fromUserId,
          deliveryType: 'TO',
          isRecalled: false,
          isArchived: true,
        },
        { $set: { isArchived: false, archivedAt: null } },
        { sort: { deliveredAt: -1 } }
      ).catch(() => null);
    }

    receipt.currentHolderId = movement.fromUserId;
    if (receipt.status !== 'attached') {
      let hasPriorMovement = false;
      if (!isUnmockedOffline(ReceiptMovement, 'findOne') && movement.sentAt) {
        const priorMovement = await ReceiptMovement.findOne({
          receiptId: receipt._id,
          _id: { $ne: movement._id },
          toUserId: movement.fromUserId,
          status: { $ne: 'recalled' },
          sentAt: { $lte: movement.sentAt },
        }).select('_id');
        hasPriorMovement = Boolean(priorMovement);
      } else if (receipt.createdBy?.toString() !== movement.fromUserId?.toString()) {
        hasPriorMovement = true;
      }
      receipt.status = hasPriorMovement ? 'inbox' : 'created';
    }
    await receipt.save();

    await recordReceiptLog({ receipt, user: req.user, action: 'RECEIPT_RECALLED', details: `Movement ${movement._id}`, req });

    const targetUsers = [
      movement.toUserId,
      ...(Array.isArray(movement.ccUsers) ? movement.ccUsers : []),
    ].filter(Boolean);

    if (targetUsers.length > 0 && !isUnmockedOffline(Notification, 'updateMany')) {
      await Notification.updateMany(
        {
          fileReferenceNumber: receipt.receiptNumber,
          targetUser: { $in: targetUsers },
          status: 'active',
        },
        { $set: { status: 'dismissed' } }
      ).catch((err) => {
        console.warn('Warning dismissing receipt forward notifications on recall:', err.message);
      });
    }

    let populatedMovement = movement;
    if (!isUnmockedOffline(ReceiptMovement, 'findById')) {
      const found = await ReceiptMovement.findById(movement._id)
        .populate('fromUserId', 'name email employeeId designation')
        .populate('toUserId', 'name email employeeId designation')
        .populate('ccUsers', 'name email employeeId designation');
      if (found) populatedMovement = found;
    }

    const responseData = receipt.toObject ? receipt.toObject() : { ...receipt };
    responseData.movement = populatedMovement;

    res.status(200).json({
      success: true,
      message: `Receipt '${receipt.receiptNumber}' forward recalled successfully`,
      data: responseData,
    });
  } catch (error) {
    next(error);
  }
};

export default {
  createReceipt,
  getReceipts,
  getForwardableReceiptOptions,
  forwardReceipt,
  recallReceiptForward,
  getReceiptMovements,
  createFileFromReceipt,
  closeReceipt,
  bulkCloseReceipts,
  bulkReopenReceipts,
  getAllReceiptLogs,
};

import mongoose from 'mongoose';
import { Receipt } from '../models/receipt.model.js';
import { ReceiptFile } from '../models/receipt.file.model.js';
import { ReceiptMovement } from '../models/receipt.movement.model.js';
import { Document } from '../models/document.model.js';
import { DocumentContact } from '../models/document.contact.model.js';
import { DocumentPermission } from '../models/document.permission.model.js';
import { Department } from '../models/department.model.js';
import { User } from '../models/user.model.js';
import { Notification } from '../models/notification.model.js';
import { recordDocumentLog } from '../utils/document.logger.js';
import { moveToDocumentFolder } from '../utils/file.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../utils/pagination.util.js';
import { isValidObjectId } from '../utils/validator.util.js';
import {
  generateNextReceiptNumber,
  generateNextFileNumber,
  generateNextCompNo,
  isUnmockedOffline,
  parseStringArray,
  parseAndValidateContactDetails,
  normalizePriority,
  VALID_PRIORITIES,
} from '../utils/document.util.js';

const toNotificationPriority = (p) =>
  ['routine', 'urgent', 'immediate'].includes(p) ? p : 'urgent';

const resolveCcUsers = async (rawCc, excludeUserId = null) => {
  const ccList = parseStringArray(rawCc).filter(
    (uid) => !excludeUserId || uid.toString() !== excludeUserId.toString()
  );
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

    let forwardTargetUser = null;
    const isGenerateAndSend = String(action || '').trim().toLowerCase() === 'generate_and_send';
    if (isGenerateAndSend) {
      if (!targetUserId || !isValidObjectId(targetUserId)) {
        return res.status(400).json({
          success: false,
          message: 'A valid targetUserId is required for generate_and_send',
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
    const userId = req.user.id || req.user._id;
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
      status: forwardTargetUser ? 'sent' : 'inbox',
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

const applyCommonReceiptFilters = (filter, { year, nature, mainCategory, status, search } = {}) => {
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
  if (status && ['inbox', 'sent', 'attached', 'closed'].includes(String(status).trim().toLowerCase())) {
    filter.status = String(status).trim().toLowerCase();
  }
  if (search && String(search).trim()) {
    const regex = new RegExp(String(search).trim(), 'i');
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [{ receiptNumber: regex }, { compNo: regex }, { subject: regex }, { number: regex }],
    });
  }
};

const fetchPopulatedReceipts = async (filter, { skip, pageSize, includeMinistry = false }) => {
  const query = Receipt.find(filter)
    .populate('departmentId', 'name code')
    .populate('createdBy', 'name email employeeId')
    .populate('currentHolderId', 'name email employeeId')
    .populate('attachedToFileId', 'fileNumber title')
    .populate('contactDetails')
    .populate('file');
  if (includeMinistry) {
    query.populate('ministryId', 'name code');
  }
  const [total, receipts] = await Promise.all([
    Receipt.countDocuments(filter),
    query.sort({ diaryDate: -1, createdAt: -1 }).skip(skip).limit(pageSize).lean(),
  ]);
  return { total, receipts };
};

/**
 * GET /api/receipts
 * Search & list receipts (scope: inbox | created | sent).
 */
export const listReceipts = async (req, res, next) => {
  try {
    const { scope, year, nature, mainCategory, status, search } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const userId = req.user.id || req.user._id;

    const cleanScope = scope !== undefined ? String(scope).trim().toLowerCase() : '';
    if (cleanScope && !['inbox', 'created', 'sent'].includes(cleanScope)) {
      return res.status(400).json({
        success: false,
        message: "Invalid scope. Allowed values: 'inbox', 'created', 'sent'",
      });
    }

    const filter = {};
    let ccReceiptIds = [];
    let inboxMovedIds = [];
    if (cleanScope === 'inbox' && !isUnmockedOffline(ReceiptMovement, 'distinct')) {
      [inboxMovedIds, ccReceiptIds] = await Promise.all([
        ReceiptMovement.distinct('receiptId', { toUserId: userId }),
        ReceiptMovement.distinct('receiptId', { ccUsers: userId }),
      ]);
    } else if (req.user.role === 'employee' && !isUnmockedOffline(ReceiptMovement, 'distinct')) {
      ccReceiptIds = await ReceiptMovement.distinct('receiptId', { ccUsers: userId });
    }

    if (cleanScope === 'inbox') {
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [
          { _id: { $in: inboxMovedIds }, currentHolderId: userId },
          ...(ccReceiptIds.length > 0 ? [{ _id: { $in: ccReceiptIds } }] : []),
        ],
      });
      filter.status = { $in: ['inbox', 'sent'] };
    } else if (cleanScope === 'created') {
      filter.$and = filter.$and || [];
      filter.$and.push({ createdBy: userId });
    } else if (cleanScope === 'sent') {
      const sentIds = isUnmockedOffline(ReceiptMovement, 'distinct')
        ? []
        : await ReceiptMovement.distinct('receiptId', { fromUserId: userId });
      filter.$and = filter.$and || [];
      filter.$and.push({ _id: { $in: sentIds } });
    }

    if (req.user.role === 'employee') {
      filter.$or = [
        { createdBy: userId },
        { currentHolderId: userId },
        ...(ccReceiptIds.length > 0 ? [{ _id: { $in: ccReceiptIds } }] : []),
      ];
    } else if (req.user.role === 'department_admin' && req.user.departmentId) {
      filter.$or = [
        { departmentId: req.user.departmentId },
        { currentHolderId: userId },
        { createdBy: userId },
      ];
    } else if (req.user.role === 'ministry_admin' && req.user.ministryId) {
      filter.$or = [
        { ministryId: req.user.ministryId },
        { currentHolderId: userId },
        { createdBy: userId },
      ];
    }

    applyCommonReceiptFilters(filter, { year, nature, mainCategory, status, search });

    const { total, receipts } = await fetchPopulatedReceipts(filter, { skip, pageSize });

    const ccIdSet = new Set(ccReceiptIds.map((rid) => rid.toString()));
    const annotated = receipts.map((r) => {
      const holderId = r.currentHolderId?._id || r.currentHolderId;
      const isMainHolder = holderId && holderId.toString() === userId.toString();
      const isCcCopy = !isMainHolder && r._id && ccIdSet.has(r._id.toString());
      return isCcCopy
        ? { ...r, isCcCopy: true, receiptRole: 'cc' }
        : { ...r, isCcCopy: false, receiptRole: 'main' };
    });

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: annotated }));
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/receipts/admin
 * Single admin endpoint for Super Admin, Ministry Admin, and Department Admin to list all receipts in their role scope.
 */
export const listAdminReceipts = async (req, res, next) => {
  try {
    const role = req.user?.role;
    if (!['super_admin', 'ministry_admin', 'department_admin'].includes(role)) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Only Super Admin, Ministry Admin, or Department Admin can access admin receipts',
      });
    }

    const { ministryId, departmentId } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const userId = req.user.id || req.user._id;
    const filter = {};

    if (role === 'super_admin') {
      if (ministryId) {
        if (!isValidObjectId(ministryId)) {
          return res.status(400).json({ success: false, message: 'Invalid ministryId format' });
        }
        filter.ministryId = ministryId;
      }
      if (departmentId) {
        if (!isValidObjectId(departmentId)) {
          return res.status(400).json({ success: false, message: 'Invalid departmentId format' });
        }
        filter.departmentId = departmentId;
      }
    } else if (role === 'ministry_admin') {
      if (!req.user.ministryId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Ministry Admin is not assigned to any ministry',
        });
      }
      const ministryDeptIds = isUnmockedOffline(Department, 'find')
        ? []
        : await Department.find({ ministryId: req.user.ministryId }).distinct('_id');

      if (departmentId) {
        if (!isValidObjectId(departmentId)) {
          return res.status(400).json({ success: false, message: 'Invalid departmentId format' });
        }
        if (
          ministryDeptIds.length > 0 &&
          !ministryDeptIds.some((id) => id.toString() === departmentId.toString())
        ) {
          return res.status(200).json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
        }
        filter.departmentId = departmentId;
      } else {
        filter.$or = [
          { ministryId: req.user.ministryId },
          ...(ministryDeptIds.length > 0 ? [{ departmentId: { $in: ministryDeptIds } }] : []),
        ];
      }
    } else if (role === 'department_admin') {
      if (!req.user.departmentId) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: Department Admin is not assigned to any department',
        });
      }
      filter.$or = [
        { departmentId: req.user.departmentId },
        { currentHolderId: userId },
        { createdBy: userId },
      ];
    }

    applyCommonReceiptFilters(filter, req.query);
    const { total, receipts } = await fetchPopulatedReceipts(filter, {
      skip,
      pageSize,
      includeMinistry: true,
    });

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: receipts }));
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/receipts/:id
 */
export const getReceiptById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid receipt id' });
    }

    const receipt = await Receipt.findById(id)
      .populate('departmentId', 'name code')
      .populate('createdBy', 'name email employeeId')
      .populate('currentHolderId', 'name email employeeId')
      .populate('attachedToFileId', 'fileNumber title subject')
      .populate('contactDetails')
      .populate('file')
      .populate({
        path: 'movements',
        options: { sort: { sentAt: -1 } },
        populate: [
          { path: 'fromUserId', select: 'name email employeeId' },
          { path: 'toUserId', select: 'name email employeeId' },
          { path: 'ccUsers', select: 'name email employeeId designation' },
        ],
      })
      .lean();

    if (!receipt) {
      return res.status(404).json({ success: false, message: 'Receipt not found' });
    }

    res.status(200).json({ success: true, data: receipt });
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

    const rawCc = cc !== undefined ? cc : ccUsers !== undefined ? ccUsers : ccUserIds;
    const ccResult = await resolveCcUsers(rawCc, targetUserId);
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

    const userId = req.user.id || req.user._id;
    const now = new Date();
    const cleanAction = String(action || '').trim();
    const parsedNotifyThrough = {
      email: Boolean(notifyThrough?.email),
      sms: Boolean(notifyThrough?.sms),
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

    receipt.currentHolderId = targetUser._id;
    if (receipt.status !== 'attached') {
      receipt.status = 'sent';
    }
    await receipt.save();

    const notifPriority = toNotificationPriority(chosenPriority);
    await Notification.create({
      title: `Receipt Forwarded: ${receipt.receiptNumber}`,
      message: `Receipt "${receipt.subject}" forwarded to you by ${req.user.name || req.user.email}.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`,
      fileReferenceNumber: receipt.receiptNumber,
      priority: notifPriority,
      broadcast: 'specific_user',
      targetUser: targetUser._id,
      targetEmployeeId: targetUser.employeeId || '',
      createdBy: userId,
      classification: 'Workflow Directive',
      status: 'active',
    }).catch((err) => console.warn('Warning creating forward receipt notification:', err.message));

    for (const ccUser of ccResult.users) {
      await Notification.create({
        title: `CC Receipt Forwarded: ${receipt.receiptNumber}`,
        message: `You were CC'd on receipt "${receipt.subject}" forwarded to ${targetUser.name} by ${req.user.name || req.user.email}.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`,
        fileReferenceNumber: receipt.receiptNumber,
        priority: notifPriority,
        broadcast: 'specific_user',
        targetUser: ccUser._id,
        targetEmployeeId: ccUser.employeeId || '',
        createdBy: userId,
        classification: 'Workflow Directive',
        status: 'active',
      }).catch((err) => console.warn('Warning creating CC receipt notification:', err.message));
    }

    const responseData = receipt.toObject ? receipt.toObject() : { ...receipt };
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

    const dept = await Department.findById(receipt.departmentId);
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
      const { _id, receiptId: _rid, createdAt, updatedAt, ...contactFields } = receiptContact;
      await DocumentContact.create({ documentId: doc._id, ...contactFields }).catch(() => null);
    }

    receipt.attachedToFileId = doc._id;
    receipt.attachedBy = userId;
    receipt.attachedOn = now;
    receipt.attachmentRemarks = String(remarks || 'File created from receipt').trim();
    receipt.status = 'attached';
    await receipt.save();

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

    receipt.status = 'closed';
    if (remarks) {
      receipt.remarks = String(remarks).trim();
    }
    await receipt.save();

    res.status(200).json({
      success: true,
      message: `Receipt '${receipt.receiptNumber}' closed successfully`,
      data: receipt,
    });
  } catch (error) {
    next(error);
  }
};

export default {
  createReceipt,
  listReceipts,
  getReceiptById,
  forwardReceipt,
  getReceiptMovements,
  createFileFromReceipt,
  closeReceipt,
};

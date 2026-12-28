import { buildDocumentActionFilter } from '../../utils/documents/document.action.filter.js';
import { canViewPart } from './document.part.controller.js';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { escapeRegex } from '../../utils/kms/kms.document.util.js';
import { Document } from '../../models/documents/document.model.js';
import { Department } from '../../models/organization/department.model.js';
import { DocumentLog } from '../../models/documents/document.log.model.js';
import { DocumentPermission } from '../../models/documents/document.permission.model.js';
import { DocumentForward } from '../../models/documents/document.forward.model.js';
import { DocumentSticky } from '../../models/documents/document.sticky.model.js';
import { DocumentNote } from '../../models/documents/document.note.model.js';
import { DocumentRemark } from '../../models/documents/document.remark.model.js';
import { DocumentFile } from '../../models/documents/document.file.model.js';
import { DocumentContact } from '../../models/documents/document.contact.model.js';
import { User } from '../../models/users/user.model.js';
import { Receipt } from '../../models/receipts/receipt.model.js';
import { DocumentReceipt } from '../../models/documents/document.receipt.model.js';
import { Notification } from '../../models/notifications/notification.model.js';
import { DOCUMENT_OPTIONS } from '../../config/document.options.js';
import { getDocumentFileCounts } from './document.file.controller.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { excludeParkedDocuments, parkingLogVisibility } from '../../utils/documents/document.parking.util.js';
import { sendDocumentForwardNotification } from '../../utils/shared/mail.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { moveToDocumentFolder, removeDocumentFolder } from '../../utils/shared/file.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import {
  generateNextCompNo,
  isUnmockedOffline,
  parseStringArray,
  parseAndValidateContactDetails,
  buildDocumentScopePipelineStages,
  PENDING_REVIEW_FILTER,
  buildUserForwardLookupStages,
  VALID_PRIORITIES,
  VALID_ACCESS_CONTROLS,
  VALID_FORWARD_ACTIONS,
  normalizePriority,
  normalizeForwardAction,
} from '../../utils/documents/document.util.js';

const toNotificationPriority = (p) =>
  ['routine', 'urgent', 'immediate'].includes(p) ? p : 'immediate';

const lockSentDocumentStickies = async (documentId) => {
  const lockedAt = new Date();
  if (!isUnmockedOffline(DocumentSticky, 'updateMany')) {
    await DocumentSticky.updateMany(
      { documentId, color: 'green', isLocked: { $ne: true } },
      { $set: { isLocked: true, lockedAt } }
    ).catch((err) => {
      console.warn('Warning locking green stickies on forward:', err.message);
    });
  }
  if (!isUnmockedOffline(DocumentNote, 'updateMany')) {
    await DocumentNote.updateMany(
      { documentId, isLocked: { $ne: true } },
      { $set: { isLocked: true, lockedAt } }
    ).catch((err) => {
      console.warn('Warning locking document notes on forward:', err.message);
    });
  }
};

const resolveForwardRecipient = async ({ targetUser = null, targetUserId = null, targetDepartmentId = null }) => {
  if (targetUser) {
    return targetUser;
  }
  if (targetUserId) {
    return User.findById(targetUserId).select('name email employeeId').lean();
  }
  if (targetDepartmentId) {
    return User.findOne({
      departmentId: targetDepartmentId,
      role: 'department_admin',
      isActive: true,
    })
      .select('name email employeeId')
      .lean();
  }
  return null;
};

const notifyForwardRecipients = async ({
  document,
  sender,
  recipientUser = null,
  recipientUserId = null,
  recipientEmpId = '',
  intimateTo = [],
  priority = 'routine',
  action = '',
  dueDate = null,
  remarks = '',
  notifyEmail = false,
  isReminder = false,
  resendCount = 0,
}) => {
  const cleanRemarks = String(remarks || '').trim();
  const notifPriority = toNotificationPriority(priority);
  const resolvedRecipientId = recipientUser?._id || recipientUser?.id || recipientUserId;
  const resolvedEmpId = recipientUser?.employeeId || recipientEmpId || '';
  const intimateIds = parseStringArray(intimateTo).filter((uid) => isValidObjectId(uid));

  const targets = new Map();
  if (resolvedRecipientId) {
    targets.set(resolvedRecipientId.toString(), { userId: resolvedRecipientId, empId: resolvedEmpId });
  }
  for (const uid of intimateIds) {
    if (!targets.has(uid.toString())) {
      targets.set(uid.toString(), { userId: uid, empId: '' });
    }
  }

  const senderId = sender.id || sender._id;
  const senderLabel = sender.name || sender.email;

  if (targets.size > 0) {
    const titlePrefix = isReminder ? 'File Forward Reminder' : 'File Forwarded';
    const message = isReminder
      ? `Document "${document.title}" was re-forwarded to you${resendCount ? ` (Attempt #${resendCount})` : ''} by ${senderLabel}.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`
      : `Document "${document.title}" has been forwarded to you by ${senderLabel}.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`;

    const notifPayloads = [];
    for (const { userId, empId } of targets.values()) {
      notifPayloads.push({
        title: `${titlePrefix}: ${document.fileNumber || document.title}`,
        message,
        fileReferenceNumber: document.fileNumber || '',
        fileReferenceId: document._id,
        priority: notifPriority,
        broadcast: 'specific_user',
        targetUser: userId,
        ...(empId ? { targetEmployeeId: empId } : {}),
        createdBy: senderId,
        classification: 'Workflow Directive',
        status: 'active',
      });
    }
    await Notification.insertMany(notifPayloads, { ordered: false });
  }

  if (notifyEmail) {
    let ccEmails = [];
    if (intimateIds.length > 0 && !isUnmockedOffline(User, 'find')) {
      const intimateUsers = await User.find({
        _id: { $in: intimateIds },
        isActive: true,
      })
        .select('email')
        .lean();
      ccEmails = intimateUsers.map((u) => u.email).filter(Boolean);
    }

    const toEmail = recipientUser?.email || ccEmails[0] || '';
    const extraCc = recipientUser?.email ? ccEmails : ccEmails.slice(1);
    if (toEmail) {
      await sendDocumentForwardNotification({
        toEmail,
        toName: recipientUser?.name || recipientUser?.email || 'Officer',
        ccEmails: extraCc,
        senderName: sender.employeeId ? `${senderLabel} (${sender.employeeId})` : senderLabel,
        fileNumber: document.fileNumber || document.title || '',
        subject: document.subject || document.title || '',
        priority,
        action,
        dueDate,
        remarks: cleanRemarks,
        isReminder,
      }).catch((err) => {
        console.warn('Warning sending document forward email notification:', err.message);
      });
    }
  }
};

const acceptForwardCustody = async ({
  document,
  forwardRecord,
  receiverUser,
  remarks = '',
  req,
}) => {
  const receiverId = receiverUser.id || receiverUser._id;

  if (!isUnmockedOffline(Document, 'findByIdAndUpdate')) {
    await Document.findByIdAndUpdate(document._id, { currentHolderId: receiverId }).catch(() => {});
  }

  // Grant DocumentPermission to recipient officer
  const permUserId = forwardRecord.targetUserId || receiverId;
  await DocumentPermission.findOneAndUpdate(
    { documentId: document._id, userId: permUserId },
    {
      $set: {
        documentId: document._id,
        userId: permUserId,
        departmentId: forwardRecord.targetDepartmentId || null,
        permissions: {
          canView: true,
          canRemark: true,
          canSuggestChange: true,
          canDownload: true,
        },
        grantedBy: forwardRecord.forwardedBy,
      },
    },
    { upsert: true, new: true }
  );

  // If allowedUsers were attached to the forward, grant them permissions now
  if (Array.isArray(forwardRecord.allowedUsers) && forwardRecord.allowedUsers.length > 0) {
    const permDocs = forwardRecord.allowedUsers.map((u) => ({
      documentId: document._id,
      userId: u.userId,
      departmentId: forwardRecord.targetDepartmentId || null,
      permissions: u.permissions || {
        canView: true,
        canRemark: true,
        canSuggestChange: true,
        canDownload: true,
      },
      grantedBy: forwardRecord.forwardedBy,
    }));
    await DocumentPermission.insertMany(permDocs, { ordered: false }).catch(() => {});
  }

  await recordDocumentLog({
    fileId: document._id,
    fileNumber: document.fileNumber || '',
    user: receiverUser,
    action: 'File Received',
    details: `Document received and custody accepted by ${receiverUser.name || receiverUser.email}${forwardRecord.isPhysicalFileReceived ? ' (Physical file received)' : ''}${remarks ? `. Remarks: ${remarks}` : ''}`,
    req,
  });
};

const autoReceivePendingForwardForViewer = async ({ documentId, document, user, req }) => {
  if (isUnmockedOffline(DocumentForward, 'findOneAndUpdate')) return;

  const currentUserId = user?.id || user?._id;
  if (!currentUserId || !isValidObjectId(currentUserId)) return;

  const userObjId = new mongoose.Types.ObjectId(currentUserId);
  const userDeptStr = user?.departmentId ? user.departmentId.toString() : null;
  const userDeptObjId =
    userDeptStr && isValidObjectId(userDeptStr) ? new mongoose.Types.ObjectId(userDeptStr) : null;

  const allowedDeptFwdAccess = user.isAuthorizedOfficer
    ? ['general', 'all_employees', 'restricted']
    : ['general', 'all_employees'];

  const receiverOrClauses = [{ targetUserId: userObjId }];
  if (userDeptObjId) {
    receiverOrClauses.push({
      targetDepartmentId: userDeptObjId,
      targetUserId: null,
      forwardedBy: { $ne: userObjId },
      ...(user.role === 'department_admin' ? {} : { accessControl: { $in: allowedDeptFwdAccess } }),
    });
  }

  const now = new Date();
  const receivedForward = await DocumentForward.findOneAndUpdate(
    {
      documentId: new mongoose.Types.ObjectId(documentId),
      status: { $in: ['sent', 'resend'] },
      isDeletedForDept: false,
      $or: receiverOrClauses,
    },
    {
      $set: {
        status: 'receive',
        receivedBy: userObjId,
        receivedTime: now,
      },
    },
    {
      new: true,
      sort: { sentAt: -1, createdAt: -1 },
    }
  );

  if (!receivedForward) return;

  await acceptForwardCustody({
    document: document || { _id: new mongoose.Types.ObjectId(documentId), fileNumber: '' },
    forwardRecord: receivedForward,
    receiverUser: user,
    req,
  });
};

const completeSenderInboxForwards = async ({ documentId, excludeForwardId, senderUser }) => {
  if (isUnmockedOffline(DocumentForward, 'updateMany')) return;

  const senderId = senderUser?.id || senderUser?._id;
  if (!senderId || !isValidObjectId(senderId)) return;

  const senderObjId = new mongoose.Types.ObjectId(senderId);
  const senderDeptStr = senderUser?.departmentId ? senderUser.departmentId.toString() : null;
  const senderDeptObjId =
    senderDeptStr && isValidObjectId(senderDeptStr) ? new mongoose.Types.ObjectId(senderDeptStr) : null;

  await DocumentForward.updateMany(
    {
      ...(excludeForwardId ? { _id: { $ne: excludeForwardId } } : {}),
      documentId,
      isDeletedForDept: false,
      isCompleted: { $ne: true },
      status: { $in: ['sent', 'resend', 'receive'] },
      $or: [
        { targetUserId: senderObjId },
        { receivedBy: senderObjId },
        ...(senderDeptObjId ? [{ targetDepartmentId: senderDeptObjId, targetUserId: null }] : []),
      ],
    },
    { $set: { isCompleted: true } }
  ).catch(() => {});
};

const resolveFileCreationContext = async ({
  req,
  departmentId,
  fileNumber,
  allowDefaultDeptForSuperAdmin = false,
}) => {
  let targetDeptId = departmentId;
  if (req.user.role === 'department_admin') {
    targetDeptId = req.user.departmentId;
  } else if (!targetDeptId && allowDefaultDeptForSuperAdmin) {
    targetDeptId = req.user.departmentId || null;
    if (!targetDeptId && req.user.role === 'super_admin' && !isUnmockedOffline(Department, 'findOne')) {
      const defaultDept = await Department.findOne().sort({ createdAt: 1 }).select('_id');
      if (defaultDept) {
        targetDeptId = defaultDept._id;
      }
    }
  }

  if (!targetDeptId || !isValidObjectId(targetDeptId)) {
    return {
      errorStatus: 400,
      errorMessage: 'A valid departmentId must be specified for this file',
    };
  }

  const dept = await Department.findById(targetDeptId);
  if (!dept) {
    return {
      errorStatus: 404,
      errorMessage: 'Target department does not exist',
    };
  }

  const finalFileNumber = String(fileNumber || '').trim().toUpperCase();
  if (!finalFileNumber) {
    return {
      errorStatus: 400,
      errorMessage: 'fileNumber is required',
    };
  }

  const existingFile = await Document.findOne({ fileNumber: finalFileNumber });
  if (existingFile) {
    return {
      errorStatus: 409,
      errorMessage: `A document with file number '${finalFileNumber}' already exists`,
    };
  }

  const finalCompNo = await generateNextCompNo(Document);
  return { dept, targetDeptId, finalFileNumber, finalCompNo };
};

const finalizeCreatedFile = async ({
  document,
  req,
  targetDeptId,
  parsedAllowedUsers = [],
  fallbackFileNumber = '',
}) => {
  const userId = req.user.id || req.user._id;
  const permissionDocs = [
    {
      documentId: document._id,
      userId,
      departmentId: targetDeptId,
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
    },
  ];

  if (parsedAllowedUsers.length > 0) {
    for (const u of parsedAllowedUsers) {
      if (u.userId && u.userId.toString() !== userId.toString()) {
        permissionDocs.push({
          documentId: document._id,
          userId: u.userId,
          departmentId: targetDeptId,
          permissions: {
            canView: u.permissions?.canView !== undefined ? Boolean(u.permissions.canView) : true,
            canRemark: u.permissions?.canRemark !== undefined ? Boolean(u.permissions.canRemark) : true,
            canSuggestChange: u.permissions?.canSuggestChange !== undefined ? Boolean(u.permissions.canSuggestChange) : true,
            canDownload: u.permissions?.canDownload !== undefined ? Boolean(u.permissions.canDownload) : true,
            canHighlightDocuments: u.permissions?.canHighlightDocuments !== undefined ? Boolean(u.permissions.canHighlightDocuments) : true,
            canUseStickyNotes: u.permissions?.canUseStickyNotes !== undefined ? Boolean(u.permissions.canUseStickyNotes) : true,
            canAddOfficialNoting: Boolean(u.permissions?.canAddOfficialNoting),
            canApproveNoting: Boolean(u.permissions?.canApproveNoting),
            canWithdrawFile: Boolean(u.permissions?.canWithdrawFile),
            canDeletePartial: Boolean(u.permissions?.canDeletePartial),
          },
          grantedBy: userId,
        });
      }
    }
  }

  await DocumentPermission.insertMany(permissionDocs, { ordered: false }).catch((err) => {
    console.warn('Some duplicate permission grants skipped:', err.message);
  });

  await recordDocumentLog({
    fileId: document._id,
    fileNumber: document.fileNumber || fallbackFileNumber || '',
    user: req.user,
    action: 'File Created',
    details: `Created electronic file ${document.fileNumber || document.title}: ${document.subject || ''}`,
    req,
  });
};

const isUncertainCreationWrite = (error) => Boolean(
  error?.writeConcernError ||
  error?.err ||
  error?.result?.getWriteConcernError?.() ||
  error?.hasErrorLabel?.('RetryableWriteError') ||
  (error instanceof mongoose.mongo.MongoError && ![11000, 121].includes(error.code))
);

const cleanupFailedDocumentCreation = async (creation) => {
  if (!creation || creation.documentCreated) return;

  const { documentId, movedPaths, filesAttempted } = creation;
  if (!movedPaths.length && !filesAttempted) return;

  try {
    if (creation.documentAttempted) {
      const existing = await Document.findById(documentId).select('_id').read('primary').lean();
      // A failed write may still commit after the primary read returns.
      if (existing || creation.documentWriteUncertain) {
        console.warn(`Retaining uploads for document ${documentId}: document write may have committed`);
        return;
      }
    }

    if (filesAttempted) {
      // A delayed attachment insert could still reference its uploaded file.
      if (creation.filesWriteUncertain) {
        console.warn(`Retaining uploads for document ${documentId}: attachment write outcome is uncertain`);
        return;
      }
      const result = await DocumentFile.deleteMany(
        { documentId },
        { writeConcern: { w: 'majority' } }
      );
      if (!result.acknowledged) throw new Error('DocumentFile cleanup was not acknowledged');
    }

    removeDocumentFolder(documentId);
  } catch (cleanupError) {
    console.warn(`Warning cleaning up failed document creation ${documentId}:`, cleanupError.message);
  }
};

/**
 * 1. Upload & Create Document
 * Admin / Super Admin
 */
export const createDocument = async (req, res, next) => {
  let creation;
  try {
    const uploadedFiles = [];
    if (req.files?.files && Array.isArray(req.files.files)) {
      uploadedFiles.push(...req.files.files);
    }
    if (req.files?.file && Array.isArray(req.files.file)) {
      uploadedFiles.push(...req.files.file);
    } else if (req.file) {
      uploadedFiles.push(req.file);
    }
    const logoFile = req.files?.logo?.[0];

    const {
      fileNumber,
      fileType,
      nature,
      title,
      fileTitle,
      subject,
      fileSubject,
      description,
      priority,
      filePriority,
      accessControl,
      targetAudience,
      registrationDate,
      fileDate,
      highlights,
      remarks,
      remark,
      openingRemarks,
      previousReferences,
      laterReferences,
      departmentId,
      allowedUsers,
      topHeadline,
      topSubHeadline,
      topOtherDetails,
      footerDetails,
      logoFileName,
      pageNumber,
      filePageNumber,
      language,
      mainCategory,
      main_category,
      subCategory,
      sub_category,
    } = req.body;

    const finalPageNumber = parseInt(pageNumber || filePageNumber || 1, 10) || 1;
    const finalSubject = (subject || fileSubject || description || title || fileTitle || '').trim();
    const finalTitle = (title || fileTitle || finalSubject).trim();
    const finalRegistrationDate = registrationDate || fileDate || new Date();

    if (!finalTitle || !finalSubject) {
      return res.status(400).json({
        success: false,
        message: 'File subject or description is required',
      });
    }

    // Validate priority
    const chosenPriority = normalizePriority(priority || filePriority || 'routine');
    if (!chosenPriority) {
      return res.status(400).json({
        success: false,
        message: `Invalid priority '${priority || filePriority}'. Allowed options: ${VALID_PRIORITIES.join(', ')}`,
      });
    }

    const chosenNature = String(nature || 'electronic').toLowerCase().trim();
    if (!['electronic', 'physical'].includes(chosenNature)) {
      return res.status(400).json({
        success: false,
        message: "Invalid nature. Allowed options: 'electronic', 'physical'",
      });
    }

    const chosenFileType = fileType !== undefined && String(fileType).trim() !== ''
      ? String(fileType).toLowerCase().trim()
      : 'sfs';
    if (!['non_sfs', 'sfs'].includes(chosenFileType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid fileType. Allowed options: 'non_sfs', 'sfs'",
      });
    }

    // Validate accessControl
    const chosenAccess = (accessControl || targetAudience || 'general').toLowerCase();
    if (!VALID_ACCESS_CONTROLS.includes(chosenAccess)) {
      return res.status(400).json({
        success: false,
        message: `Invalid accessControl '${chosenAccess}'. Allowed options: ${VALID_ACCESS_CONTROLS.join(', ')}`,
      });
    }

    const ctx = await resolveFileCreationContext({
      req,
      departmentId,
      fileNumber,
      allowDefaultDeptForSuperAdmin: true,
    });
    if (ctx.errorStatus) {
      return res.status(ctx.errorStatus).json({
        success: false,
        message: ctx.errorMessage,
      });
    }
    const { targetDeptId, finalFileNumber, finalCompNo } = ctx;

    // Parse highlights, references, and classification
    const parsedHighlights = parseStringArray(highlights);
    const parsedPreviousReferences = parseStringArray(previousReferences);
    const parsedLaterReferences = parseStringArray(laterReferences);
    const cleanLanguage = String(language || '').trim();
    const cleanMainCategory = String(mainCategory || main_category || '').trim();
    const cleanSubCategory = String(subCategory || sub_category || '').trim();

    // Parse allowedUsers if sent as string
    let parsedAllowedUsers = [];
    if (allowedUsers) {
      if (typeof allowedUsers === 'string') {
        try {
          parsedAllowedUsers = JSON.parse(allowedUsers);
        } catch {
          parsedAllowedUsers = [];
        }
      } else if (Array.isArray(allowedUsers)) {
        parsedAllowedUsers = allowedUsers;
      }
    }

    // Pre-generate document ObjectId to organize files in dedicated folders
    const docId = new mongoose.Types.ObjectId();
    creation = {
      documentId: docId,
      movedPaths: [],
      filesAttempted: false,
      filesWriteUncertain: false,
      documentAttempted: false,
      documentWriteUncertain: false,
      documentCreated: false,
    };

    // Organize uploaded file(s) in uploads/uploaded-files/<docId>/files/ and batch insert in DocumentFile
    let createdDocumentFiles = [];
    let totalDocPages = 0;
    const filePayloads = [];
    const uploadTime = new Date();
    const uploaderId = req.user.id || req.user._id;
    const fileSummaryText = (req.body.fileSummary || '').trim();

    for (let i = 0; i < uploadedFiles.length; i++) {
      const uFile = uploadedFiles[i];
      const moved = moveToDocumentFolder(uFile.path, docId, 'files');
      if (moved) creation.movedPaths.push(moved.destPath);
      const finalStoredFilename = moved ? moved.filename : uFile.filename;
      const finalFilePath = moved ? moved.destPath : uFile.path;
      const finalFileUrl = moved ? moved.fileUrl : `/uploads/${uFile.filename}`;
      const originalName = uFile.originalname || '';
      const mimeType = uFile.mimetype || '';
      const fileSize = uFile.size || 0;
      // Single file takes finalPageNumber; multiple files default to 1 page each unless specified
      const filePages = uploadedFiles.length === 1 ? finalPageNumber : 1;
      totalDocPages += filePages;

      filePayloads.push({
        documentId: docId,
        uploadUserId: uploaderId,
        uploadTime,
        originalName,
        storedFilename: finalStoredFilename,
        filePath: finalFilePath,
        fileUrl: finalFileUrl,
        mimeType,
        fileSize,
        pageNumber: filePages,
        fileSummary: fileSummaryText,
        status: 'approve',
        approvedBy: uploaderId,
        approvedAt: uploadTime,
      });
    }

    if (filePayloads.length > 0) {
      creation.filesAttempted = true;
      try {
        createdDocumentFiles = await DocumentFile.insertMany(filePayloads, { ordered: false });
      } catch (fileErr) {
        creation.filesWriteUncertain = isUncertainCreationWrite(fileErr);
        console.warn('Warning creating initial DocumentFile records:', fileErr.message);
        if (Array.isArray(fileErr.insertedDocs)) {
          createdDocumentFiles = fileErr.insertedDocs;
        }
      }
    }

    // Organize logo in uploads/uploaded-files/<docId>/logo/ if uploaded
    let logoUrl = '';
    let finalLogoFileName = (logoFileName || '').trim();
    let logoOriginalName = '';

    if (logoFile) {
      const movedLogo = moveToDocumentFolder(logoFile.path, docId, 'logo');
      if (movedLogo) creation.movedPaths.push(movedLogo.destPath);
      logoUrl = movedLogo ? movedLogo.fileUrl : `/uploads/${logoFile.filename}`;
      finalLogoFileName = movedLogo ? movedLogo.filename : logoFile.filename;
      logoOriginalName = logoFile.originalname;
    }

    // Create Main Document (Stays ultra-lightweight: ~1-2 KB, all file details kept in DocumentFile)
    const creatorId = req.user.id || req.user._id;
    const documentPayload = {
      _id: docId,
      fileNumber: finalFileNumber,
      compNo: finalCompNo,
      nature: chosenNature,
      fileType: chosenFileType,
      title: finalTitle,
      subject: finalSubject,
      priority: chosenPriority,
      accessControl: chosenAccess,
      registrationDate: new Date(finalRegistrationDate),
      highlights: parsedHighlights,
      openingRemarks: String(openingRemarks || remarks || remark || '').trim(),
      previousReferences: parsedPreviousReferences,
      laterReferences: parsedLaterReferences,
      language: cleanLanguage,
      mainCategory: cleanMainCategory,
      subCategory: cleanSubCategory,
      pageNumber: totalDocPages,
      logoFileName: finalLogoFileName,
      logoUrl,
      logoOriginalName,
      topHeadline: (topHeadline || '').trim(),
      topSubHeadline: (topSubHeadline || '').trim(),
      topOtherDetails: (topOtherDetails || '').trim(),
      footerDetails: (footerDetails || '').trim(),
      departmentId: targetDeptId,
      createdBy: creatorId,
      currentHolderId: creatorId,
    };

    let document;
    for (let attempt = 0; attempt < 5; attempt++) {
      creation.documentAttempted = true;
      try {
        document = await Document.create(documentPayload);
        creation.documentCreated = true;
        break;
      } catch (err) {
        creation.documentWriteUncertain ||= isUncertainCreationWrite(err);
        const isCompNoConflict =
          err?.code === 11000 && Boolean(err?.keyPattern?.compNo);
        if (!isCompNoConflict || attempt === 4) {
          throw err;
        }
        documentPayload.compNo = await generateNextCompNo(Document);
      }
    }

    await finalizeCreatedFile({
      document,
      req,
      targetDeptId,
      parsedAllowedUsers,
      fallbackFileNumber: fileNumber,
    });

    const responseData = document.toObject ? document.toObject() : { ...(document._doc || document) };
    responseData.files = createdDocumentFiles;

    res.status(201).json({
      success: true,
      message: 'Document uploaded and created successfully',
      data: responseData,
    });
  } catch (error) {
    await cleanupFailedDocumentCreation(creation);
    next(error);
  }
};


/**
 * 2. Search & List Documents
 * Filter by Department, Date, Subject, Accessor, Shelf, Alphabetical (A-Z)
 */
export const searchAndListDocuments = async (req, res, next) => {
  try {
    const {
      scope,
      status,
      departmentId,
      search,
      subject,
      priority,
      accessControl,
      nature,
      fileType,
      mainCategory,
      fileNumber,
      accessorId,
      dateFrom,
      dateTo,
      sortAlphabetical,
      includeWithdrawn,
    } = req.query;

    const cleanScope = scope !== undefined ? String(scope).trim().toLowerCase() : '';
    if (cleanScope && !['inbox', 'sent', 'created', 'closing'].includes(cleanScope)) {
      return res.status(400).json({
        success: false,
        message: "Invalid scope. Allowed values: 'inbox', 'sent', 'created', 'closing'",
      });
    }

    const cleanStatus = status !== undefined ? String(status).trim().toLowerCase() : '';
    const normalizedStatus = cleanStatus === 'under_review' ? 'pending' : cleanStatus;
    if (normalizedStatus && !['approved', 'rejected', 'pending'].includes(normalizedStatus)) {
      return res.status(400).json({
        success: false,
        message: "Invalid status. Allowed values: 'approved', 'rejected', 'pending', 'under_review', 'archived'",
      });
    }

    const query = {};

    // 1. Base status & scalar filters
    if (cleanScope === 'closing') {
      query.status =
        includeWithdrawn !== 'true'
          ? { $nin: ['withdrawn', 'archived'] }
          : { $ne: 'archived' };
    } else if (includeWithdrawn !== 'true') {
      query.status = { $ne: 'withdrawn' };
    }

    if (search || subject) {
      const searchTerm = search || subject;
      query.$or = [
        { title: { $regex: searchTerm, $options: 'i' } },
        { subject: { $regex: searchTerm, $options: 'i' } },
        { fileNumber: { $regex: searchTerm, $options: 'i' } },
      ];
    }

    if (fileNumber) {
      query.fileNumber = { $regex: fileNumber.trim(), $options: 'i' };
    }

    if (priority) {
      query.priority = priority.toLowerCase();
    }

    if (accessControl) {
      query.accessControl = accessControl.toLowerCase();
    }

    if (nature && ['electronic', 'physical'].includes(String(nature).trim().toLowerCase())) {
      query.nature = String(nature).trim().toLowerCase();
    }

    if (fileType && ['non_sfs', 'sfs'].includes(String(fileType).trim().toLowerCase())) {
      query.fileType = String(fileType).trim().toLowerCase();
    }

    if (mainCategory) {
      query.mainCategory = String(mainCategory).trim();
    }

    // Date range filter (Registration Date)
    if (dateFrom || dateTo) {
      query.registrationDate = {};
      if (dateFrom) query.registrationDate.$gte = new Date(dateFrom);
      if (dateTo) query.registrationDate.$lte = new Date(dateTo);
    }

    // Role, e-Office scope & accessor scoping via single-roundtrip $lookup stages
    const scopeStages = buildDocumentScopePipelineStages({
      user: req.user,
      baseMatch: query,
      departmentId,
      scope: cleanScope,
      accessorId,
      includeMinistryAdmin: true,
      includeCurrentHolder: true,
      employeeOwnScopeOnly: true,
    });

    // Sorting
    let sortOptions = { registrationDate: -1, createdAt: -1 };
    if (sortAlphabetical === 'true' || sortAlphabetical === 'asc') {
      sortOptions = { title: 1 };
    } else if (sortAlphabetical === 'desc') {
      sortOptions = { title: -1 };
    }

    // Pagination
    const { page, pageSize, skip } = getPaginationParams(req.query);
    const userId = req.user?.id || req.user?._id;
    const userObjId = isValidObjectId(userId) ? new mongoose.Types.ObjectId(userId) : userId;
    const isAdminRole = ['super_admin', 'ministry_admin', 'department_admin'].includes(req.user?.role);
    const createdByLookupStages = isAdminRole
      ? [
          {
            $lookup: {
              from: 'users',
              localField: 'createdBy',
              foreignField: '_id',
              as: 'createdBy',
              pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
            },
          },
          { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },
        ]
      : [];

    const departmentLookupStages = [
      {
        $lookup: {
          from: 'departments',
          localField: 'departmentId',
          foreignField: '_id',
          as: 'department',
          pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
        },
      },
      { $unwind: { path: '$department', preserveNullAndEmptyArrays: true } },
    ];

    const userDeptId = req.user?.departmentId;
    const userDeptObjId = isValidObjectId(userDeptId) ? new mongoose.Types.ObjectId(userDeptId) : userDeptId;

    const isDecisionStatus = normalizedStatus === 'approved' || normalizedStatus === 'rejected';
    const reviewUserLookupStages = isDecisionStatus
      ? [
          { $unwind: { path: '$_userReviewFilterFwd', preserveNullAndEmptyArrays: true } },
          {
            $lookup: {
              from: 'users',
              localField: '_userReviewFilterFwd.reviewedBy',
              foreignField: '_id',
              pipeline: [{ $project: { _id: 1, name: 1, employeeId: 1 } }],
              as: '_reviewedByUser',
            },
          },
          { $unwind: { path: '$_reviewedByUser', preserveNullAndEmptyArrays: true } },
        ]
      : [];
    const reviewDecisionProjection =
      normalizedStatus === 'approved'
        ? {
            approvedAt: '$_userReviewFilterFwd.reviewedAt',
            approvedBy: '$_reviewedByUser',
            sendAT: '$_userReviewFilterFwd.sentAt',
          }
        : normalizedStatus === 'rejected'
        ? {
            rejectedAt: '$_userReviewFilterFwd.reviewedAt',
            rejectedBy: '$_reviewedByUser',
            sendAT: '$_userReviewFilterFwd.sentAt',
          }
        : {};

    if (cleanScope === 'sent') {
      const sentMatch = {
        forwardedBy: userObjId,
        status: { $in: ['sent', 'resend', 'receive'] },
        isDeletedForDept: false,
        ...(normalizedStatus === 'pending'
          ? PENDING_REVIEW_FILTER
          : normalizedStatus
          ? { reviewStatus: normalizedStatus }
          : {}),
      };
      const sentSort =
        sortAlphabetical === 'true' || sortAlphabetical === 'asc'
          ? { '_doc.title': 1, sentAt: -1 }
          : sortAlphabetical === 'desc'
          ? { '_doc.title': -1, sentAt: -1 }
          : { sentAt: -1, createdAt: -1 };

      const [sentResult] = await DocumentForward.aggregate([
        { $match: sentMatch },
        {
          $lookup: {
            from: 'documents',
            let: { docId: '$documentId' },
            pipeline: [
              { $match: { $expr: { $eq: ['$_id', '$$docId'] }, ...query } },
              {
                $project: {
                  _id: 1,
                  compNo: 1,
                  fileNumber: 1,
                  title: 1,
                  subject: 1,
                  mainCategory: 1,
                  subCategory: 1,
                  departmentId: 1,
                  createdAt: 1,
                  createdBy: 1,
                },
              },
            ],
            as: '_doc',
          },
        },
        { $unwind: '$_doc' },
        {
          $facet: {
            totalCount: [{ $count: 'total' }],
            paginatedData: [
              { $sort: sentSort },
              { $skip: skip },
              { $limit: pageSize },
              {
                $lookup: {
                  from: 'users',
                  localField: 'targetUserId',
                  foreignField: '_id',
                  pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
                  as: '_targetUser',
                },
              },
              { $unwind: { path: '$_targetUser', preserveNullAndEmptyArrays: true } },
              {
                $lookup: {
                  from: 'departments',
                  localField: 'targetDepartmentId',
                  foreignField: '_id',
                  pipeline: [{ $project: { _id: 0, name: 1 } }],
                  as: '_targetDept',
                },
              },
              { $unwind: { path: '$_targetDept', preserveNullAndEmptyArrays: true } },
              {
                $lookup: {
                  from: 'departments',
                  localField: '_doc.departmentId',
                  foreignField: '_id',
                  pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
                  as: '_docDepartment',
                },
              },
              { $unwind: { path: '$_docDepartment', preserveNullAndEmptyArrays: true } },
              ...(isAdminRole
                ? [
                    {
                      $lookup: {
                        from: 'users',
                        localField: '_doc.createdBy',
                        foreignField: '_id',
                        pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
                        as: '_docCreatedBy',
                      },
                    },
                    { $unwind: { path: '$_docCreatedBy', preserveNullAndEmptyArrays: true } },
                  ]
                : []),
              ...(isDecisionStatus
                ? [
                    {
                      $lookup: {
                        from: 'users',
                        localField: 'reviewedBy',
                        foreignField: '_id',
                        pipeline: [{ $project: { _id: 1, name: 1, employeeId: 1 } }],
                        as: '_reviewedByUser',
                      },
                    },
                    { $unwind: { path: '$_reviewedByUser', preserveNullAndEmptyArrays: true } },
                  ]
                : []),
              {
                $project: {
                  _id: '$_doc._id',
                  compNo: '$_doc.compNo',
                  fileNumber: '$_doc.fileNumber',
                  subject: '$_doc.subject',
                  mainCategory: '$_doc.mainCategory',
                  subCategory: '$_doc.subCategory',
                  department: '$_docDepartment',
                  createdAt: '$_doc.createdAt',
                  ...(isAdminRole ? { createdBy: '$_docCreatedBy' } : {}),
                  sendTo: {
                    _id: '$_targetUser._id',
                    name: '$_targetUser.name',
                    departmentName: '$_targetDept.name',
                    designation: '$_targetUser.designation',
                  },
                  sendAT: '$sentAt',
                  dueDate: '$dueDate',
                  isReceived: { $eq: ['$status', 'receive'] },
                  ...(normalizedStatus === 'approved'
                    ? { approvedAt: '$reviewedAt', approvedBy: '$_reviewedByUser' }
                    : normalizedStatus === 'rejected'
                    ? { rejectedAt: '$reviewedAt', rejectedBy: '$_reviewedByUser' }
                    : {}),
                },
              },
            ],
          },
        },
      ]);

      return res.status(200).json(
        formatPaginatedResponse({
          total: sentResult?.totalCount?.[0]?.total || 0,
          page,
          pageSize,
          data: sentResult?.paginatedData || [],
        })
      );
    }

    let paginatedDataStages;
    if (cleanScope === 'created') {
      paginatedDataStages = [
        { $sort: sortOptions },
        { $skip: skip },
        { $limit: pageSize },
        ...departmentLookupStages,
        ...createdByLookupStages,
        ...reviewUserLookupStages,
        {
          $project: {
            _id: 1,
            compNo: 1,
            fileNumber: 1,
            subject: 1,
            mainCategory: 1,
            subCategory: 1,
            department: 1,
            createdAt: 1,
            ...(isAdminRole ? { createdBy: 1 } : {}),
            ...reviewDecisionProjection,
          },
        },
      ];
    } else if (cleanScope === 'closing') {
      paginatedDataStages = [
        { $sort: sortOptions },
        { $skip: skip },
        { $limit: pageSize },
        {
          $lookup: {
            from: 'documentforwards',
            let: { docId: '$_id' },
            pipeline: [
              { $match: { $expr: { $eq: ['$documentId', '$$docId'] } } },
              { $sort: { updatedAt: -1 } },
              { $limit: 1 },
              { $project: { _id: 0, updatedAt: 1 } },
            ],
            as: '_lastForward',
          },
        },
        { $unwind: { path: '$_lastForward', preserveNullAndEmptyArrays: true } },
        ...departmentLookupStages,
        {
          $lookup: {
            from: 'users',
            localField: 'createdBy',
            foreignField: '_id',
            as: 'createdBy',
            pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
          },
        },
        { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },
        {
          $project: {
            _id: 1,
            nature: 1,
            compNo: 1,
            fileNumber: 1,
            subject: 1,
            department: 1,
            lastMovement: { $ifNull: ['$_lastForward.updatedAt', '$updatedAt'] },
            createdBy: 1,
            createdAt: 1,
          },
        },
      ];
    } else if (cleanScope === 'inbox') {
      const inboxFwdMatch = {
        $expr: { $eq: ['$documentId', '$$docId'] },
        status: { $in: ['sent', 'resend', 'receive'] },
        isDeletedForDept: false,
        isCompleted: { $ne: true },
        $or: [
          { targetUserId: userObjId },
          { receivedBy: userObjId },
          ...(userDeptObjId ? [{ targetDepartmentId: userDeptObjId, targetUserId: null }] : []),
        ],
      };

      paginatedDataStages = [
        { $sort: sortOptions },
        { $skip: skip },
        { $limit: pageSize },
        {
          $lookup: {
            from: 'documentforwards',
            let: { docId: '$_id' },
            pipeline: [
              { $match: inboxFwdMatch },
              { $sort: { sentAt: -1 } },
              { $limit: 1 },
              {
                $lookup: {
                  from: 'users',
                  localField: 'targetUserId',
                  foreignField: '_id',
                  pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
                  as: 'targetUser',
                },
              },
              { $unwind: { path: '$targetUser', preserveNullAndEmptyArrays: true } },
              {
                $lookup: {
                  from: 'departments',
                  localField: 'targetDepartmentId',
                  foreignField: '_id',
                  pipeline: [{ $project: { _id: 0, name: 1 } }],
                  as: 'targetDept',
                },
              },
              { $unwind: { path: '$targetDept', preserveNullAndEmptyArrays: true } },
              {
                $project: {
                  _id: 0,
                  sentAt: 1,
                  dueDate: 1,
                  status: 1,
                  receivedTime: 1,
                  targetUser: 1,
                  targetDept: 1,
                },
              },
            ],
            as: '_latestFwd',
          },
        },
        { $unwind: { path: '$_latestFwd', preserveNullAndEmptyArrays: true } },
        ...departmentLookupStages,
        ...createdByLookupStages,
        ...reviewUserLookupStages,
        {
          $project: {
            _id: 1,
            compNo: 1,
            fileNumber: 1,
            subject: 1,
            mainCategory: 1,
            subCategory: 1,
            department: 1,
            createdAt: 1,
            ...(isAdminRole ? { createdBy: 1 } : {}),
            sendTo: {
              _id: '$_latestFwd.targetUser._id',
              name: '$_latestFwd.targetUser.name',
              departmentName: '$_latestFwd.targetDept.name',
              designation: '$_latestFwd.targetUser.designation',
            },
            sendAT: '$_latestFwd.sentAt',
            dueDate: '$_latestFwd.dueDate',
            receivedAt: '$_latestFwd.receivedTime',
            openingRemarks: 1,
            ...reviewDecisionProjection,
          },
        },
      ];
    } else {
      paginatedDataStages = [
        { $sort: sortOptions },
        { $skip: skip },
        { $limit: pageSize },
        {
          $lookup: {
            from: 'departments',
            localField: 'departmentId',
            foreignField: '_id',
            as: 'departmentId',
            pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
          },
        },
        { $unwind: { path: '$departmentId', preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: 'users',
            localField: 'createdBy',
            foreignField: '_id',
            as: 'createdBy',
            pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
          },
        },
        { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },
        {
          $lookup: {
            from: 'users',
            localField: 'currentHolderId',
            foreignField: '_id',
            as: 'currentHolderId',
            pipeline: [{ $project: { _id: 1, name: 1, email: 1, employeeId: 1 } }],
          },
        },
        { $unwind: { path: '$currentHolderId', preserveNullAndEmptyArrays: true } },
        ...reviewUserLookupStages,
        {
          $addFields: {
            fileTitle: '$title',
            fileSubject: '$subject',
            filePriority: '$priority',
            fileDate: '$registrationDate',
            targetAudience: '$accessControl',
            ...reviewDecisionProjection,
          },
        },
        {
          $project: {
            __v: 0,
            notings: 0,
            _ministryDept: 0,
            _roleFwd: 0,
            _rolePerm: 0,
            _scopeInbox: 0,
            _scopeSent: 0,
            _accessorPerm: 0,
            _userReviewFilterFwd: 0,
            _reviewedByUser: 0,
          },
        },
      ];
    }

    const reviewFilterStages = normalizedStatus
      ? buildUserForwardLookupStages({
          userObjId,
          statuses: normalizedStatus === 'pending' ? ['sent', 'resend', 'receive'] : ['receive'],
          reviewFilter:
            normalizedStatus === 'pending'
              ? PENDING_REVIEW_FILTER
              : { reviewStatus: normalizedStatus },
          as: '_userReviewFilterFwd',
          ...(isDecisionStatus
            ? {
                projectFields: { _id: 1, sentAt: 1, reviewedAt: 1, reviewedBy: 1 },
                sortStage: { $sort: { reviewedAt: -1, forwardedAt: -1 } },
              }
            : {}),
        })
      : [];

    // Optimized Single-Roundtrip Aggregation Pipeline with $lookup scoping & $facet
    const [result] = await Document.aggregate([
      ...scopeStages,
      ...(cleanScope === 'inbox' ? excludeParkedDocuments(userObjId) : []),
      ...reviewFilterStages,
      {
        $facet: {
          totalCount: [{ $count: 'total' }],
          paginatedData: paginatedDataStages,
        },
      },
    ]);

    const total = result?.totalCount?.[0]?.total || 0;
    const documents = result?.paginatedData || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: documents,
      })
    );
  } catch (error) {
    next(error);
  }
};


/**
 * 3. Get Document Details
 */
export const getDocumentById = async (req, res, next) => {
  try {
    const { id } = req.params;

    if (!isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const currentUserId = req.user.id || req.user._id;

    // Auto-mark forwarded document as received when opened by the intended receiver
    await autoReceivePendingForwardForViewer({
      documentId: id,
      document: req.document,
      user: req.user,
      req,
    });

    // Single-roundtrip aggregation pipeline: replaces 15 separate queries with 1 database operation
    const [document] = await Document.aggregate([
      {
        $match: { _id: new mongoose.Types.ObjectId(id) },
      },

      // 1. Join Department
      {
        $lookup: {
          from: 'departments',
          localField: 'departmentId',
          foreignField: '_id',
          as: 'departmentId',
          pipeline: [{ $project: { _id: 1, name: 1, code: 1, description: 1 } }],
        },
      },
      { $unwind: { path: '$departmentId', preserveNullAndEmptyArrays: true } },

      // 2. Join CreatedBy User
      {
        $lookup: {
          from: 'users',
          localField: 'createdBy',
          foreignField: '_id',
          as: 'createdBy',
          pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
        },
      },
      { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },

      // 3. Join Forwarded Departments
      {
        $lookup: {
          from: 'documentforwards',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$documentId', '$$docId'] },
                    { $eq: ['$isDeletedForDept', false] },
                  ],
                },
              },
            },
            {
              $lookup: {
                from: 'departments',
                localField: 'targetDepartmentId',
                foreignField: '_id',
                as: 'targetDepartmentId',
                pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
              },
            },
            { $unwind: { path: '$targetDepartmentId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'departments',
                localField: 'fromDepartmentId',
                foreignField: '_id',
                as: 'fromDepartmentId',
                pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
              },
            },
            { $unwind: { path: '$fromDepartmentId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'forwardedBy',
                foreignField: '_id',
                as: 'forwardedBy',
                pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$forwardedBy', preserveNullAndEmptyArrays: true } },
          ],
          as: 'forwardedDepartments',
        },
      },

      // 4. Join Collaborative Sticky Notes
      {
        $lookup: {
          from: 'documentstickies',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$documentId', '$$docId'] } } },
            { $sort: { createdAt: -1 } },
            {
              $lookup: {
                from: 'users',
                localField: 'userId',
                foreignField: '_id',
                as: 'userId',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, role: 1, departmentId: 1 } }],
              },
            },
            { $unwind: { path: '$userId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'createdBy',
                foreignField: '_id',
                as: 'createdBy',
                pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'currentHolderId',
                foreignField: '_id',
                as: 'currentHolderId',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, employeeId: 1 } }],
              },
            },
            { $unwind: { path: '$currentHolderId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'approvedBy',
                foreignField: '_id',
                as: 'approvedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, role: 1 } }],
              },
            },
            { $unwind: { path: '$approvedBy', preserveNullAndEmptyArrays: true } },
          ],
          as: 'stickies',
        },
      },

      // 5. Join Digital Signatures
      {
        $lookup: {
          from: 'documentsignatures',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$documentId', '$$docId'] } } },
            { $sort: { createdAt: -1 } },
            {
              $lookup: {
                from: 'users',
                localField: 'userId',
                foreignField: '_id',
                as: 'userId',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1, employeeId: 1, departmentId: 1 } }],
              },
            },
            { $unwind: { path: '$userId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'approvedBy',
                foreignField: '_id',
                as: 'approvedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$approvedBy', preserveNullAndEmptyArrays: true } },
          ],
          as: 'signatures',
        },
      },

      // 6. Join Document Remarks
      {
        $lookup: {
          from: 'documentremarks',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$documentId', '$$docId'] } } },
            { $sort: { createdAt: -1 } },
            {
              $lookup: {
                from: 'users',
                localField: 'userId',
                foreignField: '_id',
                as: 'userId',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1, employeeId: 1, departmentId: 1 } }],
              },
            },
            { $unwind: { path: '$userId', preserveNullAndEmptyArrays: true } },
          ],
          as: 'remarks',
        },
      },

      // 7. Join Attached Files
      {
        $lookup: {
          from: 'documentfiles',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$documentId', '$$docId'] } } },
            { $sort: { pageNumber: 1, createdAt: -1 } },
            {
              $lookup: {
                from: 'users',
                localField: 'uploadUserId',
                foreignField: '_id',
                as: 'uploadUserId',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1, employeeId: 1, departmentId: 1 } }],
              },
            },
            { $unwind: { path: '$uploadUserId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'approvedBy',
                foreignField: '_id',
                as: 'approvedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$approvedBy', preserveNullAndEmptyArrays: true } },
          ],
          as: 'files',
        },
      },

      // 8. Join Personal Virtual Stickies for Requesting User (Pinned first, then latest date)
      {
        $lookup: {
          from: 'virtualstickynotes',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$documentId', '$$docId'] },
                    { $eq: ['$userId', new mongoose.Types.ObjectId(currentUserId)] },
                  ],
                },
              },
            },
            { $sort: { isPinned: -1, createdAt: -1 } },
          ],
          as: 'userVirtualStickies',
        },
      },

      // 8.5 Join Attached Contact Details (1-to-1 via documentId)
      {
        $lookup: {
          from: 'documentcontacts',
          localField: '_id',
          foreignField: 'documentId',
          pipeline: [{ $project: { __v: 0 } }],
          as: 'contactDetails',
        },
      },
      { $unwind: { path: '$contactDetails', preserveNullAndEmptyArrays: true } },

      // 8.6 Join Attached Receipts (Table of Correspondences)
      {
        $lookup: {
          from: 'receipts',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$attachedToFileId', '$$docId'] } } },
            { $sort: { attachedOn: -1, createdAt: -1 } },
            {
              $lookup: {
                from: 'users',
                localField: 'attachedBy',
                foreignField: '_id',
                as: 'attachedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$attachedBy', preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 1,
                receiptNumber: 1,
                compNo: 1,
                nature: 1,
                subject: 1,
                markedAs: 1,
                attachedBy: 1,
                attachedOn: 1,
                attachmentRemarks: 1,
                letterDate: 1,
                receivedDate: 1,
                pageNumber: 1,
                fileUrl: 1,
                status: 1,
              },
            },
          ],
          as: 'correspondences',
        },
      },

      // 8.7 Join Dedicated Receipt Number Attachments (DocumentReceipt)
      {
        $lookup: {
          from: 'documentreceipts',
          let: { docId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$documentId', '$$docId'] },
                    { $eq: ['$status', 'attached'] },
                  ],
                },
              },
            },
            { $sort: { attachedOn: -1, createdAt: -1 } },
            {
              $lookup: {
                from: 'users',
                localField: 'attachedBy',
                foreignField: '_id',
                as: 'attachedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$attachedBy', preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 1,
                receiptId: 1,
                receiptNumber: 1,
                remark: 1,
                markedAs: 1,
                attachedBy: 1,
                attachedOn: 1,
                status: 1,
              },
            },
          ],
          as: 'attachedReceipts',
        },
      },

      // 9. Add Virtual Aliases & clean ID for full backward compatibility
      {
        $addFields: {
          fileTitle: '$title',
          fileSubject: '$subject',
          filePriority: '$priority',
          fileDate: '$registrationDate',
          targetAudience: '$accessControl',
          contactDetails: { $ifNull: ['$contactDetails', null] },
          pageNumber: {
            $cond: {
              if: { $gt: [{ $size: '$files' }, 0] },
              then: { $sum: '$files.pageNumber' },
              else: { $ifNull: ['$pageNumber', 0] },
            },
          },
        },
      },
      {
        $project: {
          __v: 0,
          notings: 0,
        },
      },
    ]);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    if (!document.parentDocumentId && document.documentKind !== 'part') {
      const linked = await Document.find({ parentDocumentId: id, documentKind: 'part' })
        .select('_id fileNumber compNo partNumber title status registrationDate createdAt')
        .sort({ partNumber: 1 }).lean();
      document.parts = [];
      for (const part of linked) if (await canViewPart(req, part._id)) document.parts.push(part);
      const volumes = await Document.find({ parentDocumentId: id, documentKind: 'volume' })
        .select('_id fileNumber compNo volumeNumber title status registrationDate createdAt')
        .sort({ volumeNumber: 1 }).lean();
      const visibleVolumes = [];
      for (const volume of volumes) if (await canViewPart(req, volume._id)) visibleVolumes.push(volume);
      if (visibleVolumes.length) document.volumes = visibleVolumes;
    }

    res.status(200).json({
      success: true,
      userPermission: req.userPermission,
      data: document,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 4. Update Access Control & Target Audience
 * Admin / Super Admin
 */
export const updatePermissions = async (req, res, next) => {
  try {
    const { targetAudience, allowedUsers } = req.body;
    const document = req.document;

    const isSuperAdmin = req.user.role === 'super_admin';
    const isOriginAdmin =
      req.user.role === 'department_admin' &&
      req.user.departmentId?.toString() === document.departmentId.toString();
    const isMinistryAdmin =
      req.user.role === 'ministry_admin' && req.userPermission?.isMinistryAdmin;

    if (!isSuperAdmin && !isOriginAdmin && !isMinistryAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only Super Admin, Ministry Admin, or Originating Department Admin can update main permissions',
      });
    }

    if (targetAudience) document.targetAudience = targetAudience;
    await document.save();

    // If allowedUsers list is provided, bulk upsert into DocumentPermission
    if (allowedUsers && Array.isArray(allowedUsers)) {
      const bulkOps = allowedUsers.map((u) => ({
        updateOne: {
          filter: { documentId: document._id, userId: u.userId },
          update: {
            $set: {
              permissions: u.permissions || {
                canView: true,
                canRemark: true,
                canSuggestChange: true,
                canDownload: true,
              },
              departmentId: document.departmentId,
              grantedBy: req.user.id,
              grantedAt: new Date(),
            },
          },
          upsert: true,
        },
      }));

      if (bulkOps.length > 0) {
        await DocumentPermission.bulkWrite(bulkOps);
      }
    }

    await recordDocumentLog({
      documentId: document._id,
      user: req.user,
      action: 'UPDATE_PERMISSIONS',
      description: `Access control permissions updated by ${req.user.name || req.user.email}`,
      details: { targetAudience, updatedUsersCount: allowedUsers?.length || 0 },
    });

    res.status(200).json({
      success: true,
      message: 'Document permissions updated successfully',
      data: document,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 5. List Permissions for a Document (Paginated, handles 500 - 2,000+ users easily)
 */
export const listDocumentPermissions = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { page, pageSize, skip } = getPaginationParams(req.query);

    const matchDocId = isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : id;

    // Single-roundtrip aggregation pipeline with $facet & $lookup
    const [result] = await DocumentPermission.aggregate([
      { $match: { documentId: matchDocId } },
      {
        $facet: {
          totalCount: [{ $count: 'total' }],
          paginatedData: [
            { $sort: { createdAt: -1 } },
            { $skip: skip },
            { $limit: pageSize },
            {
              $lookup: {
                from: 'users',
                localField: 'userId',
                foreignField: '_id',
                as: 'userId',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, role: 1, departmentId: 1 } }],
              },
            },
            { $unwind: { path: '$userId', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'grantedBy',
                foreignField: '_id',
                as: 'grantedBy',
                pipeline: [{ $project: { _id: 1, name: 1, designation: 1 } }],
              },
            },
            { $unwind: { path: '$grantedBy', preserveNullAndEmptyArrays: true } },
            {
              $addFields: {
              },
            },
            {
              $project: {
                __v: 0,
              },
            },
          ],
        },
      },
    ]);

    const total = result?.totalCount?.[0]?.total || 0;
    const permissions = result?.paginatedData || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: permissions,
      })
    );
  } catch (error) {
    next(error);
  }
};


/**
 * 6. Bulk Grant Document Permissions to Specific Users
 */
export const grantDocumentPermissions = async (req, res, next) => {
  try {
    const { allowedUsers } = req.body;

    if (!allowedUsers || !Array.isArray(allowedUsers) || allowedUsers.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'allowedUsers array is required with at least one user',
      });
    }

    const invalidUser = allowedUsers.find((u) => !isValidObjectId(u.userId));
    if (invalidUser) {
      return res.status(400).json({
        success: false,
        message: `Invalid userId format: ${invalidUser.userId}`,
      });
    }

    const document = req.document;

    const bulkOps = allowedUsers.map((u) => ({
      updateOne: {
        filter: { documentId: document._id, userId: u.userId },
        update: {
          $set: {
            permissions: u.permissions || {
              canView: true,
              canRemark: true,
              canSuggestChange: true,
              canDownload: true,
            },
            departmentId: document.departmentId,
            grantedBy: req.user.id,
            grantedAt: new Date(),
          },
        },
        upsert: true,
      },
    }));

    await DocumentPermission.bulkWrite(bulkOps);

    await recordDocumentLog({
      documentId: document._id,
      user: req.user,
      action: 'UPDATE_PERMISSIONS',
      description: `Permissions granted to ${allowedUsers.length} user(s) by ${req.user.name || req.user.email}`,
      details: { grantedCount: allowedUsers.length },
    });

    res.status(200).json({
      success: true,
      message: `Permissions successfully granted to ${allowedUsers.length} user(s)`,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 7. Revoke Document Permission for a Specific User
 */
export const revokeDocumentPermission = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const document = req.document;

    const deleted = await DocumentPermission.findOneAndDelete({
      documentId: document._id,
      userId,
    });

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Permission record not found for this user',
      });
    }

    await recordDocumentLog({
      documentId: document._id,
      user: req.user,
      action: 'UPDATE_PERMISSIONS',
      description: `Access permission revoked for user ${userId} by ${req.user.name || req.user.email}`,
      details: { revokedUserId: userId },
    });

    res.status(200).json({
      success: true,
      message: 'User permission revoked successfully',
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 8. Forward Document to Another Department / Officer
 * Supports multi-stage forward: draft | sent
 */
const hasLatestForwardCustody = async (document, user) => {
  const userId = user?.id || user?._id;
  const userIdStr = userId ? userId.toString() : null;
  if (!userIdStr) return false;

  const userDeptStr = user?.departmentId ? user.departmentId.toString() : null;

  const latestForward = await DocumentForward.findOne({
    documentId: document._id,
    status: { $in: ['sent', 'resend', 'receive'] },
    isDeletedForDept: false,
  })
    .sort({ sentAt: -1, forwardedAt: -1, _id: -1 })
    .select('targetUserId targetDepartmentId receivedBy status')
    .lean();

  if (!latestForward) {
    const holderIdStr = document.currentHolderId ? document.currentHolderId.toString() : null;
    const creatorIdStr = document.createdBy ? document.createdBy.toString() : null;
    return holderIdStr ? holderIdStr === userIdStr : creatorIdStr === userIdStr;
  }

  if (latestForward.targetUserId && latestForward.targetUserId.toString() === userIdStr) {
    return true;
  }
  if (latestForward.receivedBy && latestForward.receivedBy.toString() === userIdStr) {
    return true;
  }
  if (
    !latestForward.targetUserId &&
    latestForward.targetDepartmentId &&
    userDeptStr &&
    latestForward.targetDepartmentId.toString() === userDeptStr
  ) {
    return true;
  }

  return false;
};

export const forwardDocument = async (req, res, next) => {
  try {
    const {
      targetDepartmentId,
      targetUserId,
      priority,
      action,
      dueDate,
      notifyThrough,
      intimateTo,
      accessControl,
      targetAudience,
      remarks,
      allowedUsers,
      status: requestedStatus,
    } = req.body;
    const document = req.document;

    const canForward = await hasLatestForwardCustody(document, req.user);
    if (!canForward) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: You can only forward a document that is currently held by you or forwarded to you',
      });
    }

    if (!targetDepartmentId && !targetUserId) {
      return res.status(400).json({
        success: false,
        message: 'Either targetDepartmentId or targetUserId is required to forward document',
      });
    }

    let normalizedAction = '';
    if (action !== undefined && String(action).trim() !== '') {
      normalizedAction = normalizeForwardAction(String(action));
      if (!normalizedAction) {
        return res.status(400).json({
          success: false,
          message: `Invalid action '${action}'. Allowed options: ${VALID_FORWARD_ACTIONS.join(', ')}`,
        });
      }
    }

    let parsedDueDate = null;
    if (dueDate !== undefined && dueDate !== null && String(dueDate).trim() !== '') {
      parsedDueDate = new Date(dueDate);
      if (Number.isNaN(parsedDueDate.getTime())) {
        return res.status(400).json({
          success: false,
          message: 'Invalid dueDate format',
        });
      }
    }

    const rawIntimateIds = Array.isArray(intimateTo) ? intimateTo : parseStringArray(intimateTo);
    const invalidIntimate = rawIntimateIds.find((uid) => !isValidObjectId(uid));
    if (invalidIntimate) {
      return res.status(400).json({
        success: false,
        message: `Invalid userId format in intimateTo: ${invalidIntimate}`,
      });
    }
    const currentUserId = req.user.id || req.user._id;
    if (currentUserId && rawIntimateIds.some((uid) => String(uid) === String(currentUserId))) {
      return res.status(400).json({
        success: false,
        message: 'You cannot include yourself in intimateTo',
      });
    }

    const parsedNotifyThrough = {
      email: Boolean(notifyThrough?.email ?? req.body.notifyEmail),
      sms: Boolean(notifyThrough?.sms ?? req.body.notifySms),
    };

    if (allowedUsers && Array.isArray(allowedUsers)) {
      const invalidUser = allowedUsers.find((u) => !isValidObjectId(u.userId));
      if (invalidUser) {
        return res.status(400).json({
          success: false,
          message: `Invalid userId format in allowedUsers: ${invalidUser.userId}`,
        });
      }
    }

    let finalTargetDeptId = targetDepartmentId || null;
    let targetUser = null;

    // If targetUserId is provided, validate user and auto-derive their departmentId (if applicable)
    if (targetUserId) {
      if (!isValidObjectId(targetUserId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid targetUserId format',
        });
      }
      if (currentUserId && String(targetUserId) === String(currentUserId)) {
        return res.status(400).json({
          success: false,
          message: 'You cannot forward a document to yourself',
        });
      }
      targetUser = await User.findById(targetUserId)
        .populate('departmentId', 'name code')
        .populate('ministryId', 'name code');
      if (!targetUser) {
        return res.status(404).json({
          success: false,
          message: 'Target user to forward to not found',
        });
      }
      const isDepartmentlessAdmin = ['ministry_admin', 'super_admin'].includes(targetUser.role);
      if (!targetUser.departmentId && !isDepartmentlessAdmin) {
        return res.status(400).json({
          success: false,
          message: `Target user ${targetUser.name} is not assigned to any department`,
        });
      }
      finalTargetDeptId = targetUser.departmentId
        ? targetUser.departmentId._id || targetUser.departmentId
        : null;

      const existingUserForward = await DocumentForward.findOne({
        documentId: document._id,
        targetUserId,
        status: { $in: ['draft', 'sent', 'resend', 'receive'] },
        isCompleted: { $ne: true },
        isDeletedForDept: false,
      });

      if (existingUserForward) {
        return res.status(409).json({
          success: false,
          message: `Document has already been forwarded to officer ${targetUser.name} (Status: ${existingUserForward.status})`,
        });
      }
    } else if (targetDepartmentId) {
      if (!isValidObjectId(targetDepartmentId)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid targetDepartmentId format',
        });
      }
      const existingDeptForward = await DocumentForward.findOne({
        documentId: document._id,
        targetDepartmentId,
        targetUserId: null,
        status: { $in: ['draft', 'sent', 'resend', 'receive'] },
        isCompleted: { $ne: true },
        isDeletedForDept: false,
      });

      if (existingDeptForward) {
        return res.status(409).json({
          success: false,
          message: `Document has already been forwarded to this department (Status: ${existingDeptForward.status})`,
        });
      }
    }

    let targetDept = null;
    if (finalTargetDeptId) {
      targetDept = targetUser?.departmentId?.name
        ? targetUser.departmentId
        : await Department.findById(finalTargetDeptId);
      if (!targetDept) {
        return res.status(404).json({
          success: false,
          message: 'Target department to forward to not found',
        });
      }
    }

    const targetScopeLabel = targetDept
      ? targetDept.name
      : targetUser?.ministryId?.name || (targetUser?.role === 'super_admin' ? 'Super Admin' : 'Ministry Admin');

    const chosenPriority = normalizePriority(priority || document.priority || 'routine');
    if (!chosenPriority) {
      return res.status(400).json({
        success: false,
        message: `Invalid priority '${priority}'. Allowed options: ${VALID_PRIORITIES.join(', ')}`,
      });
    }
    const chosenAccess = (accessControl || targetAudience || 'general').toLowerCase();
    const initialStatus = requestedStatus === 'draft' ? 'draft' : 'sent';

    const forwardRecord = await DocumentForward.create({
      documentId: document._id,
      fromDepartmentId: document.departmentId,
      targetDepartmentId: finalTargetDeptId || null,
      targetUserId: targetUserId || null,
      forwardedBy: req.user.id,
      priority: chosenPriority,
      action: normalizedAction,
      dueDate: parsedDueDate,
      notifyThrough: parsedNotifyThrough,
      intimateTo: rawIntimateIds,
      accessControl: chosenAccess,
      remarks: remarks || '',
      status: initialStatus,
      sentAt: initialStatus === 'sent' ? new Date() : null,
      allowedUsers: Array.isArray(allowedUsers) ? allowedUsers : [],
    });

    const targetLabel = targetUser
      ? `officer '${targetUser.name}' (${targetScopeLabel})`
      : `'${targetDept.name}' department`;

    // Lock green stickies, complete prior inbox forward, transfer custody, and log/notify when sent
    if (initialStatus === 'sent') {
      await lockSentDocumentStickies(document._id);
      await completeSenderInboxForwards({
        documentId: document._id,
        excludeForwardId: forwardRecord._id,
        senderUser: req.user,
      });

      if (targetUserId && !isUnmockedOffline(Document, 'findByIdAndUpdate')) {
        await Document.findByIdAndUpdate(document._id, { currentHolderId: targetUserId }).catch(() => {});
      }

      await recordDocumentLog({
        fileId: document._id,
        fileNumber: document.fileNumber || '',
        user: req.user,
        action: 'File Forwarded',
        details: `Document forwarded to ${targetLabel} by ${req.user.name || req.user.email}`,
        req,
      });

      // Send Notification to recipient or target department admin
      try {
        const recipientUser = await resolveForwardRecipient({
          targetUser,
          targetUserId,
          targetDepartmentId: finalTargetDeptId,
        });

        await notifyForwardRecipients({
          document,
          sender: req.user,
          recipientUser,
          intimateTo: rawIntimateIds,
          priority: chosenPriority,
          action: normalizedAction,
          dueDate: parsedDueDate,
          remarks,
          notifyEmail: parsedNotifyThrough.email,
        });
      } catch (err) {
        console.error('Failed to create forward notification:', err.message);
      }
    }

    const populated = await DocumentForward.findById(forwardRecord._id)
      .populate('targetDepartmentId', 'name code')
      .populate('targetUserId', 'name employeeId designation email')
      .populate('fromDepartmentId', 'name code');

    res.status(200).json({
      success: true,
      message:
        initialStatus === 'draft'
          ? `Document forward saved as draft for ${targetUser ? targetUser.name : targetScopeLabel}`
          : targetUser
          ? `Document successfully forwarded to ${targetUser.name} (${targetScopeLabel})`
          : `Document successfully forwarded to department: ${targetScopeLabel}`,
      data: populated || forwardRecord,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 8.1 Dispatch Draft Forward
 */
export const sendDraftForward = async (req, res, next) => {
  try {
    const { forwardId } = req.params;
    const document = req.document;

    const forwardRecord = await DocumentForward.findOne({
      _id: forwardId,
      documentId: document._id,
      isDeletedForDept: false,
    });

    if (!forwardRecord) {
      return res.status(404).json({
        success: false,
        message: 'Forward record not found',
      });
    }

    const isSuperAdmin = req.user.role === 'super_admin';
    const isSender = forwardRecord.forwardedBy.toString() === req.user.id.toString();
    if (!isSuperAdmin && !isSender) {
      return res.status(403).json({
        success: false,
        message: 'Only the forward creator or Super Admin can dispatch this draft',
      });
    }

    if (forwardRecord.status !== 'draft') {
      return res.status(400).json({
        success: false,
        message: `Forward cannot be dispatched because its status is already '${forwardRecord.status}'`,
      });
    }

    forwardRecord.status = 'sent';
    forwardRecord.sentAt = new Date();
    await forwardRecord.save();
    await lockSentDocumentStickies(document._id);
    await completeSenderInboxForwards({
      documentId: document._id,
      excludeForwardId: forwardRecord._id,
      senderUser: req.user,
    });
    if (forwardRecord.targetUserId && !isUnmockedOffline(Document, 'findByIdAndUpdate')) {
      await Document.findByIdAndUpdate(document._id, { currentHolderId: forwardRecord.targetUserId }).catch(() => {});
    }

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'File Forwarded',
      details: `Draft forward dispatched to target by ${req.user.name || req.user.email}`,
      req,
    });

    // Send Notification to recipient or target department admin
    try {
      const recipientUser = await resolveForwardRecipient({
        targetUserId: forwardRecord.targetUserId,
        targetDepartmentId: forwardRecord.targetDepartmentId,
      });

      await notifyForwardRecipients({
        document,
        sender: req.user,
        recipientUser,
        intimateTo: forwardRecord.intimateTo,
        priority: forwardRecord.priority || 'routine',
        action: forwardRecord.action || '',
        dueDate: forwardRecord.dueDate || null,
        remarks: forwardRecord.remarks,
        notifyEmail: Boolean(forwardRecord.notifyThrough?.email),
      });
    } catch (err) {
      console.error('Failed to create forward notification on send:', err.message);
    }

    const populated = await DocumentForward.findById(forwardRecord._id)
      .populate('targetDepartmentId', 'name code')
      .populate('targetUserId', 'name employeeId designation email')
      .populate('fromDepartmentId', 'name code');

    res.status(200).json({
      success: true,
      message: 'Draft forward dispatched successfully',
      data: populated || forwardRecord,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 8.2 Resend Forwarded Document
 */
export const resendForward = async (req, res, next) => {
  try {
    const { forwardId } = req.params;
    const { remarks, priority } = req.body;
    const document = req.document;

    const forwardRecord = await DocumentForward.findOne({
      _id: forwardId,
      documentId: document._id,
      isDeletedForDept: false,
    });

    if (!forwardRecord) {
      return res.status(404).json({
        success: false,
        message: 'Forward record not found',
      });
    }

    const isSuperAdmin = req.user.role === 'super_admin';
    const isSender = forwardRecord.forwardedBy.toString() === req.user.id.toString();
    const isSenderDeptAdmin =
      req.user.role === 'department_admin' &&
      Boolean(req.user.departmentId && forwardRecord.fromDepartmentId) &&
      req.user.departmentId.toString() === forwardRecord.fromDepartmentId.toString();

    if (!isSuperAdmin && !isSender && !isSenderDeptAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to resend this forward',
      });
    }

    if (forwardRecord.status === 'receive') {
      return res.status(400).json({
        success: false,
        message: 'Cannot resend a file that has already been received by recipient',
      });
    }

    if (forwardRecord.status === 'recalled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot resend a recalled forward. Please create a new forward instead.',
      });
    }

    if (forwardRecord.status === 'draft') {
      return res.status(400).json({
        success: false,
        message: 'Forward is currently in draft. Use the send endpoint to dispatch it.',
      });
    }

    forwardRecord.status = 'resend';
    forwardRecord.resendCount = (forwardRecord.resendCount || 0) + 1;
    forwardRecord.lastResentAt = new Date();
    if (remarks) {
      forwardRecord.resendRemarks = remarks;
      forwardRecord.remarks = remarks;
    }
    if (priority) {
      const normP = normalizePriority(priority);
      if (!normP) {
        return res.status(400).json({
          success: false,
          message: `Invalid priority '${priority}'. Allowed options: ${VALID_PRIORITIES.join(', ')}`,
        });
      }
      forwardRecord.priority = normP;
    }
    await forwardRecord.save();

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'File Resent',
      details: `Document re-forwarded (Attempt #${forwardRecord.resendCount}) by ${req.user.name || req.user.email}${remarks ? `. Remarks: ${remarks}` : ''}`,
      req,
    });

    // Send Reminder Notification
    try {
      const recipientUser = await resolveForwardRecipient({
        targetUserId: forwardRecord.targetUserId,
        targetDepartmentId: forwardRecord.targetDepartmentId,
      });

      if (recipientUser || (forwardRecord.intimateTo && forwardRecord.intimateTo.length > 0)) {
        await notifyForwardRecipients({
          document,
          sender: req.user,
          recipientUser,
          intimateTo: forwardRecord.intimateTo,
          priority: forwardRecord.priority || 'urgent',
          action: forwardRecord.action || '',
          dueDate: forwardRecord.dueDate || null,
          remarks: forwardRecord.remarks,
          notifyEmail: Boolean(forwardRecord.notifyThrough?.email),
          isReminder: true,
          resendCount: forwardRecord.resendCount,
        });
      }
    } catch (err) {
      console.error('Failed to create resend notification:', err.message);
    }

    const populated = await DocumentForward.findById(forwardRecord._id)
      .populate('targetDepartmentId', 'name code')
      .populate('targetUserId', 'name employeeId designation email')
      .populate('fromDepartmentId', 'name code');

    res.status(200).json({
      success: true,
      message: `Document forward resent successfully (Attempt #${forwardRecord.resendCount})`,
      data: populated || forwardRecord,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 8.3 Recall Forwarded Document
 */
export const recallForward = async (req, res, next) => {
  try {
    const { forwardId } = req.params;
    const { reason, remarks } = req.body;
    const document = req.document;

    const forwardRecord = await DocumentForward.findOne({
      _id: forwardId,
      documentId: document._id,
      isDeletedForDept: false,
    });

    if (!forwardRecord) {
      return res.status(404).json({
        success: false,
        message: 'Forward record not found',
      });
    }

    const isSuperAdmin = req.user.role === 'super_admin';
    const isSender = forwardRecord.forwardedBy.toString() === req.user.id.toString();
    const isSenderDeptAdmin =
      req.user.role === 'department_admin' &&
      Boolean(req.user.departmentId && forwardRecord.fromDepartmentId) &&
      req.user.departmentId.toString() === forwardRecord.fromDepartmentId.toString();

    if (!isSuperAdmin && !isSender && !isSenderDeptAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to recall this forward',
      });
    }

    if (forwardRecord.status === 'receive') {
      return res.status(400).json({
        success: false,
        message: 'Cannot recall a file that has already been received by the recipient',
      });
    }

    if (forwardRecord.status === 'recalled') {
      return res.status(400).json({
        success: false,
        message: 'Forward has already been recalled',
      });
    }

    if (forwardRecord.status === 'draft') {
      return res.status(400).json({
        success: false,
        message: 'Draft forward cannot be recalled. You can edit or delete the draft.',
      });
    }

    const recallNote = reason || remarks || '';
    forwardRecord.status = 'recalled';
    forwardRecord.recalledAt = new Date();
    forwardRecord.recalledBy = req.user.id;
    forwardRecord.recallReason = recallNote;
    await forwardRecord.save();
    if (forwardRecord.forwardedBy && !isUnmockedOffline(Document, 'findByIdAndUpdate')) {
      await Document.findByIdAndUpdate(document._id, { currentHolderId: forwardRecord.forwardedBy }).catch(() => {});
    }

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'File Recalled',
      details: `Document forward recalled by ${req.user.name || req.user.email}${recallNote ? `. Reason: ${recallNote}` : ''}`,
      req,
    });

    // Dismiss pending forward notifications for this document
    try {
      await Notification.updateMany(
        {
          fileReferenceId: document._id,
          ...(forwardRecord.targetUserId ? { targetUser: forwardRecord.targetUserId } : {}),
          status: 'active',
        },
        { $set: { status: 'dismissed' } }
      );
    } catch (err) {
      console.error('Failed to dismiss forward notifications on recall:', err.message);
    }

    const populated = await DocumentForward.findById(forwardRecord._id)
      .populate('targetDepartmentId', 'name code')
      .populate('targetUserId', 'name employeeId designation email')
      .populate('fromDepartmentId', 'name code');

    res.status(200).json({
      success: true,
      message: 'Document forward recalled successfully',
      data: populated || forwardRecord,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 8.4 Receive Forwarded Document
 * Recipient accepts custody: stamps receivedTime, unlocks permissions, creates workflow status and audit log
 */
export const receiveForward = async (req, res, next) => {
  try {
    const { id, forwardId } = req.params;
    const { remarks, isPhysicalFileReceived } = req.body;

    const document = await Document.findById(id);
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    const forwardRecord = await DocumentForward.findOne({
      _id: forwardId,
      documentId: document._id,
      isDeletedForDept: false,
    });

    if (!forwardRecord) {
      return res.status(404).json({
        success: false,
        message: 'Forward record not found',
      });
    }

    const isSuperAdmin = req.user.role === 'super_admin';
    const isTargetUser =
      forwardRecord.targetUserId &&
      forwardRecord.targetUserId.toString() === req.user.id.toString();
    const isTargetDeptAdmin =
      req.user.role === 'department_admin' &&
      Boolean(req.user.departmentId && forwardRecord.targetDepartmentId) &&
      req.user.departmentId.toString() === forwardRecord.targetDepartmentId.toString();
    const isTargetDeptMember =
      !forwardRecord.targetUserId &&
      Boolean(req.user.departmentId && forwardRecord.targetDepartmentId) &&
      req.user.departmentId.toString() === forwardRecord.targetDepartmentId.toString();

    if (!isSuperAdmin && !isTargetUser && !isTargetDeptAdmin && !isTargetDeptMember) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to receive this forwarded document',
      });
    }

    if (forwardRecord.status === 'receive') {
      return res.status(400).json({
        success: false,
        message: 'This document forward has already been received',
      });
    }

    if (forwardRecord.status === 'recalled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot receive: this document forward was recalled by the sender',
      });
    }

    if (forwardRecord.status === 'draft') {
      return res.status(400).json({
        success: false,
        message: 'Cannot receive: this forward is still in draft and has not been dispatched',
      });
    }

    const now = new Date();
    forwardRecord.status = 'receive';
    forwardRecord.receivedBy = req.user.id;
    forwardRecord.receivedTime = now;
    if (remarks !== undefined && String(remarks).trim()) {
      forwardRecord.receiveRemarks = String(remarks).trim();
    }

    if (isPhysicalFileReceived === true || isPhysicalFileReceived === 'true') {
      forwardRecord.isPhysicalFileReceived = true;
      forwardRecord.physicalFileReceivedTime = now;
    }

    await forwardRecord.save();
    await acceptForwardCustody({
      document,
      forwardRecord,
      receiverUser: req.user,
      remarks,
      req,
    });

    const populated = await DocumentForward.findById(forwardRecord._id)
      .populate('targetDepartmentId', 'name code')
      .populate('targetUserId', 'name employeeId designation email')
      .populate('fromDepartmentId', 'name code')
      .populate('receivedBy', 'name employeeId designation email');

    const finalForward = populated || forwardRecord;

    res.status(200).json({
      success: true,
      message: 'Document successfully received and custody accepted',
      data: {
        forward: finalForward,
        workflowStatus: {
          _id: finalForward._id,
          documentId: document._id,
          employeeId: finalForward.receivedBy || req.user.id,
          departmentId: finalForward.targetDepartmentId || req.user.departmentId,
          status: finalForward.status,
          statusUpdateTime: finalForward.receivedTime || now,
          remarks: finalForward.receiveRemarks || finalForward.remarks || 'Forwarded file acknowledged and received',
          isCurrent: true,
          isPhysicalFileReceived: Boolean(finalForward.isPhysicalFileReceived),
          physicalFileReceivedTime: finalForward.physicalFileReceivedTime || null,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 8.5 Get Pending Receipt Forwards (Incoming Queue)
 */
export const getPendingReceiptForwards = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const userDeptId = req.user.departmentId;

    const query = {
      isDeletedForDept: false,
      isCompleted: { $ne: true },
      status: { $in: ['sent', 'resend'] },
      $or: [
        { targetUserId: userId },
        ...(userDeptId ? [{ targetDepartmentId: userDeptId, targetUserId: null }] : []),
      ],
    };

    const { page, pageSize, skip } = getPaginationParams(req.query);

    const [forwards, total] = await Promise.all([
      DocumentForward.find(query)
        .sort({ sentAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .populate('documentId', 'fileNumber title subject priority registrationDate')
        .populate('fromDepartmentId', 'name code')
        .populate('forwardedBy', 'name employeeId designation email'),
      DocumentForward.countDocuments(query),
    ]);

    const paginatedResponse = formatPaginatedResponse(forwards, total, page, pageSize);

    res.status(200).json({
      success: true,
      data: paginatedResponse,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 9. Update Forwarded Department Permissions
 * Managed by Recipient Department Admin or Super Admin
 */
export const updateForwardedPermissions = async (req, res, next) => {
  try {
    const { departmentId } = req.params;
    const { accessControl, targetAudience, priority, remarks, allowedUsers } = req.body;
    const document = req.document;

    const isSuperAdmin = req.user.role === 'super_admin';
    const isTargetDeptAdmin =
      req.user.role === 'department_admin' &&
      req.user.departmentId?.toString() === departmentId.toString();

    if (!isSuperAdmin && !isTargetDeptAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only the recipient Department Admin or Super Admin can manage permissions for this department',
      });
    }

    const updateData = {};
    const chosenAccess = accessControl || targetAudience;
    if (chosenAccess) updateData.accessControl = chosenAccess.toLowerCase();
    if (priority) updateData.priority = priority.toLowerCase();
    if (remarks !== undefined) updateData.remarks = remarks;

    const forwardRecord = await DocumentForward.findOneAndUpdate(
      { documentId: document._id, targetDepartmentId: departmentId, isDeletedForDept: false },
      { $set: updateData },
      { new: true }
    );

    if (!forwardRecord) {
      return res.status(404).json({
        success: false,
        message: 'This document is not currently forwarded to this department',
      });
    }

    // Update specific permissions in DocumentPermission collection
    if (allowedUsers && Array.isArray(allowedUsers)) {
      const bulkOps = allowedUsers.map((u) => ({
        updateOne: {
          filter: { documentId: document._id, userId: u.userId },
          update: {
            $set: {
              permissions: u.permissions || {
                canView: true,
                canRemark: true,
                canSuggestChange: true,
                canDownload: true,
              },
              departmentId,
              grantedBy: req.user.id,
              grantedAt: new Date(),
            },
          },
          upsert: true,
        },
      }));
      if (bulkOps.length > 0) {
        await DocumentPermission.bulkWrite(bulkOps);
      }
    }

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'Forwarded Permissions Updated',
      details: `Permissions for forwarded department updated by ${req.user.name || req.user.email}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Forwarded department permissions updated successfully',
      data: forwardRecord,
    });
  } catch (error) {
    next(error);
  }
};

;

/**
 * 10. Add Remarks from Accessor
 */
export const addRemark = async (req, res, next) => {
  try {
    const { comment } = req.body;
    if (!comment || typeof comment !== 'string' || !comment.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Remark comment text is required',
      });
    }

    const document = req.document;
    const userName = req.user.name || req.user.email;

    const newRemark = await DocumentRemark.create({
      documentId: document._id,
      userId: req.user.id,
      userName,
      comment: comment.trim(),
    });

    await recordDocumentLog({
      fileId: document._id,
      user: req.user,
      action: 'ADD_REMARK',
      description: `Remark added by ${userName}`,
      details: { comment: newRemark.comment },
      req,
    });

    res.status(201).json({
      success: true,
      message: 'Remark added successfully',
      data: newRemark,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 11. Add Virtual Sticky Note (Colorful)
 */
export const addSticky = async (req, res, next) => {
  try {
    const { note, color, pageNumber } = req.body;
    if (!note || !note.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Sticky note text is required',
      });
    }

    const document = req.document;

    // Always use authenticated user's ID and name
    const targetUserId = req.user.id || req.user._id;
    const authorName = req.user.name || req.user.email || 'User';

    const finalPageNumber = parseInt(pageNumber, 10) || 1;

    let attachmentUrl = '';
    let attachmentName = '';
    let attachmentOriginalName = '';
    if (req.file) {
      const moved = moveToDocumentFolder(req.file.path, document._id, 'stickies');
      attachmentUrl = moved ? moved.fileUrl : `/uploads/${req.file.filename}`;
      attachmentName = moved ? moved.filename : req.file.filename;
      attachmentOriginalName = req.file.originalname || '';
    }

    const newSticky = await DocumentSticky.create({
      documentId: document._id,
      userId: targetUserId,
      createdBy: targetUserId,
      authorName,
      color: color || 'yellow',
      note: note.trim(),
      pageNumber: finalPageNumber,
      status: 'pending',
      isApproved: false,
      attachmentUrl,
      attachmentName,
      attachmentOriginalName,
    });

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'ADD_STICKY',
      details: `Sticky note (${newSticky.color}, page ${newSticky.pageNumber}) attached by ${authorName}`,
      req,
    });

    res.status(201).json({
      success: true,
      message: 'Sticky note added successfully',
      data: newSticky,
    });
  } catch (error) {
    next(error);
  }
};


const MAX_BULK_ARCHIVE_IDS = 100;

const canUserArchiveDocument = (document, user) => {
  const currentUserId = (user.id || user._id)?.toString();
  const isCreator =
    Boolean(document.createdBy && currentUserId) &&
    document.createdBy.toString() === currentUserId;
  const isSuperAdmin = user.role === 'super_admin';
  const isSameDepartment =
    Boolean(document.departmentId && user.departmentId) &&
    document.departmentId.toString() === user.departmentId.toString();
  const isOriginDeptAdmin = user.role === 'department_admin' && isSameDepartment;
  const hasDeptApprovalPermission =
    Boolean(user.permissions?.canViewApprovals) && isSameDepartment;

  return isCreator || isSuperAdmin || isOriginDeptAdmin || hasDeptApprovalPermission;
};

/**
 * 14.1 Archive & Preserve Document (Update Preserved Document)
 * Admin / Creator / Same-department user with canViewApprovals
 * PATCH /api/documents/:id/archive (alias: /api/documents/:id/preserve)
 */
export const archiveDocument = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    if (!isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const preservationNotes =
      typeof req.body?.preservationNotes === 'string'
        ? req.body.preservationNotes.trim()
        : '';
    if (!preservationNotes) {
      return res.status(400).json({
        success: false,
        message: 'preservationNotes is required',
      });
    }

    const document = req.document || (await Document.findById(documentId));
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    if (!canUserArchiveDocument(document, req.user)) {
      return res.status(403).json({
        success: false,
        message:
          'Only the document creator, originating Department Admin, Super Admin, or a same-department user with approval permission can archive this document',
      });
    }

    const currentUserId = req.user.id || req.user._id;
    const { status } = req.body || {};

    // Transition status to archived with server-generated preservedDate
    document.status = status || 'archived';
    document.preservedDate = new Date();
    document.preservedBy = currentUserId;
    document.preservationNotes = preservationNotes;

    await document.save();

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'DOCUMENT_ARCHIVED',
      details: `Document '${document.title}' (File No: ${document.fileNumber || 'N/A'}) archived and preserved by ${req.user.name || req.user.email} (Notes: ${document.preservationNotes})`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Document successfully archived and marked as preserved',
      data: document,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 14.1b Bulk Archive & Preserve Documents
 * Admin / Creator / Same-department user with canViewApprovals
 * PATCH /api/documents/archive
 */
export const bulkArchiveDocuments = async (req, res, next) => {
  try {
    const rawDocumentIds = req.body?.documentIds;
    if (!Array.isArray(rawDocumentIds) || rawDocumentIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'documentIds must be a non-empty array of document IDs',
      });
    }

    const preservationNotes =
      typeof req.body?.preservationNotes === 'string'
        ? req.body.preservationNotes.trim()
        : '';
    if (!preservationNotes) {
      return res.status(400).json({
        success: false,
        message: 'preservationNotes is required',
      });
    }

    const uniqueIdStrings = [];
    const seenIds = new Set();
    const invalidIds = [];

    for (const rawId of rawDocumentIds) {
      const idStr = typeof rawId === 'string' ? rawId.trim() : String(rawId || '');
      if (!isValidObjectId(idStr)) {
        invalidIds.push(rawId);
        continue;
      }
      if (!seenIds.has(idStr)) {
        seenIds.add(idStr);
        uniqueIdStrings.push(idStr);
      }
    }

    if (invalidIds.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'One or more document IDs are invalid',
        invalidIds,
      });
    }

    if (uniqueIdStrings.length > MAX_BULK_ARCHIVE_IDS) {
      return res.status(400).json({
        success: false,
        message: `Cannot archive more than ${MAX_BULK_ARCHIVE_IDS} documents at once`,
      });
    }

    const uniqueObjectIds = uniqueIdStrings.map((id) => new mongoose.Types.ObjectId(id));
    const documents = await Document.find({ _id: { $in: uniqueObjectIds } })
      .select('_id title fileNumber createdBy departmentId status')
      .lean();

    const documentById = new Map(documents.map((doc) => [doc._id.toString(), doc]));

    const archivableDocs = [];
    const alreadyArchivedIds = [];
    const unauthorizedIds = [];
    const notFoundIds = [];

    for (const idStr of uniqueIdStrings) {
      const doc = documentById.get(idStr);
      if (!doc) {
        notFoundIds.push(idStr);
        continue;
      }
      if (!canUserArchiveDocument(doc, req.user)) {
        unauthorizedIds.push(idStr);
        continue;
      }
      if (doc.status === 'archived') {
        alreadyArchivedIds.push(idStr);
        continue;
      }
      archivableDocs.push(doc);
    }

    const currentUserId = req.user.id || req.user._id;
    const preservedDate = new Date();
    const archivedIds = [];

    if (archivableDocs.length > 0) {
      const archivableObjectIds = archivableDocs.map((doc) => doc._id);
      const updateResult = await Document.updateMany(
        { _id: { $in: archivableObjectIds }, status: { $ne: 'archived' } },
        {
          $set: {
            status: 'archived',
            preservedDate,
            preservedBy: currentUserId,
            preservationNotes,
          },
        }
      );

      if (updateResult?.modifiedCount > 0 || updateResult?.acknowledged !== false) {
        for (const doc of archivableDocs) {
          archivedIds.push(doc._id.toString());
        }
      }

      try {
        let userDeptId = req.user.departmentId || null;
        let userDeptName = req.user.departmentName || '';
        if (userDeptId && !userDeptName) {
          if (typeof userDeptId === 'object' && userDeptId?.name) {
            userDeptName = userDeptId.name;
            userDeptId = userDeptId._id;
          } else {
            const dept = await Department.findById(userDeptId).select('name').lean();
            if (dept) userDeptName = dept.name;
          }
        }

        const clientIp =
          req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() ||
          req.ip ||
          req.socket?.remoteAddress ||
          '127.0.0.1';
        const actorLabel = req.user.name || req.user.email || 'User';

        const logEntries = archivableDocs.map((doc) => ({
          fileId: doc._id,
          fileNumber: doc.fileNumber || '',
          userId: currentUserId,
          userName: actorLabel,
          userRole: req.user.role || 'employee',
          departmentId: userDeptId,
          departmentName: userDeptName,
          action: 'DOCUMENT_ARCHIVED',
          details: `Document '${doc.title}' (File No: ${doc.fileNumber || 'N/A'}) archived and preserved by ${actorLabel} (Notes: ${preservationNotes})`,
          ipAddress: clientIp,
          timestamp: preservedDate,
        }));

        await DocumentLog.insertMany(logEntries, { ordered: false });
      } catch (logError) {
        console.error('Failed to write bulk archive document audit logs:', logError.message);
      }
    }

    const requestedCount = uniqueIdStrings.length;
    const archivedCount = archivedIds.length;

    return res.status(200).json({
      success: true,
      message: `Bulk archive completed: ${archivedCount} archived, ${alreadyArchivedIds.length} already archived, ${unauthorizedIds.length} unauthorized, ${notFoundIds.length} not found`,
      data: {
        requestedCount,
        archivedCount,
        archivedIds,
        alreadyArchivedIds,
        unauthorizedIds,
        notFoundIds,
      },
    });
  } catch (error) {
    next(error);
  }
};


/**
 * Reopen archived documents. Uses the same per-document authorization as bulk archive.
 * PATCH /api/documents/reopen
 */
export const bulkReopenDocuments = async (req, res, next) => {
  try {
    const rawIds = req.body?.documentIds;
    if (!Array.isArray(rawIds) || !rawIds.length)
      return res.status(400).json({ success: false, message: 'documentIds must be a non-empty array' });
    const ids = [...new Set(rawIds.map((id) => typeof id === 'string' ? id.trim().toLowerCase() : ''))];
    if (ids.some((id) => !isValidObjectId(id)))
      return res.status(400).json({ success: false, message: 'One or more document IDs are invalid' });
    if (ids.length > MAX_BULK_ARCHIVE_IDS)
      return res.status(400).json({ success: false, message: `Cannot reopen more than ${MAX_BULK_ARCHIVE_IDS} documents at once` });
    if (req.body?.remarks !== undefined && typeof req.body.remarks !== 'string')
      return res.status(400).json({ success: false, message: 'remarks must be text' });

    const docs = await Document.find({ _id: { $in: ids } })
      .select('_id title fileNumber createdBy departmentId status').lean();
    const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
    const reopenedIds = [], notArchivedIds = [], unauthorizedIds = [], notFoundIds = [], logFailedIds = [];
    const remarks = (req.body?.remarks || '').trim();
    for (const id of ids) {
      const doc = byId.get(id);
      if (!doc) { notFoundIds.push(id); continue; }
      if (!canUserArchiveDocument(doc, req.user)) { unauthorizedIds.push(id); continue; }
      if (doc.status !== 'archived') { notArchivedIds.push(id); continue; }
      const reopened = await Document.findOneAndUpdate(
        { _id: doc._id, status: 'archived' },
        { $set: { status: 'active' } },
        { new: true }
      );
      if (!reopened) { notArchivedIds.push(id); continue; }
      reopenedIds.push(id);
      const logged = await recordDocumentLog({
        fileId: doc._id, fileNumber: doc.fileNumber || '', user: req.user,
        action: 'DOCUMENT_REOPENED',
        details: `Document reopened${remarks ? `. Remarks: ${remarks}` : ''}`, req,
      });
      if (!logged) logFailedIds.push(id);
    }
    return res.status(200).json({
      success: true, message: `Bulk reopen completed: ${reopenedIds.length} reopened`,
      data: { requestedCount: ids.length, reopenedCount: reopenedIds.length, reopenedIds,
        notArchivedIds, unauthorizedIds, notFoundIds, logFailedIds },
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 14.2 List Archived & Preserved Documents (Paginated)
 * GET /api/documents/archived (alias: /api/documents/preserved)
 */
export const listArchivedDocuments = async (req, res, next) => {
  try {
    const {
      search,
      text,
      keyword,
      subject,
      departmentId,
      dateFrom,
      dateTo,
      preservedDateFrom,
      preservedDateTo,
      preservedDate,
      date,
    } = req.query;

    const baseMatch = { status: 'archived' };

    // Search filter across title, subject, and fileNumber
    const searchTerm = (search || text || keyword || subject || '').trim();
    if (searchTerm) {
      baseMatch.$or = [
        { title: { $regex: searchTerm, $options: 'i' } },
        { subject: { $regex: searchTerm, $options: 'i' } },
        { fileNumber: { $regex: searchTerm, $options: 'i' } },
      ];
    }

    // Preserved Date filter
    const rawSingleDate = (preservedDate || date || '').trim();
    const rawDateFrom = (preservedDateFrom || dateFrom || '').trim();
    const rawDateTo = (preservedDateTo || dateTo || '').trim();

    if (rawSingleDate) {
      const parsed = new Date(rawSingleDate);
      if (!isNaN(parsed.getTime())) {
        const utcStart = new Date(parsed);
        utcStart.setUTCHours(0, 0, 0, 0);
        const utcEnd = new Date(parsed);
        utcEnd.setUTCHours(23, 59, 59, 999);

        const locStart = new Date(parsed);
        locStart.setHours(0, 0, 0, 0);
        const locEnd = new Date(parsed);
        locEnd.setHours(23, 59, 59, 999);

        const minStart = new Date(Math.min(utcStart.getTime(), locStart.getTime()));
        const maxEnd = new Date(Math.max(utcEnd.getTime(), locEnd.getTime()));

        baseMatch.preservedDate = { $gte: minStart, $lte: maxEnd };
      }
    } else if (rawDateFrom || rawDateTo) {
      const dateCond = {};
      if (rawDateFrom) dateCond.$gte = new Date(rawDateFrom);
      if (rawDateTo) dateCond.$lte = new Date(rawDateTo);
      baseMatch.preservedDate = dateCond;
    }

    const scopeStages = buildDocumentScopePipelineStages({
      user: req.user,
      baseMatch,
      departmentId,
      includeMinistryAdmin: true,
      includeCreatedByForDeptAdmin: true,
      employeeForwardAllAccess: true,
    });
    const { page, pageSize, skip } = getPaginationParams(req.query);

    // Single-roundtrip aggregation pipeline with $lookup scoping, $facet & $lookup
    const [result] = await Document.aggregate([
      ...scopeStages,
      {
        $facet: {
          totalCount: [{ $count: 'total' }],
          paginatedData: [
            { $sort: { preservedDate: -1, createdAt: -1 } },
            { $skip: skip },
            { $limit: pageSize },
            {
              $lookup: {
                from: 'departments',
                localField: 'departmentId',
                foreignField: '_id',
                as: 'department',
                pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
              },
            },
            { $unwind: { path: '$department', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'documentfiles',
                localField: '_id',
                foreignField: 'documentId',
                as: 'attachedFiles',
                pipeline: [{ $project: { _id: 1, pageNumber: 1 } }],
              },
            },
            {
              $project: {
                _id: 0,
                fileId: '$_id',
                fileTitle: '$title',
                fileSubjectLine: '$subject',
                departmentName: { $ifNull: ['$department.name', ''] },
                fileNumber: '$fileNumber',
                filePagesNumber: {
                  $cond: {
                    if: { $gt: [{ $size: '$attachedFiles' }, 0] },
                    then: { $sum: '$attachedFiles.pageNumber' },
                    else: { $ifNull: ['$pageNumber', 0] },
                  },
                },
                attachedDocumentNumbers: { $size: '$attachedFiles' },
                preservedDate: '$preservedDate',
              },
            },
          ],
        },
      },
    ]);

    const total = result?.totalCount?.[0]?.total || 0;
    const documents = result?.paginatedData || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: documents,
      })
    );
  } catch (error) {
    next(error);
  }
};


/**
 * 15. Employee Self-Delete (Remove Access from Personal View)
 */
export const employeeSelfDelete = async (req, res, next) => {
  try {
    const document = req.document;
    const userId = req.user.id;

    await DocumentPermission.findOneAndDelete({
      documentId: document._id,
      userId,
    });

    await recordDocumentLog({
      documentId: document._id,
      user: req.user,
      action: 'EMPLOYEE_REMOVED_ACCESS',
      description: `Employee ${req.user.name || req.user.email} removed this document from their personal access`,
    });

    res.status(200).json({
      success: true,
      message: 'Document permission removed from your personal access.',
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 16. Department Admin Delete (Delete from Department Only)
 */
export const departmentDelete = async (req, res, next) => {
  try {
    if (req.user.role !== 'department_admin' && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Only Department Admins or Super Admins can remove a file from department access',
      });
    }

    const document = req.document;
    const userDeptId = req.user.departmentId?.toString();

    if (document.departmentId.toString() === userDeptId) {
      document.isDeletedForOriginDept = true;
      document.originDeptDeletedAt = new Date();
      document.originDeptDeletedBy = req.user.id;
      await document.save();
    } else {
      const forwardedRecord = await DocumentForward.findOneAndUpdate(
        { documentId: document._id, targetDepartmentId: userDeptId, isDeletedForDept: false },
        { isDeletedForDept: true, deletedAt: new Date(), deletedBy: req.user.id },
        { new: true }
      );

      if (!forwardedRecord && req.user.role !== 'super_admin') {
        return res.status(403).json({
          success: false,
          message: 'You can only delete files for your assigned department',
        });
      }
    }

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'File Deleted For Department',
      details: `File access deleted for department by ${req.user.name || req.user.email}. Super Admin retains global access.`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'File removed from department view. Super Admin retains global access and full audit logs.',
    });
  } catch (error) {
    next(error);
  }
};


/**
 * 17. Permanent Hard Delete (Super Admin strictly)
 */
export const permanentDelete = async (req, res, next) => {
  try {
    if (req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Strictly Super Admin only: Permanent file deletion requires super_admin role',
      });
    }

    const { id } = req.params;
    const document = await Document.findById(id);

    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    // Clean up organized physical document folder (files, logo, replicas)
    removeDocumentFolder(document._id);

    // Fallback: Try deleting physical file from legacy disk location
    if (document.filePath && fs.existsSync(document.filePath)) {
      try {
        fs.unlinkSync(document.filePath);
      } catch (err) {
        console.warn('Physical file deletion warning:', err.message);
      }
    }

    // Fallback: Try deleting physical logo file from legacy disk location
    if (document.logoFileName) {
      const logoPath = path.resolve(process.cwd(), 'uploads', document.logoFileName);
      if (fs.existsSync(logoPath)) {
        try {
          fs.unlinkSync(logoPath);
        } catch (err) {
          console.warn('Physical logo deletion warning:', err.message);
        }
      }
    }

    // Clean up all permissions in DocumentPermission collection
    await DocumentPermission.deleteMany({ documentId: id });

    // Clean up all forwards in DocumentForward collection
    await DocumentForward.deleteMany({ documentId: id });

    // Clean up all attached files in DocumentFile collection
    await DocumentFile.deleteMany({ documentId: id });

    // Clean up contact details in DocumentContact collection
    await DocumentContact.deleteMany({ documentId: id });

    // Log the permanent deletion action before removing the document
    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'PERMANENT_DELETE',
      details: `Document '${document.title}' was permanently deleted and purged by Super Admin ${req.user.name || req.user.email}`,
      req,
    });

    await Document.findByIdAndDelete(id);

    res.status(200).json({
      success: true,
      message: 'Document and all associated permissions permanently deleted from database and storage',
    });
  } catch (error) {
    next(error);
  }
};


/**
 * Build role-based $match filter for DocumentLog queries.
 * - super_admin: unrestricted
 * - ministry_admin: scoped to departments in req.user.ministryId
 * - department_admin: scoped to req.user.departmentId
 * - employee: scoped to req.user._id
 */
const buildDocumentLogRoleMatch = async (user, requestedDepartmentId = null, requestedUserId = null) => {
  const role = user?.role;

  if (role === 'super_admin') {
    return { empty: false, match: {} };
  }

  if (role === 'ministry_admin') {
    const ministryId = user?.ministryId?.toString();
    if (!ministryId || !mongoose.Types.ObjectId.isValid(ministryId)) {
      return { empty: true, match: null };
    }

    const ministryDeptIds = await Department.find({
      ministryId: new mongoose.Types.ObjectId(ministryId),
    }).distinct('_id');

    if (ministryDeptIds.length === 0) {
      return { empty: true, match: null };
    }

    if (requestedDepartmentId && mongoose.Types.ObjectId.isValid(requestedDepartmentId)) {
      const isInMinistry = ministryDeptIds.some(
        (id) => id.toString() === String(requestedDepartmentId)
      );
      if (!isInMinistry) {
        return { empty: true, match: null };
      }
      return {
        empty: false,
        match: { departmentId: new mongoose.Types.ObjectId(requestedDepartmentId) },
      };
    }

    const selfId = (user?.id || user?._id)?.toString();
    const selfUserObjId =
      selfId && mongoose.Types.ObjectId.isValid(selfId)
        ? new mongoose.Types.ObjectId(selfId)
        : null;

    return {
      empty: false,
      match: selfUserObjId
        ? {
            $or: [
              { departmentId: { $in: ministryDeptIds } },
              { departmentId: null, userId: selfUserObjId },
            ],
          }
        : { departmentId: { $in: ministryDeptIds } },
    };
  }

  if (role === 'department_admin') {
    const deptId = user?.departmentId?.toString();
    if (!deptId || !mongoose.Types.ObjectId.isValid(deptId)) {
      return { empty: true, match: null };
    }

    if (
      requestedDepartmentId &&
      mongoose.Types.ObjectId.isValid(requestedDepartmentId) &&
      String(requestedDepartmentId) !== deptId
    ) {
      return { empty: true, match: null };
    }

    return { empty: false, match: { departmentId: new mongoose.Types.ObjectId(deptId) } };
  }

  const selfId = (user?.id || user?._id)?.toString();
  if (!selfId || !mongoose.Types.ObjectId.isValid(selfId)) {
    return { empty: true, match: null };
  }

  if (
    requestedUserId &&
    mongoose.Types.ObjectId.isValid(requestedUserId) &&
    String(requestedUserId) !== selfId
  ) {
    return { empty: true, match: null };
  }

  return { empty: false, match: { userId: new mongoose.Types.ObjectId(selfId) } };
};

/**
 * 18. Get Document Activity Logs (Role-Based Aggregation Pipeline)
 * - super_admin: views all logs for the file
 * - ministry_admin: views logs for the file within their ministry's departments
 * - department_admin: views only logs created by users of their department
 * - employee: views only their own logs
 */
export const getDocumentLogs = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query);
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const roleScope = await buildDocumentLogRoleMatch(req.user);
    if (roleScope.empty) {
      return res.status(200).json(
        formatPaginatedResponse({
          total: 0,
          page,
          pageSize,
          data: [],
        })
      );
    }

    const rawUserId = req.user?.id || req.user?._id;
    const logUserId = isValidObjectId(rawUserId) ? new mongoose.Types.ObjectId(rawUserId) : null;
    const pipeline = [
      {
        $match: {
          fileId: new mongoose.Types.ObjectId(id),
          ...roleScope.match,
        },
      },
      { $match: parkingLogVisibility(logUserId) },
    ];

    const actionFilter = buildDocumentActionFilter(req.query.action);
    if (actionFilter) pipeline.push({ $match: { action: actionFilter } });

    // Stage 3: Facet for single-query pagination + field projection (_id -> id)
    pipeline.push({
      $facet: {
        metadata: [{ $count: 'total' }],
        data: [
          { $sort: { timestamp: -1 } },
          { $skip: skip },
          { $limit: pageSize },
          {
            $project: {
              _id: 0,
              fileId: 1,
              fileNumber: 1,
              userId: 1,
              userName: 1,
              userRole: 1,
              departmentId: 1,
              departmentName: 1,
              action: 1,
              details: 1,
              ipAddress: 1,
              timestamp: 1,
            },
          },
        ],
      },
    });

    const [result] = await DocumentLog.aggregate(pipeline);

    const total = result?.metadata?.[0]?.total || 0;
    const logs = result?.data || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: logs,
      })
    );
  } catch (error) {
    next(error);
  }
};


/**
 * 20. Get All Document Activity Logs (Global, Super Admin only)
 * Filters: employeeId/userId, employeeName/userName, onlyEmployees, departmentId, departmentName, fileNumber, action
 * Time Ranges: all_time (default), today, 7_days, specific_month (month=YYYY-MM), custom (startDate, endDate, dateFrom, dateTo)
 * Sorting: newest (timestamp: -1, default), oldest (timestamp: 1)
 */
export const getAllDocumentLogs = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query);
    const {
      employeeId,
      userId,
      employeeName,
      userName,
      onlyEmployees,
      departmentId,
      departmentName,
      fileNumber,
      action,
      sort,
      sortBy,
      timeRange,
      month,
      startDate,
      endDate,
      dateFrom,
      dateTo,
    } = req.query;

    const query = {};

    // 1. Employee / User filters
    const targetUserId = employeeId || userId;
    if (targetUserId && mongoose.Types.ObjectId.isValid(targetUserId)) {
      query.userId = new mongoose.Types.ObjectId(targetUserId);
    }

    const targetUserName = (employeeName || userName || '').trim();
    if (targetUserName) {
      query.userName = new RegExp(escapeRegex(targetUserName), 'i');
    }

    if (onlyEmployees === 'true' || onlyEmployees === true) {
      query.userRole = 'employee';
    }

    // 2. Department filters
    if (departmentId && mongoose.Types.ObjectId.isValid(departmentId)) {
      query.departmentId = new mongoose.Types.ObjectId(departmentId);
    }

    if (departmentName && departmentName.trim()) {
      query.departmentName = new RegExp(escapeRegex(departmentName.trim()), 'i');
    }

    // 3. Role-based isolation (applied after optional query filters so scope cannot be bypassed)
    const roleScope = await buildDocumentLogRoleMatch(req.user, departmentId, targetUserId);
    if (roleScope.empty) {
      const appliedRangeEarly = (timeRange || '').toLowerCase();
      const sortParamEarly = (sort || sortBy || '').toLowerCase();
      const sortOrderEarly = sortParamEarly === 'oldest' || sortParamEarly === 'asc' ? 1 : -1;
      return res.status(200).json({
        ...formatPaginatedResponse({
          total: 0,
          page,
          pageSize,
          data: [],
        }),
        timeRangeApplied: appliedRangeEarly || 'all_time',
        sortOrder: sortOrderEarly === 1 ? 'oldest' : 'newest',
      });
    }
    Object.assign(query, roleScope.match);

    // 3. File Number & Action filters
    if (fileNumber && fileNumber.trim()) {
      query.fileNumber = new RegExp(escapeRegex(fileNumber.trim()), 'i');
    }

    const actionFilter = buildDocumentActionFilter(action);
    if (actionFilter) query.action = actionFilter;

    // 4. Time Range Filter: all_time | today | 7_days | specific_month | custom
    const appliedRange = (timeRange || '').toLowerCase();
    const now = new Date();

    if (appliedRange === 'today') {
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
      const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
      query.timestamp = { $gte: startOfToday, $lte: endOfToday };
    } else if (appliedRange === '7_days' || appliedRange === '7days') {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      query.timestamp = { $gte: sevenDaysAgo };
    } else if (appliedRange === 'specific_month' && month) {
      const [yearStr, monthStr] = month.split('-');
      const y = parseInt(yearStr, 10);
      const m = parseInt(monthStr, 10) - 1;
      const startOfMonth = new Date(Date.UTC(y, m, 1, 0, 0, 0, 0));
      const endOfMonth = new Date(Date.UTC(y, m + 1, 0, 23, 59, 59, 999));
      query.timestamp = { $gte: startOfMonth, $lte: endOfMonth };
    } else if (appliedRange === 'custom' || startDate || dateFrom) {
      const from = startDate || dateFrom;
      const to = endDate || dateTo;
      query.timestamp = {};
      if (from) {
        const s = new Date(from);
        s.setHours(0, 0, 0, 0);
        query.timestamp.$gte = s;
      }
      if (to) {
        const e = new Date(to);
        e.setHours(23, 59, 59, 999);
        query.timestamp.$lte = e;
      }
    }

    // 5. Sorting: newest (timestamp: -1) vs oldest (timestamp: 1)
    const sortParam = (sort || sortBy || '').toLowerCase();
    const sortOrder = sortParam === 'oldest' || sortParam === 'asc' ? 1 : -1;

    // 6. Single aggregation with $facet for pagination + count in 1 round trip
    const rawUserId = req.user?.id || req.user?._id;
    const logUserId = isValidObjectId(rawUserId) ? new mongoose.Types.ObjectId(rawUserId) : null;
    const [result] = await DocumentLog.aggregate([
      { $match: query },
      { $match: parkingLogVisibility(logUserId) },
      { $sort: { timestamp: sortOrder } },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [
            { $skip: skip },
            { $limit: pageSize },
            {
              $project: {
                _id: 0,
                fileId: 1,
                fileNumber: 1,
                userId: 1,
                userName: 1,
                userRole: 1,
                departmentId: 1,
                departmentName: 1,
                action: 1,
                details: 1,
                ipAddress: 1,
                timestamp: 1,
              },
            },
          ],
        },
      },
    ]);

    const total = result?.metadata?.[0]?.total || 0;
    const logs = result?.data || [];

    const formatted = formatPaginatedResponse({
      total,
      page,
      pageSize,
      data: logs,
    });

    res.status(200).json({
      ...formatted,
      timeRangeApplied: appliedRange || 'all_time',
      sortOrder: sortOrder === 1 ? 'oldest' : 'newest',
    });
  } catch (error) {
    next(error);
  }
};


/**
 * Get document and file counts for the current user (Department Admin, Employee, Super Admin)
 * GET /api/documents/my-counts
 * GET /api/documents/counts
 */
export const getMyDocumentCounts = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;
    const userObjId = isValidObjectId(userId) ? new mongoose.Types.ObjectId(userId) : userId;

    const scopeStages = buildDocumentScopePipelineStages({
      user: req.user,
      baseMatch: { status: { $ne: 'withdrawn' } },
      includeCreatedByForDeptAdmin: true,
    });

    // Single-roundtrip $facet aggregation on Document (with $lookup scoping & bounded forward lookups)
    const [docMetrics] = await Document.aggregate([
      ...scopeStages,
      {
        $facet: {
          totalAccessibleFiles: [
            { $count: 'count' },
          ],
          totalCreatedFiles: [
            { $match: { createdBy: userObjId } },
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
            { $match: { '_createdSentFwds.0': { $exists: false } } },
            { $count: 'count' },
          ],
          totalPendingUrgentFiles: [
            { $match: { status: { $nin: ['withdrawn', 'archived'] } } },
            ...buildUserForwardLookupStages({
              userObjId,
              statuses: ['sent', 'resend', 'receive'],
              reviewFilter: {
                $and: [
                  { priority: { $in: ['urgent', 'immediate', 'most_immediate'] } },
                  PENDING_REVIEW_FILTER,
                ],
              },
              as: '_pendingUrgentFwds',
            }),
            { $count: 'count' },
          ],
          totalPendingApprovalFiles: [
            { $match: { status: { $nin: ['withdrawn', 'archived'] } } },
            ...buildUserForwardLookupStages({
              userObjId,
              statuses: ['sent', 'resend', 'receive'],
              reviewFilter: PENDING_REVIEW_FILTER,
              as: '_pendingApprovalFwds',
            }),
            { $count: 'count' },
          ],
          totalApprovedfiles: [
            ...buildUserForwardLookupStages({
              userObjId,
              statuses: ['receive'],
              reviewFilter: { reviewStatus: 'approved' },
              as: '_approvedFwds',
            }),
            { $count: 'count' },
          ],
        },
      },
    ]);

    res.status(200).json({
      success: true,
      message: 'User document counts retrieved successfully',
      data: {
        totalAccessibleFiles: docMetrics?.totalAccessibleFiles?.[0]?.count || 0,
        totalCreatedFiles: docMetrics?.totalCreatedFiles?.[0]?.count || 0,
        totalPendingUrgentFiles: docMetrics?.totalPendingUrgentFiles?.[0]?.count || 0,
        totalPendingApprovalFiles: docMetrics?.totalPendingApprovalFiles?.[0]?.count || 0,
        totalApprovedfiles: docMetrics?.totalApprovedfiles?.[0]?.count || 0,
      },
    });
  } catch (error) {
    next(error);
  }
};


/**
 * Search & List Documents with Alphabetical Title Index (A-Z)
 * Projects strictly: fileNumber, fileName, fileSummary, fileDepartment, fileDate, fileStatus
 * GET /api/documents/alphabetical
 */
export const searchAndListDocumentsAlphabetical = async (req, res, next) => {
  try {
    const {
      letter,
      alphabet,
      createdDate,
      createdDateFrom,
      createdDateTo,
      search,
      text,
      subject,
      accessUserName,
      accessorName,
      userName,
      departmentId,
      priority,
      accessControl,
      fileNumber,
      accessorId,
      dateFrom,
      dateTo,
      sortAlphabetical,
      includeWithdrawn,
    } = req.query;

    const andConditions = [];

    // 1. Base status filter
    if (includeWithdrawn !== 'true') {
      andConditions.push({ status: { $ne: 'withdrawn' } });
    }

    // 2. Alphabetical Title Index (A-Z) Initial Letter Filter
    const chosenLetter = (letter || alphabet || '').trim();
    if (chosenLetter) {
      const escapedLetter = chosenLetter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      andConditions.push({ title: { $regex: `^${escapedLetter}`, $options: 'i' } });
    }

    // 3. Search text in subject or title
    const searchKeyword = (search || text || subject || '').trim();
    if (searchKeyword) {
      andConditions.push({
        $or: [
          { title: { $regex: searchKeyword, $options: 'i' } },
          { subject: { $regex: searchKeyword, $options: 'i' } },
        ],
      });
    }

    // 4. File Date Filter: Strictly matched against registrationDate (single day or date range)
    let appliedDateLabel = null;
    const rawSingleDate = (createdDate || req.query.fileDate || req.query.date || '').trim();
    const rawDateFrom = (createdDateFrom || dateFrom || '').trim();
    const rawDateTo = (createdDateTo || dateTo || '').trim();

    if (rawSingleDate) {
      const parsed = new Date(rawSingleDate);
      if (!isNaN(parsed.getTime())) {
        const utcStart = new Date(parsed);
        utcStart.setUTCHours(0, 0, 0, 0);
        const utcEnd = new Date(parsed);
        utcEnd.setUTCHours(23, 59, 59, 999);

        const locStart = new Date(parsed);
        locStart.setHours(0, 0, 0, 0);
        const locEnd = new Date(parsed);
        locEnd.setHours(23, 59, 59, 999);

        const minStart = new Date(Math.min(utcStart.getTime(), locStart.getTime()));
        const maxEnd = new Date(Math.max(utcEnd.getTime(), locEnd.getTime()));

        andConditions.push({
          registrationDate: { $gte: minStart, $lte: maxEnd },
        });
        appliedDateLabel = rawSingleDate;
      }
    } else if (rawDateFrom || rawDateTo) {
      const dateCond = {};
      if (rawDateFrom) {
        const dFrom = new Date(rawDateFrom);
        if (!isNaN(dFrom.getTime())) dateCond.$gte = dFrom;
      }
      if (rawDateTo) {
        const dTo = new Date(rawDateTo);
        if (!isNaN(dTo.getTime())) {
          if (rawDateTo.length === 10) dTo.setHours(23, 59, 59, 999);
          dateCond.$lte = dTo;
        }
      }
      if (Object.keys(dateCond).length > 0) {
        andConditions.push({ registrationDate: dateCond });
      }
    }

    // 5. Other scalar multi-filters
    if (fileNumber) {
      andConditions.push({ fileNumber: { $regex: fileNumber.trim(), $options: 'i' } });
    }

    if (priority) {
      andConditions.push({ priority: priority.toLowerCase() });
    }

    if (accessControl) {
      andConditions.push({ accessControl: accessControl.toLowerCase() });
    }

    if (dateFrom || dateTo) {
      const regDateCond = {};
      if (dateFrom) regDateCond.$gte = new Date(dateFrom);
      if (dateTo) regDateCond.$lte = new Date(dateTo);
      andConditions.push({ registrationDate: regDateCond });
    }

    const baseMatch = andConditions.length > 0 ? { $and: andConditions } : {};
    const targetUserName = (accessUserName || accessorName || userName || '').trim();

    const inboxOnly = String(req.query.scope || '').trim().toLowerCase() === 'inbox';
    const rawUserId = req.user.id || req.user._id;
    const parkingUserId = isValidObjectId(rawUserId) ? new mongoose.Types.ObjectId(rawUserId) : rawUserId;
    const scopeStages = buildDocumentScopePipelineStages({
      user: req.user,
      ...(inboxOnly ? { scope: 'inbox', includeCurrentHolder: true, employeeOwnScopeOnly: true } : {}),
      baseMatch,
      departmentId,
      accessorId,
      accessUserName: targetUserName,
      includeMinistryAdmin: true,
      includeCreatedByForDeptAdmin: true,
    });

    // 6. Sorting: Default to Alphabetical title (asc A-Z)
    let sortOptions = { title: 1 };
    if (sortAlphabetical === 'desc') {
      sortOptions = { title: -1 };
    } else if (sortAlphabetical === 'date_desc') {
      sortOptions = { registrationDate: -1, createdAt: -1 };
    }

    // 7. Pagination
    const { page, pageSize, skip } = getPaginationParams(req.query);

    // 8. Single-Roundtrip Aggregation Pipeline with $lookup scoping & $facet
    const [result] = await Document.aggregate([
      ...scopeStages,
      ...(inboxOnly ? excludeParkedDocuments(parkingUserId) : []),
      {
        $facet: {
          totalCount: [{ $count: 'total' }],
          paginatedData: [
            { $sort: sortOptions },
            { $skip: skip },
            { $limit: pageSize },
            {
              $lookup: {
                from: 'departments',
                localField: 'departmentId',
                foreignField: '_id',
                as: 'department',
                pipeline: [{ $project: { _id: 1, name: 1, code: 1 } }],
              },
            },
            { $unwind: { path: '$department', preserveNullAndEmptyArrays: true } },
            {
              $project: {
                _id: 0,
                fileId: '$_id',
                fileNumber: '$fileNumber',
                fileName: '$title',
                fileSummary: '$subject',
                fileDepartment: { $ifNull: ['$department.name', 'General'] },
                fileDate: '$registrationDate',
                fileStatus: '$status',
              },
            },
          ],
        },
      },
    ]);

    const total = result?.totalCount?.[0]?.total || 0;
    const documents = result?.paginatedData || [];

    const formatted = formatPaginatedResponse({
      total,
      page,
      pageSize,
      data: documents,
    });

    res.status(200).json({
      ...formatted,
      ...(chosenLetter ? { letter: chosenLetter.toUpperCase() } : {}),
      ...(appliedDateLabel ? { dateApplied: appliedDateLabel, createdDateApplied: appliedDateLabel } : {}),
    });
  } catch (error) {
    next(error);
  }
};


/**
 * PUT /api/documents/:id/contact
 * Create or update sender/contact details for an existing document.
 */
export const upsertDocumentContact = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { hasContactData, contactPayload, errorMessage } = parseAndValidateContactDetails(req.body);
    if (errorMessage) {
      return res.status(400).json({
        success: false,
        message: errorMessage,
      });
    }

    if (!hasContactData) {
      return res.status(400).json({
        success: false,
        message: 'At least one contact details field is required',
      });
    }

    const updatedContact = await DocumentContact.findOneAndUpdate(
      { documentId: id },
      { $set: { documentId: id, ...contactPayload } },
      { upsert: true, new: true, runValidators: true }
    );

    await recordDocumentLog({
      fileId: id,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'Contact Details Updated',
      details: `Updated contact details (${contactPayload.designationOrName || contactPayload.organization || 'Sender'})`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Document contact details saved successfully',
      data: updatedContact,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * GET /api/documents/:id/receipts/available
 * Search available Receipts to attach into this File's Table of Correspondences (TOC).
 */
export const getAvailableReceiptsForDocument = async (req, res, next) => {
  try {
    const document = req.document;
    const { year, search, nature } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 10, 100);

    let attachedNumbers = [];
    if (!isUnmockedOffline(DocumentReceipt, 'find')) {
      const q = DocumentReceipt.find({ documentId: document._id, status: 'attached' });
      attachedNumbers =
        typeof q?.distinct === 'function'
          ? await q.distinct('receiptNumber')
          : (await q || []).map((r) => r.receiptNumber).filter(Boolean);
    }

    const filter = { status: { $ne: 'closed' } };
    if (attachedNumbers.length > 0) {
      filter.receiptNumber = { $nin: attachedNumbers };
    }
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
    if (search && String(search).trim()) {
      const escapedSearch = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escapedSearch, 'i');
      filter.$or = [{ receiptNumber: regex }, { compNo: regex }, { subject: regex }];
    }

    const [result] = await Receipt.aggregate([
      { $match: filter },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [
            { $sort: { diaryDate: -1, createdAt: -1 } },
            { $skip: skip },
            { $limit: pageSize },
            {
              $project: {
                _id: 1,
                receiptNumber: 1,
                compNo: 1,
                nature: 1,
                subject: {
                  $let: {
                    vars: { text: { $ifNull: ['$subject', ''] } },
                    in: {
                      $cond: [
                        { $gt: [{ $strLenCP: '$$text' }, 15] },
                        { $concat: [{ $substrCP: ['$$text', 0, 15] }, '...'] },
                        '$$text',
                      ],
                    },
                  },
                },
              },
            },
          ],
        },
      },
    ]);

    const total = result?.metadata?.[0]?.total || 0;
    const receipts = result?.data || [];

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: receipts }));
  } catch (error) {
    next(error);
  }
};


/**
 * POST /api/documents/:id/receipts/attach-numbers
 * Attach one or more receipts (by receiptIds) with a required remark using DocumentReceipt.
 */
export const attachReceiptNumbersToFile = async (req, res, next) => {
  try {
    const document = req.document;
    const { receiptIds, receiptId, remark, remarks, markedAs = '' } = req.body || {};

    const rawIds = receiptIds !== undefined ? receiptIds : receiptId;
    const ids = [
      ...new Set(
        parseStringArray(rawIds)
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      ),
    ];

    if (ids.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one receiptId is required in receiptIds',
      });
    }

    const invalidId = ids.find((rid) => !isValidObjectId(rid));
    if (invalidId) {
      return res.status(400).json({
        success: false,
        message: `Invalid receiptId format: ${invalidId}`,
      });
    }

    const cleanRemark = String(remark !== undefined ? remark : remarks || '').trim();
    if (!cleanRemark) {
      return res.status(400).json({
        success: false,
        message: 'Remark is required when attaching receipts',
      });
    }
    if (cleanRemark.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Remark cannot exceed 1000 characters',
      });
    }

    const matchedReceipts = (await Receipt.find({ _id: { $in: ids } })) || [];
    if (matchedReceipts.length !== ids.length) {
      return res.status(404).json({
        success: false,
        message: 'One or more receipts were not found',
      });
    }

    const conflict = matchedReceipts.find(
      (r) => r.attachedToFileId && r.attachedToFileId.toString() !== document._id.toString()
    );
    if (conflict) {
      return res.status(409).json({
        success: false,
        message: `Receipt '${conflict.receiptNumber}' is already attached to another file`,
      });
    }

    const allNumbers = matchedReceipts.map((r) => String(r.receiptNumber || r._id).trim().toUpperCase());

    const existingAttachments = await DocumentReceipt.find({
      documentId: document._id,
      receiptNumber: { $in: allNumbers },
      status: 'attached',
    });

    if (existingAttachments.length > 0) {
      const dupList = existingAttachments.map((a) => a.receiptNumber).join(', ');
      return res.status(409).json({
        success: false,
        message: `Receipt(s) already attached to this file: ${dupList}`,
      });
    }

    const now = new Date();
    const userId = req.user.id || req.user._id;
    const cleanMarkedAs = String(markedAs || '').trim();

    const attachmentPayloads = matchedReceipts.map((r) => ({
      documentId: document._id,
      receiptId: r._id,
      receiptNumber: String(r.receiptNumber || r._id).trim().toUpperCase(),
      remark: cleanRemark,
      markedAs: cleanMarkedAs,
      attachedBy: userId,
      attachedOn: now,
      status: 'attached',
    }));

    const createdAttachments = await DocumentReceipt.insertMany(attachmentPayloads);

    const syncIds = matchedReceipts
      .filter((r) => !r.attachedToFileId || r.attachedToFileId.toString() === document._id.toString())
      .map((r) => r._id);
    if (syncIds.length > 0 && !isUnmockedOffline(Receipt, 'updateMany')) {
      await Receipt.updateMany(
        { _id: { $in: syncIds } },
        {
          $set: {
            attachedToFileId: document._id,
            attachedBy: userId,
            attachedOn: now,
            attachmentRemarks: cleanRemark,
            markedAs: cleanMarkedAs,
            status: 'attached',
          },
        }
      );
    }

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'Receipt Numbers Attached',
      details: `Attached receipt(s) [${allNumbers.join(', ')}] to file by ${req.user.name || req.user.email}. Remark: ${cleanRemark}`,
      req,
    });

    res.status(201).json({
      success: true,
      message: `${matchedReceipts.length} receipt(s) attached to file successfully`,
      data: createdAttachments,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * GET /api/documents/:id/receipts
 * List receipt numbers attached to a file (paginated).
 */
export const getDocumentReceipts = async (req, res, next) => {
  try {
    const document = req.document;
    const { status = 'attached' } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);

    const filter = { documentId: document._id };
    if (status && status !== 'all') {
      filter.status = status;
    }

    const [total, items] = await Promise.all([
      DocumentReceipt.countDocuments(filter),
      DocumentReceipt.find(filter)
        .sort({ attachedOn: -1, createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .populate('attachedBy', 'name email designation employeeId')
        .populate('receiptId', 'receiptNumber compNo subject nature fileUrl status')
        .lean(),
    ]);

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: items,
      })
    );
  } catch (error) {
    next(error);
  }
};


/**
 * DELETE /api/documents/:id/receipts/:attachmentId
 * Detach a receipt number entry from a file while preserving audit history.
 */
export const detachDocumentReceipt = async (req, res, next) => {
  try {
    const document = req.document;
    const { attachmentId } = req.params;
    const { remark = '', remarks = '' } = req.body || {};

    if (!isValidObjectId(attachmentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid attachmentId format',
      });
    }

    const attachment = await DocumentReceipt.findOne({
      _id: attachmentId,
      documentId: document._id,
      status: 'attached',
    });
    if (!attachment) {
      return res.status(404).json({
        success: false,
        message: 'Attached receipt entry not found for this file',
      });
    }

    const userId = req.user.id || req.user._id;
    const cleanDetachRemark = String(remark || remarks || '').trim();
    attachment.status = 'detached';
    attachment.detachedBy = userId;
    attachment.detachedAt = new Date();
    attachment.detachRemark = cleanDetachRemark;
    await attachment.save();

    if (attachment.receiptId && !isUnmockedOffline(Receipt, 'findById')) {
      const linkedReceipt = await Receipt.findById(attachment.receiptId);
      if (
        linkedReceipt &&
        linkedReceipt.attachedToFileId &&
        linkedReceipt.attachedToFileId.toString() === document._id.toString()
      ) {
        linkedReceipt.attachedToFileId = null;
        linkedReceipt.attachedBy = null;
        linkedReceipt.attachedOn = null;
        linkedReceipt.attachmentRemarks = '';
        linkedReceipt.markedAs = '';
        linkedReceipt.status = linkedReceipt.forwardedToUserId ? 'sent' : 'inbox';
        await linkedReceipt.save();
      }
    }

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'Receipt Number Detached',
      details: `Detached receipt number [${attachment.receiptNumber}] from file by ${req.user.name || req.user.email}.${cleanDetachRemark ? ` Remark: ${cleanDetachRemark}` : ''}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: `Receipt number '${attachment.receiptNumber}' detached successfully`,
      data: attachment,
    });
  } catch (error) {
    next(error);
  }
};


/**
 * GET /api/documents/:id/send-preview
 * Returns Current Green Note preview + Action & Priority dropdown options (e-Office Send Preview).
 */
export const getDocumentSendPreview = async (req, res, next) => {
  try {
    const document = req.document;
    let currentGreenNote = null;
    if (!isUnmockedOffline(DocumentSticky, 'findOne')) {
      currentGreenNote = await DocumentSticky.findOne({
        documentId: document._id,
        color: 'green',
      })
        .sort({ createdAt: -1 })
        .lean();
    }

    res.status(200).json({
      success: true,
      data: {
        document: {
          _id: document._id,
          fileNumber: document.fileNumber,
          compNo: document.compNo,
          title: document.title,
          subject: document.subject,
          nature: document.nature || 'electronic',
          fileType: document.fileType || 'non_sfs',
          departmentId: document.departmentId,
        },
        currentNote: currentGreenNote || null,
        dropdownOptions: {
          actions: DOCUMENT_OPTIONS.forward_action,
          priorities: DOCUMENT_OPTIONS.priority,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};


/**
 * Unified GET /api/documents
 * Dispatches between archived list, alphabetical index search, and standard list/search.
 */
export const getUnifiedDocuments = async (req, res, next) => {
  const {
    archived,
    status,
    letter,
    alphabet,
    createdDate,
    createdDateFrom,
    createdDateTo,
    accessUserName,
    accessorName,
    userName,
  } = req.query;

  if (String(archived).trim().toLowerCase() === 'true' || String(status).trim().toLowerCase() === 'archived') {
    return await listArchivedDocuments(req, res, next);
  }

  if (
    letter ||
    alphabet ||
    createdDate ||
    createdDateFrom ||
    createdDateTo ||
    accessUserName ||
    accessorName ||
    userName
  ) {
    return await searchAndListDocumentsAlphabetical(req, res, next);
  }

  return await searchAndListDocuments(req, res, next);
};

/**
 * Unified GET /api/documents/files/counts
 * - super_admin (unless ?scope=my): global document file review counts
 * - ministry_admin / department_admin / employee (or ?scope=my): user/department document counts
 */
export const getUnifiedDocumentCounts = async (req, res, next) => {
  const scope = String(req.query.scope || '').trim().toLowerCase();
  if (req.user?.role === 'super_admin' && scope !== 'my') {
    return await getDocumentFileCounts(req, res, next);
  }
  return await getMyDocumentCounts(req, res, next);
};

/**
 * Unified GET /api/documents/logs
 * - With ?documentId=<id>: per-document role-scoped audit logs
 * - Without ?documentId: role-scoped audit logs (super_admin: global, ministry_admin: ministry, department_admin: department, employee: own)
 */
export const getUnifiedDocumentLogs = async (req, res, next) => {
  const { documentId } = req.query;
  if (documentId !== undefined && String(documentId).trim() !== '') {
    req.params.id = String(documentId).trim();
    return await getDocumentLogs(req, res, next);
  }

  return await getAllDocumentLogs(req, res, next);
};

/**
 * Unified DELETE /api/documents/:id
 * Dispatches by ?scope=self|department|permanent or defaults by user role:
 * - super_admin -> permanentDelete
 * - department_admin -> departmentDelete
 * - employee / ministry_admin -> employeeSelfDelete
 */
export const deleteDocument = async (req, res, next) => {
  const role = req.user?.role;
  const requestedScope = req.query.scope !== undefined ? String(req.query.scope).trim().toLowerCase() : '';

  if (requestedScope && !['self', 'department', 'permanent'].includes(requestedScope)) {
    return res.status(400).json({
      success: false,
      message: "Invalid scope. Allowed values: 'self', 'department', 'permanent'",
    });
  }

  const targetScope =
    requestedScope ||
    (role === 'super_admin' ? 'permanent' : role === 'department_admin' ? 'department' : 'self');

  if (targetScope === 'permanent') {
    if (role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Strictly Super Admin only: Permanent file deletion requires super_admin role',
      });
    }
    return await permanentDelete(req, res, next);
  }

  if (role !== 'super_admin' && req.user?.permissions && req.user.permissions.canDeletePartial === false) {
    return res.status(403).json({
      success: false,
      message: 'Forbidden: Missing canDeletePartial permission',
    });
  }

  if (targetScope === 'department') {
    return await departmentDelete(req, res, next);
  }

  return await employeeSelfDelete(req, res, next);
};

/**
 * Update Document (PUT /api/documents/:id)
 * Requires canCreateFile permission + document canEdit access
 */
export const updateDocument = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID',
      });
    }

    const existingDoc = await Document.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!existingDoc) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    const uploadedFiles = [];
    if (req.files?.files && Array.isArray(req.files.files)) {
      uploadedFiles.push(...req.files.files);
    }
    if (req.files?.file && Array.isArray(req.files.file)) {
      uploadedFiles.push(...req.files.file);
    } else if (req.file) {
      uploadedFiles.push(req.file);
    }
    const logoFile = req.files?.logo?.[0];

    const {
      nature,
      fileType,
      title,
      fileTitle,
      subject,
      fileSubject,
      description,
      priority,
      filePriority,
      accessControl,
      targetAudience,
      registrationDate,
      fileDate,
      highlights,
      remarks,
      remark,
      openingRemarks,
      previousReferences,
      laterReferences,
      topHeadline,
      topSubHeadline,
      topOtherDetails,
      footerDetails,
      logoFileName,
      pageNumber,
      filePageNumber,
      language,
      mainCategory,
      main_category,
      subCategory,
      sub_category,
    } = req.body;

    const updates = {};

    const nextSubject = subject ?? fileSubject ?? description;
    if (nextSubject !== undefined) {
      const trimmedSubject = String(nextSubject).trim();
      if (!trimmedSubject) {
        return res.status(400).json({
          success: false,
          message: 'File subject or description cannot be empty',
        });
      }
      updates.subject = trimmedSubject;
      updates.description = trimmedSubject;
    }

    const nextTitle = title ?? fileTitle;
    if (nextTitle !== undefined) {
      const trimmedTitle = String(nextTitle).trim();
      if (!trimmedTitle) {
        return res.status(400).json({
          success: false,
          message: 'File title cannot be empty',
        });
      }
      updates.title = trimmedTitle;
    }

    if (priority !== undefined || filePriority !== undefined) {
      const chosenPriority = normalizePriority(priority || filePriority);
      if (!chosenPriority) {
        return res.status(400).json({
          success: false,
          message: `Invalid priority '${priority || filePriority}'. Allowed options: ${VALID_PRIORITIES.join(', ')}`,
        });
      }
      updates.priority = chosenPriority;
    }

    if (nature !== undefined) {
      const chosenNature = String(nature).toLowerCase().trim();
      if (!['electronic', 'physical'].includes(chosenNature)) {
        return res.status(400).json({
          success: false,
          message: "Invalid nature. Allowed options: 'electronic', 'physical'",
        });
      }
      updates.nature = chosenNature;
    }

    if (fileType !== undefined) {
      const chosenFileType = String(fileType).toLowerCase().trim();
      if (!['non_sfs', 'sfs'].includes(chosenFileType)) {
        return res.status(400).json({
          success: false,
          message: "Invalid fileType. Allowed options: 'non_sfs', 'sfs'",
        });
      }
      updates.fileType = chosenFileType;
    }

    if (accessControl !== undefined || targetAudience !== undefined) {
      const chosenAccess = String(accessControl || targetAudience).toLowerCase().trim();
      if (!VALID_ACCESS_CONTROLS.includes(chosenAccess)) {
        return res.status(400).json({
          success: false,
          message: `Invalid accessControl. Allowed options: ${VALID_ACCESS_CONTROLS.join(', ')}`,
        });
      }
      updates.accessControl = chosenAccess;
    }

    if (registrationDate !== undefined || fileDate !== undefined) {
      updates.registrationDate = registrationDate || fileDate;
    }
    if (pageNumber !== undefined || filePageNumber !== undefined) {
      updates.pageNumber = parseInt(pageNumber || filePageNumber, 10) || existingDoc.pageNumber || 1;
    }
    if (remarks !== undefined || remark !== undefined || openingRemarks !== undefined) {
      updates.openingRemarks = remarks ?? remark ?? openingRemarks;
    }
    if (highlights !== undefined) updates.highlights = highlights;
    if (previousReferences !== undefined) updates.previousReferences = previousReferences;
    if (laterReferences !== undefined) updates.laterReferences = laterReferences;
    if (topHeadline !== undefined) updates.topHeadline = topHeadline;
    if (topSubHeadline !== undefined) updates.topSubHeadline = topSubHeadline;
    if (topOtherDetails !== undefined) updates.topOtherDetails = topOtherDetails;
    if (footerDetails !== undefined) updates.footerDetails = footerDetails;
    if (language !== undefined) updates.language = language;
    if (mainCategory !== undefined || main_category !== undefined) {
      updates.mainCategory = mainCategory ?? main_category;
    }
    if (subCategory !== undefined || sub_category !== undefined) {
      updates.subCategory = subCategory ?? sub_category;
    }
    if (logoFile) {
      updates.logoFileName = logoFile.filename;
    } else if (logoFileName !== undefined) {
      updates.logoFileName = logoFileName;
    }

    const updatedDoc = await Document.findOneAndUpdate(
      { _id: id, isDeleted: { $ne: true } },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (uploadedFiles.length > 0) {
      const uploadTime = new Date();
      const uploaderId = req.user.id || req.user._id;
      const filePayloads = uploadedFiles.map((uFile) => {
        const moved = moveToDocumentFolder(uFile.path, updatedDoc._id, 'files');
        return {
          documentId: updatedDoc._id,
          uploadUserId: uploaderId,
          uploadTime,
          originalName: uFile.originalname || '',
          storedFilename: moved ? moved.filename : uFile.filename,
          filePath: moved ? moved.destPath : uFile.path,
          fileUrl: moved ? moved.fileUrl : `/uploads/${uFile.filename}`,
          mimeType: uFile.mimetype || '',
          fileSize: uFile.size || 0,
          pageNumber: updates.pageNumber || updatedDoc.pageNumber || 1,
          status: 'approve',
          approvedBy: uploaderId,
          approvedAt: uploadTime,
        };
      });
      await DocumentFile.insertMany(filePayloads, { ordered: false });
    }

    await DocumentLog.create({
      fileId: updatedDoc._id,
      fileNumber: updatedDoc.fileNumber || '',
      userId: req.user.id || req.user._id,
      userName: req.user.name || req.user.email || 'Unknown',
      userRole: req.user.role || 'user',
      departmentId: updatedDoc.departmentId || req.user.departmentId || null,
      action: 'updated',
      details: `Document ${updatedDoc.fileNumber || updatedDoc._id} updated`,
    });

    return res.status(200).json({
      success: true,
      message: 'Document updated successfully',
      data: updatedDoc,
    });
  } catch (err) {
    next(err);
  }
};


/**
 * Review (Approve / Reject) whole document by the receiver
 * PATCH /api/documents/:id/review
 */
export const reviewDocument = async (req, res, next) => {
  try {
    const document = req.document;
    const { status, remarks } = req.body;

    if (!status || !['approved', 'rejected'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Status must be either "approved" or "rejected"',
      });
    }

    const cleanRemarks = typeof remarks === 'string' ? remarks.trim() : '';
    if (status === 'rejected' && !cleanRemarks) {
      return res.status(400).json({
        success: false,
        message: 'remarks is required when status is "rejected"',
      });
    }
    if (cleanRemarks.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'remarks must not exceed 1000 characters',
      });
    }

    if (['withdrawn', 'archived'].includes(document.status)) {
      return res.status(400).json({
        success: false,
        message: `Cannot review a document that is ${document.status}`,
      });
    }

    const currentUserId = (req.user.id || req.user._id).toString();

    const receivedForward = await DocumentForward.findOne({
      documentId: document._id,
      status: 'receive',
      isDeletedForDept: false,
      $or: [{ receivedBy: currentUserId }, { targetUserId: currentUserId }],
    })
      .sort({ receivedTime: -1, forwardedAt: -1, createdAt: -1 })
      .select('forwardedBy targetUserId receivedBy reviewStatus')
      .lean();

    if (!receivedForward) {
      const pendingForward = await DocumentForward.findOne({
        documentId: document._id,
        status: { $in: ['sent', 'resend'] },
        isDeletedForDept: false,
        $or: [
          { targetUserId: currentUserId },
          ...(req.user.departmentId
            ? [{ targetDepartmentId: req.user.departmentId, targetUserId: null }]
            : []),
        ],
      })
        .select('_id')
        .lean();
      if (pendingForward) {
        return res.status(400).json({
          success: false,
          message: 'Please receive the forwarded document before approving or rejecting it',
        });
      }
      return res.status(403).json({
        success: false,
        message: 'Only a receiving officer can approve or reject this document',
      });
    }

    if (receivedForward.reviewStatus && receivedForward.reviewStatus !== 'pending') {
      return res.status(409).json({
        success: false,
        message: `You have already ${receivedForward.reviewStatus} this document for this forward`,
      });
    }

    const now = new Date();
    const updatedForward = await DocumentForward.findOneAndUpdate(
      {
        _id: receivedForward._id,
        $or: [{ reviewStatus: 'pending' }, { reviewStatus: { $exists: false } }, { reviewStatus: null }],
      },
      {
        $set: {
          reviewStatus: status,
          reviewedBy: currentUserId,
          reviewedAt: now,
          reviewRemarks: cleanRemarks,
        },
      },
      { new: true }
    );

    if (!updatedForward) {
      return res.status(409).json({
        success: false,
        message: 'This forwarded document step has already been reviewed',
      });
    }

    const reviewerLabel = req.user.name || req.user.email || 'Receiver';
    await recordDocumentLog({
      documentId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: status === 'approved' ? 'DOCUMENT_APPROVED' : 'DOCUMENT_REJECTED',
      details: `Document ${status} by ${reviewerLabel}${cleanRemarks ? ` (Remarks: ${cleanRemarks})` : ''}`,
      req,
    });

    if (!isUnmockedOffline(Notification, 'insertMany')) {
      const notifyTargets = new Set();
      if (document.createdBy && document.createdBy.toString() !== currentUserId) {
        notifyTargets.add(document.createdBy.toString());
      }
      if (
        receivedForward?.forwardedBy &&
        receivedForward.forwardedBy.toString() !== currentUserId
      ) {
        notifyTargets.add(receivedForward.forwardedBy.toString());
      }

      if (notifyTargets.size > 0) {
        const actionLabel = status === 'approved' ? 'Approved' : 'Rejected';
        const notifPayloads = Array.from(notifyTargets).map((userId) => ({
          title: `Document ${actionLabel}: ${document.fileNumber || document.title}`,
          message: `Document "${document.title}" has been ${status} by ${reviewerLabel}.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`,
          fileReferenceNumber: document.fileNumber || '',
          fileReferenceId: document._id,
          priority: toNotificationPriority(document.priority),
          broadcast: 'specific_user',
          targetUser: userId,
          createdBy: currentUserId,
          classification: 'Workflow Directive',
          status: 'active',
        }));
        await Notification.insertMany(notifPayloads, { ordered: false }).catch((err) => {
          console.warn('Warning creating document review notifications:', err.message);
        });
      }
    }

    return res.status(200).json({
      success: true,
      message: `Document ${status} successfully`,
    });
  } catch (error) {
    next(error);
  }
};


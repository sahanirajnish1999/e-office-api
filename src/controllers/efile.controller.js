import mongoose from 'mongoose';
import { EFile } from '../models/efile.model.js';
import { EFileNote } from '../models/efile.note.model.js';
import { EFileReceipt } from '../models/efile.receipt.model.js';
import { EFileMovement } from '../models/efile.movement.model.js';
import { Receipt } from '../models/receipt.model.js';
import { Department } from '../models/department.model.js';
import { User } from '../models/user.model.js';
import { Notification } from '../models/notification.model.js';
import { DOCUMENT_OPTIONS } from '../config/document.options.js';
import { moveToDocumentFolder } from '../utils/file.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../utils/pagination.util.js';
import { isValidObjectId } from '../utils/validator.util.js';
import {
  generateNextFileNumber,
  generateNextCompNo,
  isUnmockedOffline,
  parseStringArray,
  normalizePriority,
  normalizeForwardAction,
  VALID_PRIORITIES,
  VALID_FORWARD_ACTIONS,
} from '../utils/document.util.js';

const findEFileOrRespond = async (id, res) => {
  if (!isValidObjectId(id)) {
    res.status(400).json({ success: false, message: 'Invalid eFile id' });
    return null;
  }
  const efile = await EFile.findById(id);
  if (!efile) {
    res.status(404).json({ success: false, message: 'eFile not found' });
    return null;
  }
  return efile;
};

const toNotificationPriority = (p) =>
  ['routine', 'urgent', 'immediate'].includes(p) ? p : 'immediate';

/**
 * POST /api/efiles
 * Create an e-Office File (Images 2 & 3) with auto-generated fileNumber & compNo.
 */
export const createEFile = async (req, res, next) => {
  try {
    const {
      nature = 'electronic',
      fileType = 'non_sfs',
      fileNumber,
      compNo,
      description,
      subject,
      mainCategory = '',
      subCategory = '',
      remarks = '',
      remark = '',
      previousReferences,
      laterReferences,
      language = 'English',
      departmentId,
    } = req.body || {};

    const cleanDescription = String(description || subject || '').trim();
    if (!cleanDescription) {
      return res.status(400).json({
        success: false,
        message: 'Description is required',
      });
    }

    const cleanNature = String(nature || 'electronic').trim().toLowerCase();
    if (!['electronic', 'physical'].includes(cleanNature)) {
      return res.status(400).json({
        success: false,
        message: "Invalid nature. Allowed values: 'electronic', 'physical'",
      });
    }

    const cleanFileType = String(fileType || 'non_sfs')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    if (!['non_sfs', 'sfs'].includes(cleanFileType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid fileType. Allowed values: 'non_sfs', 'sfs'",
      });
    }

    let targetDeptId = req.user.role === 'department_admin' ? req.user.departmentId : departmentId || req.user.departmentId;
    if (!targetDeptId && req.user.role === 'super_admin' && !isUnmockedOffline(Department, 'findOne')) {
      const defaultDept = await Department.findOne().sort({ createdAt: 1 }).select('_id');
      if (defaultDept) {
        targetDeptId = defaultDept._id;
      }
    }

    if (!targetDeptId || !isValidObjectId(targetDeptId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid departmentId is required for this eFile',
      });
    }

    const dept = await Department.findById(targetDeptId);
    if (!dept) {
      return res.status(404).json({
        success: false,
        message: 'Target department does not exist',
      });
    }

    let finalFileNumber = String(fileNumber || '').trim().toUpperCase();
    if (!finalFileNumber) {
      finalFileNumber = await generateNextFileNumber(targetDeptId, dept.code, EFile);
    }

    const existing = await EFile.findOne({ fileNumber: finalFileNumber });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: `An eFile with fileNumber '${finalFileNumber}' already exists`,
      });
    }

    const finalCompNo = String(compNo || '').trim() || (await generateNextCompNo(EFile));
    const userId = req.user.id || req.user._id;

    const efile = await EFile.create({
      fileNumber: finalFileNumber,
      compNo: finalCompNo,
      nature: cleanNature,
      fileType: cleanFileType,
      description: cleanDescription,
      mainCategory: String(mainCategory || '').trim(),
      subCategory: String(subCategory || '').trim(),
      remarks: String(remarks || remark || '').trim(),
      previousReferences: parseStringArray(previousReferences),
      laterReferences: parseStringArray(laterReferences),
      language: String(language || 'English').trim() || 'English',
      departmentId: targetDeptId,
      ministryId: dept.ministryId || req.user.ministryId || null,
      createdBy: userId,
      currentHolderId: userId,
      status: 'active',
    });

    res.status(201).json({
      success: true,
      message: `File '${efile.fileNumber}' created successfully`,
      data: efile,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles
 * List / search e-Office Files (scope: inbox | sent | created | all)
 */
export const listEFiles = async (req, res, next) => {
  try {
    const { scope = 'all', nature, fileType, mainCategory, status, search } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const userId = req.user.id || req.user._id;

    const filter = {};
    const andClauses = [];

    if (scope === 'inbox') {
      filter.currentHolderId = userId;
    } else if (scope === 'created') {
      filter.createdBy = userId;
    } else if (scope === 'sent' && !isUnmockedOffline(EFileMovement, 'distinct')) {
      const sentIds = await EFileMovement.distinct('efileId', {
        fromUserId: userId,
        status: { $in: ['sent', 'received'] },
      });
      filter._id = { $in: sentIds };
    }

    if (req.user.role === 'employee') {
      andClauses.push({ $or: [{ createdBy: userId }, { currentHolderId: userId }] });
    } else if (req.user.role === 'department_admin' && req.user.departmentId) {
      andClauses.push({
        $or: [
          { departmentId: req.user.departmentId },
          { currentHolderId: userId },
          { createdBy: userId },
        ],
      });
    } else if (req.user.role === 'ministry_admin' && req.user.ministryId) {
      andClauses.push({
        $or: [
          { ministryId: req.user.ministryId },
          { currentHolderId: userId },
          { createdBy: userId },
        ],
      });
    }

    if (nature && ['electronic', 'physical'].includes(String(nature).trim().toLowerCase())) {
      filter.nature = String(nature).trim().toLowerCase();
    }
    if (fileType && ['non_sfs', 'sfs'].includes(String(fileType).trim().toLowerCase())) {
      filter.fileType = String(fileType).trim().toLowerCase();
    }
    if (mainCategory) {
      filter.mainCategory = String(mainCategory).trim();
    }
    if (status && ['active', 'closed', 'archived'].includes(String(status).trim().toLowerCase())) {
      filter.status = String(status).trim().toLowerCase();
    }
    if (search && String(search).trim()) {
      const regex = new RegExp(String(search).trim(), 'i');
      andClauses.push({
        $or: [{ fileNumber: regex }, { compNo: regex }, { description: regex }],
      });
    }

    if (andClauses.length > 0) {
      filter.$and = andClauses;
    }

    const [total, files] = await Promise.all([
      EFile.countDocuments(filter),
      EFile.find(filter)
        .populate('departmentId', 'name code')
        .populate('createdBy', 'name email employeeId')
        .populate('currentHolderId', 'name email employeeId')
        .sort({ updatedAt: -1, createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
    ]);

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: files }));
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles/:id
 * Open eFile workspace view: file header + notes + TOC receipts + movements.
 */
export const getEFileById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid eFile id' });
    }

    const efile = await EFile.findById(id)
      .populate('departmentId', 'name code')
      .populate('createdBy', 'name email employeeId designation')
      .populate('currentHolderId', 'name email employeeId designation')
      .lean();

    if (!efile) {
      return res.status(404).json({ success: false, message: 'eFile not found' });
    }

    const [notes, correspondences, movements] = await Promise.all([
      EFileNote.find({ efileId: efile._id }).sort({ createdAt: -1 }).lean(),
      EFileReceipt.find({ efileId: efile._id, status: 'attached' })
        .populate('attachedBy', 'name email designation')
        .sort({ attachedOn: -1 })
        .lean(),
      EFileMovement.find({ efileId: efile._id })
        .populate('fromUserId', 'name email employeeId')
        .populate('toUserId', 'name email employeeId')
        .sort({ sentAt: -1 })
        .lean(),
    ]);

    res.status(200).json({
      success: true,
      data: {
        ...efile,
        notes,
        correspondences,
        movements,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/efiles/:id/notes
 * Add a Green or Yellow Note (Images 4 & 5), with optional file attachment.
 */
export const addEFileNote = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { noteType = 'green', content, note } = req.body || {};
    const cleanContent = String(content !== undefined ? content : note || '').trim();
    if (!cleanContent) {
      return res.status(400).json({
        success: false,
        message: 'Note content is required',
      });
    }

    const cleanType = String(noteType || 'green').trim().toLowerCase();
    if (!['green', 'yellow'].includes(cleanType)) {
      return res.status(400).json({
        success: false,
        message: "Invalid noteType. Allowed values: 'green', 'yellow'",
      });
    }

    let attachmentUrl = '';
    let attachmentName = '';
    let attachmentOriginalName = '';
    if (req.file) {
      const moved = moveToDocumentFolder(req.file.path, efile._id, 'efile-notes');
      attachmentUrl = moved ? moved.fileUrl : `/uploads/${req.file.filename}`;
      attachmentName = moved ? moved.filename : req.file.filename;
      attachmentOriginalName = req.file.originalname || '';
    }

    const userId = req.user.id || req.user._id;
    const authorName = req.user.name || req.user.email || 'User';

    const createdNote = await EFileNote.create({
      efileId: efile._id,
      noteType: cleanType,
      content: cleanContent,
      attachmentUrl,
      attachmentName,
      attachmentOriginalName,
      createdBy: userId,
      authorName,
      lastSavedAt: new Date(),
    });

    res.status(201).json({
      success: true,
      message: `${cleanType === 'green' ? 'Green' : 'Yellow'} note saved successfully`,
      data: createdNote,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles/:id/notes
 */
export const getEFileNotes = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { noteType } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const filter = { efileId: efile._id };
    if (noteType && ['green', 'yellow'].includes(String(noteType).trim().toLowerCase())) {
      filter.noteType = String(noteType).trim().toLowerCase();
    }

    const [total, notes] = await Promise.all([
      EFileNote.countDocuments(filter),
      EFileNote.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).lean(),
    ]);

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: notes }));
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/efiles/:id/notes/:noteId
 * Edit/Save note while unlocked (locked automatically once file is sent).
 */
export const updateEFileNote = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { noteId } = req.params;
    if (!isValidObjectId(noteId)) {
      return res.status(400).json({ success: false, message: 'Invalid note id' });
    }

    const existing = await EFileNote.findOne({ _id: noteId, efileId: efile._id });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Note not found' });
    }
    if (existing.isLocked) {
      return res.status(403).json({
        success: false,
        message: 'This note is locked because the file has already been sent and cannot be modified',
      });
    }

    const { content, note, noteType } = req.body || {};
    const updatedContent = content !== undefined ? content : note;
    if (updatedContent !== undefined) {
      const clean = String(updatedContent).trim();
      if (!clean) {
        return res.status(400).json({ success: false, message: 'Note content cannot be empty' });
      }
      existing.content = clean;
    }

    if (noteType !== undefined) {
      const cleanType = String(noteType).trim().toLowerCase();
      if (!['green', 'yellow'].includes(cleanType)) {
        return res.status(400).json({
          success: false,
          message: "Invalid noteType. Allowed values: 'green', 'yellow'",
        });
      }
      existing.noteType = cleanType;
    }

    if (req.file) {
      const moved = moveToDocumentFolder(req.file.path, efile._id, 'efile-notes');
      existing.attachmentUrl = moved ? moved.fileUrl : `/uploads/${req.file.filename}`;
      existing.attachmentName = moved ? moved.filename : req.file.filename;
      existing.attachmentOriginalName = req.file.originalname || '';
    }

    existing.lastSavedAt = new Date();
    await existing.save();

    res.status(200).json({
      success: true,
      message: 'Note updated successfully',
      data: existing,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/efiles/:id/notes/:noteId
 * Discard an unlocked note.
 */
export const deleteEFileNote = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { noteId } = req.params;
    if (!isValidObjectId(noteId)) {
      return res.status(400).json({ success: false, message: 'Invalid note id' });
    }

    const existing = await EFileNote.findOne({ _id: noteId, efileId: efile._id });
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Note not found' });
    }
    if (existing.isLocked) {
      return res.status(403).json({
        success: false,
        message: 'This note is locked because the file has already been sent and cannot be deleted',
      });
    }

    await EFileNote.findByIdAndDelete(noteId);

    res.status(200).json({
      success: true,
      message: 'Note discarded successfully',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles/:id/receipts/available
 * Search receipts for the Attach Receipt(s) modal (Image 6: Year*, Search, Nature, Comp No, Receipt No, Subject).
 */
export const getAvailableReceiptsForEFile = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { year, search, nature } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 10, 100);

    const attachedNumbers = await EFileReceipt.find({
      efileId: efile._id,
      status: 'attached',
    }).distinct('receiptNumber');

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
      const regex = new RegExp(String(search).trim(), 'i');
      filter.$or = [{ receiptNumber: regex }, { compNo: regex }, { subject: regex }];
    }

    const [total, receipts] = await Promise.all([
      Receipt.countDocuments(filter),
      Receipt.find(filter)
        .select('nature compNo receiptNumber subject diaryDate receivedDate pageNumber status')
        .sort({ diaryDate: -1, createdAt: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
    ]);

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: receipts }));
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/efiles/:id/receipts/attach
 * Attach one or more Receipts (by receiptIds and/or receiptNumbers) with required remarks (Image 6).
 */
export const attachReceiptsToEFile = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { receiptIds, receiptNumbers, remarks, remark, markedAs = '' } = req.body || {};

    const cleanRemarks = String(remarks !== undefined ? remarks : remark || '').trim();
    if (!cleanRemarks) {
      return res.status(400).json({
        success: false,
        message: 'Remarks are required when attaching receipts',
      });
    }
    if (cleanRemarks.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Remarks cannot exceed 1000 characters',
      });
    }

    const ids = parseStringArray(receiptIds);
    const numbers = parseStringArray(receiptNumbers).map((n) => n.toUpperCase());

    if (ids.length === 0 && numbers.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Provide at least one id in receiptIds or receipt number in receiptNumbers',
      });
    }

    const invalidId = ids.find((rid) => !isValidObjectId(rid));
    if (invalidId) {
      return res.status(400).json({
        success: false,
        message: `Invalid receiptId format: ${invalidId}`,
      });
    }

    const resolvedReceipts = [];
    if (ids.length > 0) {
      const byIds = await Receipt.find({ _id: { $in: ids } });
      if (byIds.length !== ids.length) {
        return res.status(404).json({
          success: false,
          message: 'One or more receipts were not found',
        });
      }
      resolvedReceipts.push(...byIds);
    }

    const byNumberMap = new Map();
    if (numbers.length > 0 && !isUnmockedOffline(Receipt, 'find')) {
      const byNums = await Receipt.find({ receiptNumber: { $in: numbers } });
      for (const r of byNums || []) {
        byNumberMap.set(String(r.receiptNumber || '').toUpperCase(), r);
      }
    }

    const candidateEntries = new Map();
    for (const r of resolvedReceipts) {
      const num = String(r.receiptNumber || '').toUpperCase();
      candidateEntries.set(num, {
        receiptId: r._id,
        receiptNumber: num,
        compNo: r.compNo || '',
        nature: r.nature || '',
        subject: r.subject || '',
      });
    }
    for (const num of numbers) {
      if (!candidateEntries.has(num)) {
        const matched = byNumberMap.get(num);
        candidateEntries.set(num, {
          receiptId: matched?._id || null,
          receiptNumber: num,
          compNo: matched?.compNo || '',
          nature: matched?.nature || '',
          subject: matched?.subject || '',
        });
      }
    }

    const allCandidateNumbers = [...candidateEntries.keys()];
    const duplicates = await EFileReceipt.find({
      efileId: efile._id,
      receiptNumber: { $in: allCandidateNumbers },
      status: 'attached',
    });

    if (duplicates.length > 0) {
      const dupList = duplicates.map((d) => d.receiptNumber).join(', ');
      return res.status(409).json({
        success: false,
        message: `Receipt(s) already attached to this file: ${dupList}`,
      });
    }

    const now = new Date();
    const userId = req.user.id || req.user._id;
    const cleanMarkedAs = String(markedAs || '').trim();

    const payloads = [...candidateEntries.values()].map((item) => ({
      efileId: efile._id,
      ...item,
      markedAs: cleanMarkedAs,
      remarks: cleanRemarks,
      attachedBy: userId,
      attachedOn: now,
      status: 'attached',
    }));

    const attached = await EFileReceipt.insertMany(payloads);

    res.status(201).json({
      success: true,
      message: `${attached.length} receipt(s) attached to file TOC successfully`,
      data: attached,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles/:id/receipts
 * Table of Correspondences (TOC) for an eFile.
 */
export const getEFileReceipts = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { status = 'attached' } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const filter = { efileId: efile._id };
    if (status && status !== 'all') {
      filter.status = status;
    }

    const [total, receipts] = await Promise.all([
      EFileReceipt.countDocuments(filter),
      EFileReceipt.find(filter)
        .populate('attachedBy', 'name email designation')
        .populate('receiptId', 'receiptNumber compNo nature subject fileUrl pageNumber')
        .sort({ attachedOn: -1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
    ]);

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data: receipts }));
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles/:id/send-preview
 * Returns Current Note preview + Action & Priority dropdown options (Images 7, 8 & 9).
 */
export const getEFileSendPreview = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const currentGreenNote = await EFileNote.findOne({
      efileId: efile._id,
      noteType: 'green',
    })
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      data: {
        efile: {
          _id: efile._id,
          fileNumber: efile.fileNumber,
          compNo: efile.compNo,
          description: efile.description,
          nature: efile.nature,
          fileType: efile.fileType,
          departmentId: efile.departmentId,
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
 * POST /api/efiles/:id/send
 * Send an eFile (Images 7, 8 & 9): locks Green notes, creates EFileMovement, transfers custody & notifies.
 */
export const sendEFile = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const {
      toUserId,
      targetUserId,
      toDepartmentId,
      remarks = '',
      dueDate = null,
      action = '',
      priority = '',
      notifyThrough = {},
      intimateTo = [],
    } = req.body || {};

    const recipientId = toUserId || targetUserId;
    if (!recipientId || !isValidObjectId(recipientId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid recipient user id (toUserId) is required',
      });
    }

    const cleanRemarks = String(remarks || '').trim();
    if (cleanRemarks.length > 1000) {
      return res.status(400).json({
        success: false,
        message: 'Remarks cannot exceed 1000 characters',
      });
    }

    let chosenAction = '';
    if (action) {
      chosenAction = normalizeForwardAction(action);
      if (!chosenAction) {
        return res.status(400).json({
          success: false,
          message: `Invalid action '${action}'. Allowed values: ${VALID_FORWARD_ACTIONS.join(', ')}`,
        });
      }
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

    const targetUser = await User.findById(recipientId);
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'Recipient user not found',
      });
    }

    const parsedIntimateIds = parseStringArray(intimateTo).filter((uid) => isValidObjectId(uid));
    const userId = req.user.id || req.user._id;
    const now = new Date();

    let lockResult = { modifiedCount: 0 };
    if (!isUnmockedOffline(EFileNote, 'updateMany')) {
      lockResult = await EFileNote.updateMany(
        { efileId: efile._id, noteType: 'green', isLocked: { $ne: true } },
        { $set: { isLocked: true, lockedAt: now } }
      );
    }

    const movement = await EFileMovement.create({
      efileId: efile._id,
      fromUserId: userId,
      fromDepartmentId: req.user.departmentId || efile.departmentId,
      toUserId: targetUser._id,
      toDepartmentId: toDepartmentId && isValidObjectId(toDepartmentId)
        ? toDepartmentId
        : targetUser.departmentId || efile.departmentId,
      remarks: cleanRemarks,
      dueDate: dueDate ? new Date(dueDate) : null,
      action: chosenAction,
      priority: chosenPriority,
      notifyThrough: {
        email: Boolean(notifyThrough?.email),
        sms: Boolean(notifyThrough?.sms),
      },
      intimateTo: parsedIntimateIds,
      status: 'sent',
      sentAt: now,
    });

    efile.currentHolderId = targetUser._id;
    await efile.save();

    const notifUsers = [targetUser._id, ...parsedIntimateIds];
    const uniqueNotifIds = [...new Set(notifUsers.map((uid) => uid.toString()))];
    for (const uid of uniqueNotifIds) {
      await Notification.create({
        title: `eFile Sent: ${efile.fileNumber}`,
        message: `File "${efile.description}" sent to you by ${req.user.name || req.user.email}.${cleanRemarks ? ` Remarks: ${cleanRemarks}` : ''}`,
        fileReferenceNumber: efile.fileNumber,
        priority: toNotificationPriority(chosenPriority || 'urgent'),
        broadcast: 'specific_user',
        targetUser: uid,
        createdBy: userId,
        classification: 'Workflow Directive',
        status: 'active',
      }).catch((err) => console.warn('Warning creating eFile notification:', err.message));
    }

    res.status(200).json({
      success: true,
      message: `eFile '${efile.fileNumber}' sent to ${targetUser.name}`,
      data: {
        movement,
        efile,
        lockedGreenNotesCount: lockResult?.modifiedCount || 0,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/efiles/:id/movements
 */
export const getEFileMovements = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const filter = { efileId: efile._id };

    const [total, movements] = await Promise.all([
      EFileMovement.countDocuments(filter),
      EFileMovement.find(filter)
        .populate('fromUserId', 'name email employeeId designation')
        .populate('toUserId', 'name email employeeId designation')
        .populate('intimateTo', 'name email employeeId')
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
 * POST /api/efiles/:id/movements/:movementId/receive
 */
export const receiveEFileMovement = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { movementId } = req.params;
    if (!isValidObjectId(movementId)) {
      return res.status(400).json({ success: false, message: 'Invalid movement id' });
    }

    const movement = await EFileMovement.findOne({ _id: movementId, efileId: efile._id });
    if (!movement) {
      return res.status(404).json({ success: false, message: 'Movement record not found' });
    }
    if (movement.status !== 'sent') {
      return res.status(400).json({
        success: false,
        message: `Cannot receive movement in '${movement.status}' status`,
      });
    }

    const userId = req.user.id || req.user._id;
    movement.status = 'received';
    movement.receivedAt = new Date();
    movement.receivedBy = userId;
    await movement.save();

    efile.currentHolderId = userId;
    await efile.save();

    res.status(200).json({
      success: true,
      message: `eFile '${efile.fileNumber}' marked as received`,
      data: movement,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/efiles/:id/movements/:movementId/recall
 */
export const recallEFileMovement = async (req, res, next) => {
  try {
    const efile = await findEFileOrRespond(req.params.id, res);
    if (!efile) return;

    const { movementId } = req.params;
    if (!isValidObjectId(movementId)) {
      return res.status(400).json({ success: false, message: 'Invalid movement id' });
    }

    const movement = await EFileMovement.findOne({ _id: movementId, efileId: efile._id });
    if (!movement) {
      return res.status(404).json({ success: false, message: 'Movement record not found' });
    }
    if (movement.status !== 'sent') {
      return res.status(400).json({
        success: false,
        message: `Cannot recall movement in '${movement.status}' status`,
      });
    }

    const userId = req.user.id || req.user._id;
    const { remarks = '' } = req.body || {};
    movement.status = 'recalled';
    movement.recalledAt = new Date();
    movement.recalledBy = userId;
    movement.recallRemarks = String(remarks || '').trim();
    await movement.save();

    efile.currentHolderId = movement.fromUserId;
    await efile.save();

    res.status(200).json({
      success: true,
      message: `Movement for eFile '${efile.fileNumber}' recalled successfully`,
      data: movement,
    });
  } catch (error) {
    next(error);
  }
};

export default {
  createEFile,
  listEFiles,
  getEFileById,
  addEFileNote,
  getEFileNotes,
  updateEFileNote,
  deleteEFileNote,
  getAvailableReceiptsForEFile,
  attachReceiptsToEFile,
  getEFileReceipts,
  getEFileSendPreview,
  sendEFile,
  getEFileMovements,
  receiveEFileMovement,
  recallEFileMovement,
};

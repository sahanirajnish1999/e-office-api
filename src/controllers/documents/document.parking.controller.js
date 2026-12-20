import mongoose from 'mongoose';
import { Document } from '../../models/documents/document.model.js';
import DocumentParking from '../../models/documents/document.parking.model.js';
import { buildDocumentScopePipelineStages } from '../../utils/documents/document.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';

const userIdOf = (req) => new mongoose.Types.ObjectId(req.user.id || req.user._id);
const fail = (res, status, message) => res.status(status).json({ success: false, message });
const validDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00.000Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
};
const validDueDate = (value) => {
  const date = validDate(value);
  const today = new Date().toISOString().slice(0, 10);
  return date && value >= today ? date : null;
};
const getRemarks = (value) => typeof value === 'string' ? value.trim() : '';
const formatDate = (date) => (date instanceof Date ? date.toISOString().slice(0, 10) : String(date));
const logParking = async (req, action, details) => Boolean(await recordDocumentLog({
  fileId: req.document._id,
  fileNumber: req.document.fileNumber,
  user: req.user,
  action,
  details,
  req,
}));

const logWarning = (recorded) => recorded ? {} : {
  warning: 'Parking was updated, but the document activity log could not be saved.',
};

// Reuse the same access scope that builds the existing Inbox.
const inboxScope = (req, baseMatch = {}) => buildDocumentScopePipelineStages({
  user: req.user,
  baseMatch,
  scope: 'inbox',
  includeMinistryAdmin: true,
  includeCurrentHolder: true,
  employeeOwnScopeOnly: true,
});

export const parkFile = async (req, res, next) => {
  try {
    const due = validDueDate(req.body?.parkingDueDate);
    const remarks = getRemarks(req.body?.remarks);
    if (!due || !remarks) return fail(res, 400, 'Valid parkingDueDate and remarks are required');
    const userId = userIdOf(req);
    const documentId = req.document._id;
    const [inboxFile] = await Document.aggregate([
      ...inboxScope(req, { _id: documentId }),
      { $project: { nature: 1, currentHolderId: 1 } },
      { $limit: 1 },
    ]);
    if (!inboxFile) return fail(res, 409, 'File is not in your Inbox');
    if (inboxFile.nature === 'physical' && String(inboxFile.currentHolderId) !== String(userId)) {
      return fail(res, 409, 'Physical file must be received before parking');
    }
    const parking = await DocumentParking.create({
      documentId, userId, parkingDueDate: due, remarks,
    });
    const logged = await logParking(
      req,
      'FILE_PARKED',
      `File parked until ${formatDate(due)}. Remarks: ${remarks}`
    );
    return res.status(201).json({ success: true, data: parking, ...logWarning(logged) });
  } catch (error) {
    if (error?.code === 11000) return fail(res, 409, 'File is already parked');
    next(error);
  }
};

export const updateParkingDueDate = async (req, res, next) => {
  try {
    const due = validDueDate(req.body?.parkingDueDate);
    if (!due) return fail(res, 400, 'Valid parkingDueDate is required');
    const previous = await DocumentParking.findOneAndUpdate(
      { documentId: req.document._id, userId: userIdOf(req), status: 'parked' },
      { $set: { parkingDueDate: due } },
      { new: false, runValidators: true }
    );
    if (!previous) return fail(res, 404, 'Active parking record not found');
    const remarks = getRemarks(req.body?.remarks);
    const logged = await logParking(
      req,
      'PARKING_DUE_DATE_UPDATED',
      `Parking due date updated from ${formatDate(previous.parkingDueDate)} to ${formatDate(due)}${remarks ? `. Remarks: ${remarks}` : ''}`
    );
    return res.json({ success: true, data: { parkingDueDate: due }, ...logWarning(logged) });
  } catch (error) {
    next(error);
  }
};

export const unparkFile = async (req, res, next) => {
  try {
    const remarks = getRemarks(req.body?.remarks);
    if (!remarks) return fail(res, 400, 'Unparking remarks are required');
    const parking = await DocumentParking.findOneAndUpdate(
      { documentId: req.document._id, userId: userIdOf(req), status: 'parked' },
      { $set: { status: 'unparked', unparkedAt: new Date() } },
      { new: true, runValidators: true }
    );
    if (!parking) return fail(res, 404, 'Active parking record not found');
    const logged = await logParking(
      req,
      'FILE_UNPARKED',
      `File unparked (due date was ${formatDate(parking.parkingDueDate)}). Remarks: ${remarks}`
    );
    return res.json({ success: true, data: parking, ...logWarning(logged) });
  } catch (error) {
    next(error);
  }
};

export const listParkedFiles = async (req, res, next) => {
  try {
    const { nature, search, parkingDateFrom, parkingDateTo, dueDateFrom, dueDateTo } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query);
    const parkingMatch = { userId: userIdOf(req), status: 'parked' };
    for (const [field, from, to] of [
      ['parkedAt', parkingDateFrom, parkingDateTo],
      ['parkingDueDate', dueDateFrom, dueDateTo],
    ]) {
      if (from === undefined && to === undefined) continue;
      const start = from === undefined ? null : validDate(from);
      const end = to === undefined ? null : validDate(to);
      if ((from !== undefined && !start) || (to !== undefined && !end) || (start && end && start > end)) {
        return fail(res, 400, 'Invalid date range; use YYYY-MM-DD');
      }
      parkingMatch[field] = {};
      if (start) parkingMatch[field].$gte = start;
      if (end) parkingMatch[field].$lt = new Date(end.getTime() + 86400000);
    }
    const docMatch = {};
    if (nature !== undefined) {
      if (!['physical', 'electronic'].includes(nature)) return fail(res, 400, 'Invalid nature');
      docMatch.nature = nature;
    }
    if (search !== undefined) {
      if (typeof search !== 'string') return fail(res, 400, 'Invalid search');
      const escaped = search.trim().slice(0, 200).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (escaped) docMatch.$or = ['fileNumber', 'compNo', 'subject'].map((field) => ({
        [field]: { $regex: escaped, $options: 'i' },
      }));
    }
    // Keep the existing Inbox access scope before joining parking records.
    const [result] = await Document.aggregate([
      ...inboxScope(req, { status: { $ne: 'withdrawn' }, ...docMatch }),
      {
        $lookup: {
          from: 'documentparkings',
          let: { docId: '$_id' },
          pipeline: [
            { $match: { ...parkingMatch, $expr: { $eq: ['$documentId', '$$docId'] } } },
            { $limit: 1 },
          ],
          as: '_parking',
        },
      },
      { $unwind: '$_parking' },
      {
        $facet: {
          totalCount: [{ $count: 'total' }],
          paginatedData: [
            { $sort: { '_parking.parkedAt': -1, _id: 1 } },
            { $skip: skip }, { $limit: pageSize },
            { $project: {
              _id: 1, fileNumber: 1, compNo: 1, title: 1, subject: 1, nature: 1,
              parkedAt: '$_parking.parkedAt', parkingDueDate: '$_parking.parkingDueDate',
              remarks: '$_parking.remarks',
            } },
          ],
        },
      },
    ]);
    return res.json(formatPaginatedResponse({
      total: result?.totalCount?.[0]?.total || 0, page, pageSize, data: result?.paginatedData || [],
    }));
  } catch (error) {
    next(error);
  }
};

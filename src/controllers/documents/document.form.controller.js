import mongoose from 'mongoose';
import { DocumentForm, VALID_FILE_CATEGORIES } from '../../models/documents/document.form.model.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';

const STRING_FIELDS = [
  'headerTitle',
  'headerSubtitle',
  'branchName',
  'collectionNumber',
  'fileNumber',
  'subjectDetails',
  'headAssistantSignature',
  'officerInChargeSignature',
];

const parsePositiveInteger = (value, fieldName) => {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1) {
    return { error: `${fieldName} must be an integer greater than or equal to 1` };
  }
  return { value: num };
};

const parseOptionalYear = (value) => {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1900 || num > 2100) {
    return { error: 'year must be an integer between 1900 and 2100' };
  }
  return { value: num };
};

const parseOptionalDate = (value, fieldName) => {
  if (value === undefined) return { skip: true };
  if (value === null || value === '') return { value: null };
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return { error: `${fieldName} must be a valid ISO date string` };
  }
  return { value: parsed };
};

const parseCorrespondenceEntries = (entries, fieldName) => {
  if (entries === undefined) return { skip: true };
  if (!Array.isArray(entries)) {
    return { error: `${fieldName} must be an array` };
  }

  const normalized = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') {
      return { error: `${fieldName}[${i}] must be an object` };
    }

    const serialResult = parsePositiveInteger(entry.serialNumber, `${fieldName}[${i}].serialNumber`);
    if (serialResult.error) return { error: serialResult.error };

    if (entry.office !== undefined && typeof entry.office !== 'string') {
      return { error: `${fieldName}[${i}].office must be a string` };
    }
    if (entry.letterRefAndDate !== undefined && typeof entry.letterRefAndDate !== 'string') {
      return { error: `${fieldName}[${i}].letterRefAndDate must be a string` };
    }

    normalized.push({
      serialNumber: serialResult.value,
      office: typeof entry.office === 'string' ? entry.office.trim() : '',
      letterRefAndDate: typeof entry.letterRefAndDate === 'string' ? entry.letterRefAndDate.trim() : '',
    });
  }

  return { value: normalized };
};

/**
 * 1. Create a Form attached to a Document (POST /api/documents/:id/forms)
 * Always created with isLocked = false.
 */
export const createDocumentForm = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const body = req.body || {};

    if (!body.subject || typeof body.subject !== 'string' || !body.subject.trim()) {
      return res.status(400).json({
        success: false,
        message: 'subject is required and must be a non-empty string',
      });
    }

    if (!body.fileCategory || !VALID_FILE_CATEGORIES.includes(body.fileCategory)) {
      return res.status(400).json({
        success: false,
        message: 'fileCategory is required and must be one of A, B, or C',
      });
    }

    let pageNumber = 1;
    if (body.pageNumber !== undefined) {
      const pageResult = parsePositiveInteger(body.pageNumber, 'pageNumber');
      if (pageResult.error) {
        return res.status(400).json({ success: false, message: pageResult.error });
      }
      pageNumber = pageResult.value;
    }

    const yearResult = parseOptionalYear(body.year);
    if (yearResult.error) {
      return res.status(400).json({ success: false, message: yearResult.error });
    }

    const dateResult = parseOptionalDate(body.fileOpeningDate, 'fileOpeningDate');
    if (dateResult.error) {
      return res.status(400).json({ success: false, message: dateResult.error });
    }

    if (body.computerCode !== undefined) {
      if (typeof body.computerCode !== 'string' || body.computerCode.trim().length > 8) {
        return res.status(400).json({
          success: false,
          message: 'computerCode must be a string with at most 8 characters',
        });
      }
    }

    const receivedResult = parseCorrespondenceEntries(body.receivedEntries, 'receivedEntries');
    if (receivedResult.error) {
      return res.status(400).json({ success: false, message: receivedResult.error });
    }

    const issuedResult = parseCorrespondenceEntries(body.issuedEntries, 'issuedEntries');
    if (issuedResult.error) {
      return res.status(400).json({ success: false, message: issuedResult.error });
    }

    const payload = {
      documentId,
      pageNumber,
      subject: body.subject.trim(),
      fileCategory: body.fileCategory,
      isLocked: false,
      lockedAt: null,
      lockedBy: null,
      createdBy: req.user.id,
    };

    for (const field of STRING_FIELDS) {
      if (body[field] !== undefined) {
        if (typeof body[field] !== 'string') {
          return res.status(400).json({
            success: false,
            message: `${field} must be a string`,
          });
        }
        payload[field] = body[field].trim();
      }
    }

    if (!yearResult.skip) payload.year = yearResult.value;
    if (!dateResult.skip) payload.fileOpeningDate = dateResult.value;
    if (body.computerCode !== undefined) payload.computerCode = body.computerCode.trim();
    if (!receivedResult.skip) payload.receivedEntries = receivedResult.value;
    if (!issuedResult.skip) payload.issuedEntries = issuedResult.value;

    const form = await DocumentForm.create(payload);

    await recordDocumentLog({
      fileId: req.document?._id || documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'CREATE_FORM',
      details: `Form created on page ${pageNumber} (category ${payload.fileCategory})`,
      req,
    });

    res.status(201).json({
      success: true,
      message: 'Document form created successfully',
      data: form,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 2. List Forms attached to a Document (GET /api/documents/:id/forms)
 * Single aggregation pipeline with optional ?pageNumber= and ?isLocked= filters.
 */
export const getDocumentForms = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const { page, pageSize, skip } = getPaginationParams(req.query);
    const matchQuery = {
      documentId: new mongoose.Types.ObjectId(documentId),
    };

    if (req.query.pageNumber !== undefined) {
      const pageResult = parsePositiveInteger(req.query.pageNumber, 'pageNumber');
      if (pageResult.error) {
        return res.status(400).json({ success: false, message: pageResult.error });
      }
      matchQuery.pageNumber = pageResult.value;
    }

    if (req.query.isLocked !== undefined) {
      if (req.query.isLocked !== 'true' && req.query.isLocked !== 'false') {
        return res.status(400).json({
          success: false,
          message: 'isLocked query parameter must be true or false',
        });
      }
      matchQuery.isLocked = req.query.isLocked === 'true';
    }

    const [result] = await DocumentForm.aggregate([
      { $match: matchQuery },
      {
        $facet: {
          totalCount: [{ $count: 'total' }],
          paginatedData: [
            { $sort: { pageNumber: 1, createdAt: 1 } },
            { $skip: skip },
            { $limit: pageSize },
            {
              $lookup: {
                from: 'users',
                localField: 'createdBy',
                foreignField: '_id',
                as: 'createdBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1, employeeId: 1 } }],
              },
            },
            { $unwind: { path: '$createdBy', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'updatedBy',
                foreignField: '_id',
                as: 'updatedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1, employeeId: 1 } }],
              },
            },
            { $unwind: { path: '$updatedBy', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'lockedBy',
                foreignField: '_id',
                as: 'lockedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, designation: 1, employeeId: 1 } }],
              },
            },
            { $unwind: { path: '$lockedBy', preserveNullAndEmptyArrays: true } },
            {
              $addFields: {
                id: '$_id',
              },
            },
            {
              $project: {
                _id: 0,
              },
            },
          ],
        },
      },
    ]);

    const total = result?.totalCount?.[0]?.total || 0;
    const forms = result?.paginatedData || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: forms,
      })
    );
  } catch (error) {
    next(error);
  }
};

/**
 * 3. Edit an Existing Form (PATCH /api/documents/:id/forms/:formId)
 * Guarded atomic update with precondition { _id: formId, documentId, isLocked: false }.
 * Rejects locked forms with 403. Setting isLocked: true performs a one-way lock.
 */
export const updateDocumentForm = async (req, res, next) => {
  try {
    const { id: documentId, formId } = req.params;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }
    if (!formId || !isValidObjectId(formId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid form ID format',
      });
    }

    const body = req.body || {};
    const updates = {};

    if (body.pageNumber !== undefined) {
      const pageResult = parsePositiveInteger(body.pageNumber, 'pageNumber');
      if (pageResult.error) {
        return res.status(400).json({ success: false, message: pageResult.error });
      }
      updates.pageNumber = pageResult.value;
    }

    if (body.subject !== undefined) {
      if (typeof body.subject !== 'string' || !body.subject.trim()) {
        return res.status(400).json({
          success: false,
          message: 'subject must be a non-empty string',
        });
      }
      updates.subject = body.subject.trim();
    }

    if (body.fileCategory !== undefined) {
      if (!VALID_FILE_CATEGORIES.includes(body.fileCategory)) {
        return res.status(400).json({
          success: false,
          message: 'fileCategory must be one of A, B, or C',
        });
      }
      updates.fileCategory = body.fileCategory;
    }

    const yearResult = parseOptionalYear(body.year);
    if (yearResult.error) {
      return res.status(400).json({ success: false, message: yearResult.error });
    }
    if (!yearResult.skip) updates.year = yearResult.value;

    const dateResult = parseOptionalDate(body.fileOpeningDate, 'fileOpeningDate');
    if (dateResult.error) {
      return res.status(400).json({ success: false, message: dateResult.error });
    }
    if (!dateResult.skip) updates.fileOpeningDate = dateResult.value;

    if (body.computerCode !== undefined) {
      if (typeof body.computerCode !== 'string' || body.computerCode.trim().length > 8) {
        return res.status(400).json({
          success: false,
          message: 'computerCode must be a string with at most 8 characters',
        });
      }
      updates.computerCode = body.computerCode.trim();
    }

    for (const field of STRING_FIELDS) {
      if (body[field] !== undefined) {
        if (typeof body[field] !== 'string') {
          return res.status(400).json({
            success: false,
            message: `${field} must be a string`,
          });
        }
        updates[field] = body[field].trim();
      }
    }

    const receivedResult = parseCorrespondenceEntries(body.receivedEntries, 'receivedEntries');
    if (receivedResult.error) {
      return res.status(400).json({ success: false, message: receivedResult.error });
    }
    if (!receivedResult.skip) updates.receivedEntries = receivedResult.value;

    const issuedResult = parseCorrespondenceEntries(body.issuedEntries, 'issuedEntries');
    if (issuedResult.error) {
      return res.status(400).json({ success: false, message: issuedResult.error });
    }
    if (!issuedResult.skip) updates.issuedEntries = issuedResult.value;

    if (body.isLocked !== undefined) {
      if (typeof body.isLocked !== 'boolean') {
        return res.status(400).json({
          success: false,
          message: 'isLocked must be a boolean',
        });
      }
      if (body.isLocked === true) {
        updates.isLocked = true;
        updates.lockedAt = new Date();
        updates.lockedBy = req.user.id;
      } else {
        return res.status(400).json({
          success: false,
          message: 'isLocked is a one-way lock and cannot be set to false via this endpoint',
        });
      }
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one valid updatable field is required',
      });
    }

    updates.updatedBy = req.user.id;

    const updatedForm = await DocumentForm.findOneAndUpdate(
      { _id: formId, documentId, isLocked: false },
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!updatedForm) {
      const existingForm = await DocumentForm.findOne({ _id: formId, documentId })
        .select('_id isLocked')
        .lean();

      if (!existingForm) {
        return res.status(404).json({
          success: false,
          message: 'Form not found for this document',
        });
      }

      if (existingForm.isLocked) {
        return res.status(403).json({
          success: false,
          message: 'Form is locked and cannot be edited',
        });
      }

      return res.status(409).json({
        success: false,
        message: 'Form could not be updated due to a concurrent state change',
      });
    }

    await recordDocumentLog({
      fileId: req.document?._id || documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'UPDATE_FORM',
      details: updates.isLocked
        ? `Form ${formId} updated and locked`
        : `Form ${formId} updated`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Document form updated successfully',
      data: updatedForm,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 4. Delete a Form (DELETE /api/documents/:id/forms/:formId)
 * Guarded atomic delete with precondition { _id: formId, documentId, isLocked: false }.
 * Rejects locked forms with 403.
 */
export const deleteDocumentForm = async (req, res, next) => {
  try {
    const { id: documentId, formId } = req.params;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }
    if (!formId || !isValidObjectId(formId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid form ID format',
      });
    }

    const deletedForm = await DocumentForm.findOneAndDelete({
      _id: formId,
      documentId,
      isLocked: false,
    });

    if (!deletedForm) {
      const existingForm = await DocumentForm.findOne({ _id: formId, documentId })
        .select('_id isLocked')
        .lean();

      if (!existingForm) {
        return res.status(404).json({
          success: false,
          message: 'Form not found for this document',
        });
      }

      if (existingForm.isLocked) {
        return res.status(403).json({
          success: false,
          message: 'Form is locked and cannot be deleted',
        });
      }

      return res.status(409).json({
        success: false,
        message: 'Form could not be deleted due to a concurrent state change',
      });
    }

    await recordDocumentLog({
      fileId: req.document?._id || documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'DELETE_FORM',
      details: `Form ${formId} deleted from page ${deletedForm.pageNumber}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Document form deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

export default {
  createDocumentForm,
  getDocumentForms,
  updateDocumentForm,
  deleteDocumentForm,
};

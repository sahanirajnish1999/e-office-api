import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { DocumentNote } from '../../models/documents/document.note.model.js';
import { DocumentNoteSignature } from '../../models/documents/document.note.signature.model.js';
import { appConfig } from '../../config/app.config.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { resolveProfileImageValue } from '../../utils/users/user.util.js';
import { deleteImage } from '../../utils/shared/file.util.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';

const buildNoteSignatureImageUrl = (documentId, noteId, noteSignatureId) =>
  `/api/documents/${documentId}/notes/${noteId}/signatures/${noteSignatureId}/image`;

const IMAGE_CONTENT_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

const resolveStoredUploadPath = (storedPath) => {
  if (!storedPath || typeof storedPath !== 'string') return null;
  const normalized = storedPath.replace(/\\/g, '/');
  const withoutLeadingSlash = normalized.startsWith('/') ? normalized.slice(1) : normalized;
  const subPath = withoutLeadingSlash.startsWith('uploads/')
    ? withoutLeadingSlash.slice('uploads/'.length)
    : withoutLeadingSlash;

  const baseUploadDir = path.isAbsolute(appConfig.uploadDir || 'uploads')
    ? path.resolve(appConfig.uploadDir)
    : path.resolve(process.cwd(), appConfig.uploadDir || 'uploads');
  const resolvedFile = path.resolve(baseUploadDir, subPath);

  if (!resolvedFile.startsWith(`${baseUploadDir}${path.sep}`)) {
    return null;
  }
  return resolvedFile;
};

/**
 * Validates and deduplicates requestedSigners input entries.
 * Always assigns addedBy from the authenticated user.
 */
const normalizeRequestedSigners = (requestedSigners, addedBy) => {
  if (!Array.isArray(requestedSigners)) {
    return {
      errorMessage: 'requestedSigners must be an array of { userId, remarks } objects',
    };
  }

  const seenUserIds = new Set();
  const normalized = [];

  for (const entry of requestedSigners) {
    if (!entry || typeof entry !== 'object' || !isValidObjectId(entry.userId)) {
      return {
        errorMessage: 'Each requestedSigners entry must have a valid userId',
      };
    }

    if (entry.remarks !== undefined && entry.remarks !== null && typeof entry.remarks !== 'string') {
      return {
        errorMessage: 'requestedSigners remarks must be a string',
      };
    }

    const cleanRemarks = typeof entry.remarks === 'string' ? entry.remarks.trim() : '';
    if (cleanRemarks.length > 500) {
      return {
        errorMessage: 'requestedSigners remarks cannot exceed 500 characters',
      };
    }

    const userIdStr = String(entry.userId);
    if (seenUserIds.has(userIdStr)) {
      continue;
    }
    seenUserIds.add(userIdStr);

    normalized.push({
      userId: entry.userId,
      remarks: cleanRemarks,
      addedBy,
    });
  }

  return { value: normalized };
};

/**
 * 1. Create a document note (POST /api/documents/:id/notes)
 */
export const createDocumentNote = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    const { title, description, notePage, requestedSigners } = req.body || {};

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const cleanTitle = typeof title === 'string' ? title.trim() : '';
    if (!cleanTitle) {
      return res.status(400).json({
        success: false,
        message: 'title is required',
      });
    }

    if (cleanTitle.length > 200) {
      return res.status(400).json({
        success: false,
        message: 'title cannot exceed 200 characters',
      });
    }

    const cleanDescription = typeof description === 'string' ? description.trim() : '';
    if (!cleanDescription) {
      return res.status(400).json({
        success: false,
        message: 'description is required',
      });
    }

    let parsedNotePage = 1;
    if (notePage !== undefined && notePage !== null && notePage !== '') {
      parsedNotePage = Number(notePage);
      if (!Number.isInteger(parsedNotePage) || parsedNotePage < 1) {
        return res.status(400).json({
          success: false,
          message: 'notePage must be a positive integer (1 or greater)',
        });
      }
    }

    let normalizedRequestedSigners = [];
    if (requestedSigners !== undefined && requestedSigners !== null) {
      const normalized = normalizeRequestedSigners(requestedSigners, req.user.id);
      if (normalized.errorMessage) {
        return res.status(400).json({
          success: false,
          message: normalized.errorMessage,
        });
      }
      normalizedRequestedSigners = normalized.value;
    }

    const createdNote = await DocumentNote.create({
      documentId,
      notePage: parsedNotePage,
      title: cleanTitle,
      description: cleanDescription,
      requestedSigners: normalizedRequestedSigners,
      createdBy: req.user.id,
    });

    await recordDocumentLog({
      fileId: documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'NOTE_CREATED',
      details: `Added note '${cleanTitle}' on page ${parsedNotePage}`,
      req,
    });

    return res.status(201).json({
      success: true,
      message: 'Note created successfully',
      data: createdNote,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 2. List document notes with signedBy details (GET /api/documents/:id/notes)
 * Supports filters: notePage, page, pageSize/limit
 */
export const getDocumentNotes = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const matchStage = {
      documentId: new mongoose.Types.ObjectId(documentId),
    };

    if (req.query.notePage !== undefined && req.query.notePage !== '') {
      const parsedNotePage = Number(req.query.notePage);
      if (!Number.isInteger(parsedNotePage) || parsedNotePage < 1) {
        return res.status(400).json({
          success: false,
          message: 'notePage must be a positive integer (1 or greater)',
        });
      }
      matchStage.notePage = parsedNotePage;
    }

    const { page, pageSize, skip } = getPaginationParams(req.query);

    const [aggregateResult] = await DocumentNote.aggregate([
      { $match: matchStage },
      { $sort: { notePage: 1, createdAt: 1 } },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [
            { $skip: skip },
            { $limit: pageSize },
            {
              $lookup: {
                from: DocumentNoteSignature.collection.name,
                let: { currentNoteId: '$_id' },
                pipeline: [
                  { $match: { $expr: { $eq: ['$noteId', '$$currentNoteId'] } } },
                  { $sort: { signedAt: 1 } },
                  {
                    $lookup: {
                      from: 'users',
                      localField: 'userId',
                      foreignField: '_id',
                      pipeline: [
                        {
                          $project: {
                            _id: 1,
                            name: 1,
                            designation: 1,
                            departmentId: 1,
                          },
                        },
                      ],
                      as: 'signerUser',
                    },
                  },
                  {
                    $unwind: {
                      path: '$signerUser',
                      preserveNullAndEmptyArrays: true,
                    },
                  },
                  {
                    $lookup: {
                      from: 'departments',
                      localField: 'signerUser.departmentId',
                      foreignField: '_id',
                      pipeline: [{ $project: { _id: 1, name: 1 } }],
                      as: 'signerDepartment',
                    },
                  },
                  {
                    $unwind: {
                      path: '$signerDepartment',
                      preserveNullAndEmptyArrays: true,
                    },
                  },
                  {
                    $project: {
                      _id: { $ifNull: ['$signerUser._id', '$userId'] },
                      name: { $ifNull: ['$signerUser.name', ''] },
                      designation: { $ifNull: ['$signerUser.designation', ''] },
                      departmentId: { $ifNull: ['$signerUser.departmentId', null] },
                      departmentName: { $ifNull: ['$signerDepartment.name', ''] },
                      signImage: { $ifNull: ['$signImage', ''] },
                      requestBy: { $ifNull: ['$requestBy', null] },
                      signedAt: 1,
                    },
                  },
                ],
                as: 'signedBy',
              },
            },
            {
              $lookup: {
                from: 'users',
                localField: 'requestedSigners.addedBy',
                foreignField: '_id',
                pipeline: [
                  {
                    $lookup: {
                      from: 'departments',
                      localField: 'departmentId',
                      foreignField: '_id',
                      pipeline: [{ $project: { _id: 1, name: 1 } }],
                      as: 'department',
                    },
                  },
                  {
                    $unwind: {
                      path: '$department',
                      preserveNullAndEmptyArrays: true,
                    },
                  },
                  {
                    $lookup: {
                      from: 'ministries',
                      localField: 'ministryId',
                      foreignField: '_id',
                      pipeline: [{ $project: { _id: 1, name: 1 } }],
                      as: 'ministry',
                    },
                  },
                  {
                    $unwind: {
                      path: '$ministry',
                      preserveNullAndEmptyArrays: true,
                    },
                  },
                  {
                    $project: {
                      _id: 1,
                      name: 1,
                      employeeId: 1,
                      departmentName: {
                        $ifNull: ['$department.name', { $ifNull: ['$ministry.name', ''] }],
                      },
                    },
                  },
                ],
                as: 'addedByUsers',
              },
            },
            {
              $project: {
                _id: 1,
                title: 1,
                description: 1,
                notePage: 1,
                requestedSigners: {
                  $map: {
                    input: {
                      $filter: {
                        input: { $ifNull: ['$requestedSigners', []] },
                        as: 's',
                        cond: { $ne: [{ $type: '$$s.userId' }, 'missing'] },
                      },
                    },
                    as: 'signer',
                    in: {
                      $let: {
                        vars: {
                          addedByUser: {
                            $first: {
                              $filter: {
                                input: '$addedByUsers',
                                as: 'u',
                                cond: { $eq: ['$$u._id', '$$signer.addedBy'] },
                              },
                            },
                          },
                        },
                        in: {
                          userId: '$$signer.userId',
                          remarks: '$$signer.remarks',
                          addedBy: '$$signer.addedBy',
                          addedByUserName: { $ifNull: ['$$addedByUser.name', ''] },
                          addedByEmployeeId: { $ifNull: ['$$addedByUser.employeeId', ''] },
                          addedByUserDepartment: { $ifNull: ['$$addedByUser.departmentName', ''] },
                        },
                      },
                    },
                  },
                },
                documentId: 1,
                createdBy: 1,
                isLocked: 1,
                lockedAt: 1,
                signedBy: 1,
                createdAt: 1,
                updatedAt: 1,
              },
            },
          ],
        },
      },
    ]);

    const total = aggregateResult?.metadata?.[0]?.total || 0;
    const data = aggregateResult?.data || [];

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
 * 3. Sign a document note with a base64 signImage (POST /api/documents/:id/notes/:noteId/sign)
 * Only users listed in note.requestedSigners may sign.
 * Automatically stores requestBy from the matching requestedSigner entry and removes
 * that user from note.requestedSigners after signing succeeds.
 */
export const signDocumentNote = async (req, res, next) => {
  let savedSignImagePath = '';
  try {
    const { id: documentId, noteId } = req.params;
    const { signImage } = req.body || {};

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (!noteId || !isValidObjectId(noteId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid note ID format',
      });
    }

    if (typeof signImage !== 'string' || !signImage.trim()) {
      return res.status(400).json({
        success: false,
        message: 'signImage is required',
      });
    }

    const note = await DocumentNote.findOne({ _id: noteId, documentId })
      .select('_id requestedSigners')
      .lean();

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found for this document',
      });
    }

    const matchedRequest = (note.requestedSigners || []).find(
      (signer) => signer?.userId && signer.userId.toString() === req.user.id.toString()
    );

    if (!matchedRequest) {
      return res.status(403).json({
        success: false,
        message: 'You are not in requestedSigners for this note',
      });
    }

    const existingNoteSignature = await DocumentNoteSignature.findOne({
      noteId,
      userId: req.user.id,
    })
      .select('_id')
      .lean();

    if (existingNoteSignature) {
      return res.status(409).json({
        success: false,
        message: 'You have already signed this note',
      });
    }

    const resolvedSignImage = resolveProfileImageValue(signImage, 'signatures');
    if (resolvedSignImage.errorMessage || !resolvedSignImage.value) {
      return res.status(400).json({
        success: false,
        message: resolvedSignImage.errorMessage || 'Invalid signImage value',
      });
    }

    const isUploadedDataUri = /^data:/i.test(signImage.trim());
    if (isUploadedDataUri) {
      savedSignImagePath = resolvedSignImage.value;
    }

    const noteSignatureId = new mongoose.Types.ObjectId();
    const maskedImageUrl = isUploadedDataUri
      ? buildNoteSignatureImageUrl(documentId, noteId, noteSignatureId)
      : resolvedSignImage.value;

    const noteSignature = await DocumentNoteSignature.create({
      _id: noteSignatureId,
      noteId,
      userId: req.user.id,
      signImage: maskedImageUrl,
      signImagePath: isUploadedDataUri ? resolvedSignImage.value : '',
      requestBy: matchedRequest.addedBy || null,
      signedAt: new Date(),
    });

    await DocumentNote.updateOne(
      { _id: noteId, documentId },
      { $pull: { requestedSigners: { userId: req.user.id } } }
    );

    await recordDocumentLog({
      fileId: documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'NOTE_SIGNED',
      details: `Signed note ${noteId}`,
      req,
    });

    const responseData = {
      _id: noteSignature._id,
      noteId: noteSignature.noteId,
      userId: noteSignature.userId,
      signImage: noteSignature.signImage,
      requestBy: noteSignature.requestBy,
      signedAt: noteSignature.signedAt,
      createdAt: noteSignature.createdAt,
      updatedAt: noteSignature.updatedAt,
    };

    return res.status(201).json({
      success: true,
      message: 'Note signed successfully',
      data: responseData,
    });
  } catch (error) {
    if (savedSignImagePath) {
      deleteImage(savedSignImagePath);
    }
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'You have already signed this note',
      });
    }
    next(error);
  }
};

/**
 * 4. Stream a note signature image via masked authenticated URL
 * GET /api/documents/:id/notes/:noteId/signatures/:sigId/image
 */
export const getNoteSignatureImage = async (req, res, next) => {
  try {
    const { id: documentId, noteId, sigId } = req.params;

    if (!isValidObjectId(documentId) || !isValidObjectId(noteId) || !isValidObjectId(sigId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document, note, or signature ID format',
      });
    }

    const note = await DocumentNote.findOne({ _id: noteId, documentId })
      .select('_id')
      .lean();

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found for this document',
      });
    }

    const noteSignature = await DocumentNoteSignature.findOne({ _id: sigId, noteId })
      .select('signImagePath')
      .lean();

    if (!noteSignature || !noteSignature.signImagePath) {
      return res.status(404).json({
        success: false,
        message: 'Signature image not found',
      });
    }

    const filePath = resolveStoredUploadPath(noteSignature.signImagePath);
    if (!filePath || !fs.existsSync(filePath)) {
      return res.status(404).json({
        success: false,
        message: 'Signature image file not found',
      });
    }

    const extension = path.extname(filePath).toLowerCase();
    res.setHeader('Content-Type', IMAGE_CONTENT_TYPES[extension] || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.sendFile(filePath, (error) => {
      if (error) next(error);
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 5. Append new requested signers to a note (PATCH /api/documents/:id/notes/:noteId/requested-signers)
 * Skips users who are already in requestedSigners or have already signed the note.
 * Automatically sets addedBy from req.user.id.
 */
export const updateDocumentNoteRequestedSigners = async (req, res, next) => {
  try {
    const { id: documentId, noteId } = req.params;
    const { requestedSigners } = req.body || {};

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (!noteId || !isValidObjectId(noteId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid note ID format',
      });
    }

    const normalized = normalizeRequestedSigners(requestedSigners, req.user.id);
    if (normalized.errorMessage) {
      return res.status(400).json({
        success: false,
        message: normalized.errorMessage,
      });
    }

    if (normalized.value.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'requestedSigners must contain at least one entry',
      });
    }

    const [note, existingSignatures] = await Promise.all([
      DocumentNote.findOne({ _id: noteId, documentId }).lean(),
      DocumentNoteSignature.find({ noteId }).select('userId').lean(),
    ]);

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found for this document',
      });
    }

    const excludedUserIds = new Set();
    for (const signer of note.requestedSigners || []) {
      if (signer?.userId) excludedUserIds.add(signer.userId.toString());
    }
    for (const sig of existingSignatures || []) {
      if (sig?.userId) excludedUserIds.add(sig.userId.toString());
    }

    const newSigners = [];
    for (const candidate of normalized.value) {
      const candidateId = String(candidate.userId);
      if (!excludedUserIds.has(candidateId)) {
        newSigners.push(candidate);
      }
    }

    if (newSigners.length === 0) {
      return res.status(200).json({
        success: true,
        message: 'No new requested signers to add',
        data: note,
      });
    }

    const updatedNote = await DocumentNote.findOneAndUpdate(
      {
        _id: noteId,
        documentId,
        'requestedSigners.userId': { $nin: newSigners.map((s) => s.userId) },
      },
      {
        $push: {
          requestedSigners: { $each: newSigners },
        },
      },
      { new: true, runValidators: true }
    );

    if (!updatedNote) {
      return res.status(409).json({
        success: false,
        message: 'One or more requested signers were already added concurrently',
      });
    }

    await recordDocumentLog({
      fileId: documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'NOTE_SIGNERS_UPDATED',
      details: `Added ${newSigners.length} requested signer(s) to note ${noteId}`,
      req,
    });

    return res.status(200).json({
      success: true,
      message: 'Requested signers updated successfully',
      data: updatedNote,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 6. Delete a document note and its attached signatures/files (DELETE /api/documents/:id/notes/:noteId)
 * Only the note creator or an admin may delete.
 */
export const deleteDocumentNote = async (req, res, next) => {
  try {
    const { id: documentId, noteId } = req.params;

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (!noteId || !isValidObjectId(noteId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid note ID format',
      });
    }

    const note = await DocumentNote.findOne({ _id: noteId, documentId })
      .select('_id createdBy isLocked title notePage')
      .lean();

    if (!note) {
      return res.status(404).json({
        success: false,
        message: 'Note not found for this document',
      });
    }

    if (note.isLocked) {
      return res.status(403).json({
        success: false,
        message: 'Note is locked after the file was sent and cannot be deleted',
      });
    }

    const requesterId = (req.user.id || req.user._id || '').toString();
    const isOwner = note.createdBy?.toString() === requesterId;
    const isAdmin = ['super_admin', 'ministry_admin', 'department_admin'].includes(req.user.role);

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to delete this note',
      });
    }

    const noteSignatures = await DocumentNoteSignature.find({ noteId })
      .select('signImagePath')
      .lean();

    await Promise.all([
      DocumentNoteSignature.deleteMany({ noteId }),
      DocumentNote.deleteOne({ _id: noteId, documentId }),
    ]);

    for (const sig of noteSignatures || []) {
      if (sig?.signImagePath) {
        deleteImage(sig.signImagePath);
      }
    }

    await recordDocumentLog({
      fileId: documentId,
      fileNumber: req.document?.fileNumber || '',
      user: req.user,
      action: 'NOTE_DELETED',
      details: `Deleted note '${note.title || noteId}'${note.notePage ? ` on page ${note.notePage}` : ''}`,
      req,
    });

    return res.status(200).json({
      success: true,
      message: 'Note deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

export default {
  createDocumentNote,
  getDocumentNotes,
  signDocumentNote,
  getNoteSignatureImage,
  updateDocumentNoteRequestedSigners,
  deleteDocumentNote,
};

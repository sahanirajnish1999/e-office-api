import mongoose from 'mongoose';
import { DocumentReplica } from '../../models/documents/document.replica.model.js';
import { Document } from '../../models/documents/document.model.js';
import { DocumentFile } from '../../models/documents/document.file.model.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { moveToDocumentFolder } from '../../utils/shared/file.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';

/**
 * 1. Employee Creates Replica / Suggests Changes on an Uploaded File
 */
export const createReplica = async (req, res, next) => {
  try {
    const { title, proposedChanges } = req.body;

    if (!title || !proposedChanges) {
      return res.status(400).json({
        success: false,
        message: 'Replica title and proposedChanges description are required',
      });
    }

    const document = req.document; // verified by checkDocumentAccess middleware

    let revisedOriginalName;
    let revisedStoredFilename;
    let revisedFilePath;
    let revisedFileUrl;

    if (req.file) {
      revisedOriginalName = req.file.originalname;
      const movedReplica = moveToDocumentFolder(req.file.path, document._id, 'replica');
      revisedStoredFilename = movedReplica ? movedReplica.filename : req.file.filename;
      revisedFilePath = movedReplica ? movedReplica.destPath : req.file.path;
      revisedFileUrl = movedReplica ? movedReplica.fileUrl : `/uploads/${req.file.filename}`;
    }

    const replica = await DocumentReplica.create({
      parentDocumentId: document._id,
      suggestedBy: req.user.id,
      suggestedByName: req.user.name || req.user.email,
      title: title.trim(),
      proposedChanges: proposedChanges.trim(),
      revisedOriginalName,
      revisedStoredFilename,
      revisedFilePath,
      revisedFileUrl,
      status: 'pending',
    });

    await recordDocumentLog({
      documentId: document._id,
      user: req.user,
      action: 'CREATE_REPLICA',
      description: `Replica '${replica.title}' created by ${replica.suggestedByName} proposing changes`,
      details: { replicaId: replica._id, proposedChanges: replica.proposedChanges },
    });

    res.status(201).json({
      success: true,
      message: 'Replica created and submitted for admin review and approval',
      data: replica,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 2. List Replicas for a Document
 */
export const listReplicas = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { page, pageSize, skip } = getPaginationParams(req.query);

    const matchParentId = isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : id;

    // Single-roundtrip aggregation pipeline with $facet & $lookup
    const [result] = await DocumentReplica.aggregate([
      { $match: { parentDocumentId: matchParentId } },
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
                localField: 'suggestedBy',
                foreignField: '_id',
                as: 'suggestedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
              },
            },
            { $unwind: { path: '$suggestedBy', preserveNullAndEmptyArrays: true } },
            {
              $lookup: {
                from: 'users',
                localField: 'reviewedBy',
                foreignField: '_id',
                as: 'reviewedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
              },
            },
            { $unwind: { path: '$reviewedBy', preserveNullAndEmptyArrays: true } },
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
    const replicas = result?.paginatedData || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: replicas,
      })
    );
  } catch (error) {
    next(error);
  }
};

/**
 * 3. Review Replica (Approve or Reject)
 * Admin / Super Admin
 */
export const reviewReplica = async (req, res, next) => {
  try {
    const { replicaId } = req.params;
    const { status, reviewNotes, applyChangesToOriginal } = req.body;

    if (!['approved', 'rejected'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Status must be either "approved" or "rejected"',
      });
    }

    if (req.user.role !== 'department_admin' && req.user.role !== 'super_admin') {
      return res.status(403).json({
        success: false,
        message: 'Only Department Admins or Super Admins can review file replicas',
      });
    }

    const replica = await DocumentReplica.findById(replicaId);
    if (!replica) {
      return res.status(404).json({
        success: false,
        message: 'Replica not found',
      });
    }

    if (replica.status !== 'pending') {
      return res.status(400).json({
        success: false,
        message: `This replica proposal has already been ${replica.status}`,
      });
    }

    replica.status = status;
    replica.reviewedBy = req.user.id;
    replica.reviewedByName = req.user.name || req.user.email;
    replica.reviewNotes = reviewNotes || '';
    replica.reviewedAt = new Date();
    await replica.save();

    // Optionally apply revised file to original document if approved
    if (status === 'approved' && applyChangesToOriginal && replica.revisedFilePath) {
      await DocumentFile.create({
        documentId: replica.parentDocumentId,
        uploadUserId: replica.suggestedBy,
        uploadTime: new Date(),
        originalName: replica.revisedOriginalName || 'Revised File',
        storedFilename: replica.revisedStoredFilename || '',
        filePath: replica.revisedFilePath,
        fileUrl: replica.revisedFileUrl,
        pageNumber: 1,
        fileSummary: `Approved revised file from replica: ${replica.title}`,
        status: 'approve',
        approvedBy: req.user.id,
        approvedAt: new Date(),
      }).catch((err) => {
        console.warn('Warning creating DocumentFile from approved replica:', err.message);
      });

      // Update parent document total pages
      const [pageAgg] = await DocumentFile.aggregate([
        { $match: { documentId: replica.parentDocumentId } },
        { $group: { _id: null, totalPages: { $sum: '$pageNumber' } } },
      ]);
      await Document.findByIdAndUpdate(replica.parentDocumentId, {
        pageNumber: pageAgg?.totalPages || 1,
      });
    }

    await recordDocumentLog({
      documentId: replica.parentDocumentId,
      user: req.user,
      action: 'REVIEW_REPLICA',
      description: `Replica '${replica.title}' was ${status} by ${replica.reviewedByName}`,
      details: { replicaId: replica._id, status, reviewNotes },
    });

    res.status(200).json({
      success: true,
      message: `Replica suggestion has been ${status}`,
      data: replica,
    });
  } catch (error) {
    next(error);
  }
};

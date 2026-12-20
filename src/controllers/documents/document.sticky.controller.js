import mongoose from 'mongoose';
import { DocumentSticky } from '../../models/documents/document.sticky.model.js';
import { DocumentForward } from '../../models/documents/document.forward.model.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { moveToDocumentFolder } from '../../utils/shared/file.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';

/**
 * 2. Get All Stickies for a Document (GET /api/stickies/document/:documentId or GET /api/documents/:id/stickies)
 */
export const getStickiesByDocument = async (req, res, next) => {
  try {
    const documentId = req.params.documentId || req.params.id || req.query.documentId;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid documentId is required',
      });
    }

    const matchQuery = {
      documentId: new mongoose.Types.ObjectId(documentId),
    };

    if (req.query.pageNumber) {
      matchQuery.pageNumber = parseInt(req.query.pageNumber, 10);
    }
    if (req.query.userId && isValidObjectId(req.query.userId)) {
      matchQuery.userId = new mongoose.Types.ObjectId(req.query.userId);
    }
    if (req.query.status && ['pending', 'approve', 'reject'].includes(req.query.status)) {
      matchQuery.status = req.query.status;
    }

    const { page, pageSize, skip } = getPaginationParams(req.query);

    // Single-roundtrip aggregation pipeline with $facet for pagination + count
    const [result] = await DocumentSticky.aggregate([
      { $match: matchQuery },
      { $sort: { createdAt: -1 } },
      {
        $facet: {
          metadata: [{ $count: 'total' }],
          data: [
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
            {
              $lookup: {
                from: 'users',
                localField: 'createdBy',
                foreignField: '_id',
                as: 'createdBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1 } }],
              },
            },
            {
              $lookup: {
                from: 'users',
                localField: 'approvedBy',
                foreignField: '_id',
                as: 'approvedBy',
                pipeline: [{ $project: { _id: 1, name: 1, email: 1, role: 1 } }],
              },
            },
            {
              $project: {
                _id: 1,
                documentId: 1,
                userId: { $arrayElemAt: ['$userId', 0] },
                createdBy: { $arrayElemAt: ['$createdBy', 0] },
                authorName: 1,
                color: 1,
                note: 1,
                pageNumber: 1,
                status: 1,
                isApproved: 1,
                approvedBy: { $arrayElemAt: ['$approvedBy', 0] },
                approvedByName: 1,
                approvedAt: 1,
                approvalIpAddress: 1,
                rejectionReason: 1,
                attachmentUrl: 1,
                attachmentName: 1,
                attachmentOriginalName: 1,
                createdAt: 1,
                updatedAt: 1,
              },
            },
          ],
        },
      },
    ]);

    const total = result?.metadata?.[0]?.total || 0;
    const stickies = result?.data || [];

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: stickies,
      })
    );
  } catch (error) {
    next(error);
  }
};

/**
 * 3. Approve / Review Sticky Note
 * PATCH /api/documents/:id/stickies/:stickyId/approve or PATCH /api/stickies/:id/approve
 */
export const approveSticky = async (req, res, next) => {
  try {
    const stickyId = req.params.stickyId || req.params.id;
    const targetDocId = req.params.id && req.params.stickyId ? req.params.id : null;

    if (!stickyId || !isValidObjectId(stickyId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid sticky note id is required',
      });
    }

    const sticky = await DocumentSticky.findById(stickyId);
    if (!sticky) {
      return res.status(404).json({
        success: false,
        message: 'Sticky note not found',
      });
    }

    if (targetDocId && sticky.documentId.toString() !== targetDocId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Sticky note does not belong to the specified document',
      });
    }

    const currentUserId = req.user.id || req.user._id;
    const isForwardedToUser = await DocumentForward.exists({
      documentId: sticky.documentId,
      targetUserId: currentUserId,
    });

    if (!isForwardedToUser) {
      return res.status(403).json({
        success: false,
        message: 'You can only approve or reject sticky notes on documents forwarded to you',
      });
    }

    // Capture approver's network IP address
    const ipAddress =
      req.headers['x-forwarded-for']?.split(',')[0].trim() ||
      req.socket?.remoteAddress ||
      req.ip ||
      '';

    const status = req.body.status || 'approve';
    if (!['approve', 'reject'].includes(status)) {
      return res.status(400).json({
        success: false,
        message: 'Status must be either "approve" or "reject"',
      });
    }

    const rejectionReason = (req.body.rejectionReason || '').trim();
    if (status === 'reject' && !rejectionReason) {
      return res.status(400).json({
        success: false,
        message: 'rejectionReason is required when status is reject',
      });
    }

    const isApproved = status === 'approve';
    const actionLabel = isApproved ? 'approved' : 'rejected';

    sticky.status = status;
    sticky.isApproved = isApproved;
    sticky.approvedBy = currentUserId;
    sticky.approvedByName = req.user.name || req.user.email || 'Admin';
    sticky.approvedAt = new Date();
    sticky.approvalIpAddress = ipAddress;
    sticky.rejectionReason = isApproved ? '' : rejectionReason;

    await sticky.save();

    await recordDocumentLog({
      fileId: sticky.documentId,
      user: req.user,
      action: isApproved ? 'Sticky Note Approved' : 'Sticky Note Rejected',
      details: `Sticky note (${sticky.color}) ${actionLabel} by ${sticky.approvedByName} from IP ${ipAddress}${isApproved ? '' : ` (Reason: ${rejectionReason})`}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: `Sticky note ${actionLabel} successfully`,
      data: sticky,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 3.5 Edit Sticky Note (PATCH /api/stickies/:id or PATCH /api/documents/:id/stickies/:stickyId)
 * Blocked if sticky.isLocked is true (locked once the file is forwarded/sent).
 */
export const updateSticky = async (req, res, next) => {
  try {
    if (req.body?.status !== undefined) {
      return await approveSticky(req, res, next);
    }

    const stickyId = req.params.stickyId || req.params.id;
    const targetDocId = req.params.id && req.params.stickyId ? req.params.id : null;

    if (!stickyId || !isValidObjectId(stickyId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid sticky note id',
      });
    }

    const sticky = await DocumentSticky.findById(stickyId);
    if (!sticky) {
      return res.status(404).json({
        success: false,
        message: 'Sticky note not found',
      });
    }

    if (targetDocId && sticky.documentId.toString() !== targetDocId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Sticky note does not belong to the specified document',
      });
    }

    const currentUserId = req.user.id || req.user._id;
    const isForwardedToUser = await DocumentForward.exists({
      documentId: sticky.documentId,
      targetUserId: currentUserId,
    });

    if (!isForwardedToUser) {
      return res.status(403).json({
        success: false,
        message: 'You can only approve or reject sticky notes on documents forwarded to you',
      });
    }

    if (sticky.isLocked) {
      return res.status(403).json({
        success: false,
        message: 'Note is locked after the file was sent and cannot be modified',
      });
    }

    const requesterId = (req.user.id || req.user._id || '').toString();
    const isOwner =
      sticky.userId?.toString() === requesterId || sticky.createdBy?.toString() === requesterId;
    const isAdmin = ['super_admin', 'ministry_admin', 'department_admin'].includes(req.user.role);

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to edit this sticky note',
      });
    }

    const { note, color, pageNumber } = req.body || {};
    if (note !== undefined) {
      if (!String(note).trim()) {
        return res.status(400).json({
          success: false,
          message: 'Sticky note text cannot be empty',
        });
      }
      sticky.note = String(note).trim();
    }
    if (color !== undefined) sticky.color = color;
    if (pageNumber !== undefined) {
      const parsedPage = parseInt(pageNumber, 10);
      if (Number.isFinite(parsedPage) && parsedPage >= 1) {
        sticky.pageNumber = parsedPage;
      }
    }

    if (req.file) {
      const moved = moveToDocumentFolder(req.file.path, sticky.documentId, 'stickies');
      sticky.attachmentUrl = moved ? moved.fileUrl : `/uploads/${req.file.filename}`;
      sticky.attachmentName = moved ? moved.filename : req.file.filename;
      sticky.attachmentOriginalName = req.file.originalname || '';
    }

    await sticky.save();

    await recordDocumentLog({
      fileId: sticky.documentId,
      user: req.user,
      action: 'Sticky Note Updated',
      details: `Sticky note (${sticky.color}) updated by ${req.user.name || req.user.email}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Sticky note updated successfully',
      data: sticky,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 4. Delete Sticky Note (DELETE /api/stickies/:id or DELETE /api/documents/:id/stickies/:stickyId)
 */
export const deleteSticky = async (req, res, next) => {
  try {
    const id = req.params.stickyId || req.params.id;
    const targetDocId = req.params.id && req.params.stickyId ? req.params.id : null;
    if (!id || !isValidObjectId(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid sticky note id',
      });
    }

    const sticky = await DocumentSticky.findById(id);
    if (!sticky) {
      return res.status(404).json({
        success: false,
        message: 'Sticky note not found',
      });
    }

    if (targetDocId && sticky.documentId.toString() !== targetDocId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Sticky note does not belong to the specified document',
      });
    }

    const currentUserId = req.user.id || req.user._id;
    const isForwardedToUser = await DocumentForward.exists({
      documentId: sticky.documentId,
      targetUserId: currentUserId,
    });

    if (!isForwardedToUser) {
      return res.status(403).json({
        success: false,
        message: 'You can only approve or reject sticky notes on documents forwarded to you',
      });
    }

    if (sticky.isLocked) {
      return res.status(403).json({
        success: false,
        message: 'Note is locked after the file was sent and cannot be deleted',
      });
    }

    // Only creator or admin can delete
    const requesterId = (req.user.id || req.user._id || '').toString();
    const isOwner = sticky.userId?.toString() === requesterId || sticky.createdBy?.toString() === requesterId;
    const isAdmin = ['super_admin', 'ministry_admin', 'department_admin'].includes(req.user.role);

    if (!isOwner && !isAdmin) {
      return res.status(403).json({
        success: false,
        message: 'You do not have permission to delete this sticky note',
      });
    }

    await DocumentSticky.findByIdAndDelete(id);

    await recordDocumentLog({
      fileId: sticky.documentId,
      user: req.user,
      action: 'Sticky Note Deleted',
      details: `Sticky note removed by ${req.user.name || req.user.email}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: 'Sticky note deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

export default {
  getStickiesByDocument,
  approveSticky,
  updateSticky,
  deleteSticky,
};

import mongoose from 'mongoose';
import { KmsDocument } from '../../models/kms/kms.document.model.js';
import { KmsWorkflowLog } from '../../models/kms/kms.workflow.log.model.js';
import { User } from '../../models/users/user.model.js';
import {
  sendKmsSuccess,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import { getRequestUserId } from '../../utils/kms/kms.query.util.js';
import { isKmsAdmin, evaluateDocumentAccess } from '../../services/kms/kms.acl.service.js';
import { recordKmsAudit } from '../../services/kms/kms.audit.service.js';
import { dispatchKmsSubscriptionAlerts } from '../../services/kms/kms.notification.service.js';

// User identity helper imported from ../utils/kms.query.util.js

const canReviewDocument = (user, doc, access) =>
  isKmsAdmin(user) ||
  Boolean(user?.permissions?.canReviewKms) ||
  Boolean(access?.review) ||
  Boolean(access?.knowledgeManager) ||
  (doc.currentReviewerId && String(doc.currentReviewerId) === String(getRequestUserId(user)));

const canPublishDocument = (user, access) =>
  isKmsAdmin(user) ||
  Boolean(user?.permissions?.canPublishKms) ||
  Boolean(access?.knowledgeManager);

const TRANSITION_RULES = {
  SUBMIT: {
    allowedFrom: ['Private', 'Rejected', 'Retracted'],
    toStatus: 'Pending',
    requireCentral: true,
    requireRemarks: false,
    checkPermission: ({ access, user }) => access.edit || access.knowledgeManager || isKmsAdmin(user),
  },
  APPROVE: {
    allowedFrom: ['Pending'],
    toStatus: 'Visible',
    requireCentral: true,
    requireRemarks: false,
    checkPermission: ({ user, doc, access }) => canReviewDocument(user, doc, access),
  },
  REJECT: {
    allowedFrom: ['Pending'],
    toStatus: 'Rejected',
    requireCentral: true,
    requireRemarks: true,
    checkPermission: ({ user, doc, access }) => canReviewDocument(user, doc, access),
  },
  PUBLISH: {
    allowedFrom: ['Visible', 'Retracted'],
    toStatus: 'Published',
    requireCentral: true,
    requireRemarks: false,
    checkPermission: ({ user, access }) => canPublishDocument(user, access),
  },
  RETRACT: {
    allowedFrom: ['Published', 'Visible'],
    toStatus: 'Retracted',
    requireCentral: true,
    requireRemarks: true,
    checkPermission: ({ user, access }) => canPublishDocument(user, access),
  },
  REVERT_TO_PRIVATE: {
    allowedFrom: ['Pending', 'Visible', 'Published', 'Rejected', 'Retracted', 'Archived'],
    toStatus: 'Private',
    requireCentral: false,
    requireRemarks: true,
    checkPermission: ({ access, user }) => access.edit || access.knowledgeManager || isKmsAdmin(user),
  },
  ARCHIVE: {
    allowedFrom: ['Private', 'Visible', 'Published', 'Rejected', 'Retracted'],
    toStatus: 'Archived',
    requireCentral: false,
    requireRemarks: false,
    checkPermission: ({ access, user, doc }) =>
      access.knowledgeManager || isKmsAdmin(user) || (doc.repositoryType === 'personal' && access.edit),
  },
};

const STATUS_TO_ACTION = {
  Pending: 'SUBMIT',
  Visible: 'APPROVE',
  Published: 'PUBLISH',
  Rejected: 'REJECT',
  Retracted: 'RETRACT',
  Private: 'REVERT_TO_PRIVATE',
  Archived: 'ARCHIVE',
};

/**
 * POST /api/kms/documents/:id/change-status
 * Unified workflow transition endpoint covering Submit, Approve, Reject, Publish, Retract, Revert & Archive.
 */
export const changeKmsDocumentStatus = async (req, res, next) => {
  try {
    const { status, decision, reviewerId, isVisibleInNoticeBoard, publishImmediately } = req.body || {};
    let action = status ? STATUS_TO_ACTION[status] : null;
    if (!action && decision) {
      const normalizedDecision = String(decision).toLowerCase();
      if (normalizedDecision === 'approve') action = 'APPROVE';
      else if (normalizedDecision === 'reject') action = 'REJECT';
    }

    if (!action) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Invalid target status '${status}'. Allowed: ${Object.keys(STATUS_TO_ACTION).join(', ')}`,
      });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const doc = await KmsDocument.findOne({ _id: id, isDeleted: false });
    if (!doc) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const access = await evaluateDocumentAccess(doc, req.user);
    if (!access.view) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const rule = TRANSITION_RULES[action];
    if (rule.requireCentral && doc.repositoryType !== 'central') {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'INVALID_REPOSITORY',
        message: 'Move this personal document to a Central Repository folder before submitting or publishing',
      });
    }

    if (!rule.checkPermission({ user: req.user, doc, access })) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: `You do not have permission to perform ${action}`,
      });
    }

    if (!rule.allowedFrom.includes(doc.status)) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'INVALID_WORKFLOW_TRANSITION',
        message: `Cannot perform ${action} while document is in '${doc.status}' state`,
      });
    }

    const trimmedRemarks = String(req.body?.remarks || '').trim();
    if (rule.requireRemarks && !trimmedRemarks) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'REMARKS_REQUIRED',
        message: `Remarks are required when performing ${action}`,
      });
    }

    const userId = getRequestUserId(req.user);
    let resolvedReviewerId = doc.currentReviewerId || null;
    if (action === 'SUBMIT') {
      if (reviewerId) {
        if (!mongoose.Types.ObjectId.isValid(reviewerId)) {
          return sendKmsError(res, { statusCode: 400, code: 'INVALID_REVIEWER', message: 'Invalid reviewerId' });
        }
        const reviewerUser = await User.findById(reviewerId).select('_id isActive').lean();
        if (!reviewerUser || reviewerUser.isActive === false) {
          return sendKmsError(res, {
            statusCode: 404,
            code: 'REVIEWER_NOT_FOUND',
            message: 'Assigned reviewer not found or inactive',
          });
        }
        resolvedReviewerId = reviewerUser._id;
      } else {
        resolvedReviewerId = null;
      }
    }

    const now = new Date();
    const docUpdates = { status: rule.toStatus };

    if (action === 'SUBMIT') {
      docUpdates.currentReviewerId = resolvedReviewerId;
    } else if (action === 'APPROVE') {
      docUpdates.approvedBy = userId;
      docUpdates.approvedAt = now;
      docUpdates.currentReviewerId = null;
      if (publishImmediately && canPublishDocument(req.user, access)) {
        docUpdates.status = 'Published';
        docUpdates.publishedBy = userId;
        docUpdates.publishedAt = now;
        docUpdates.isVisibleInNoticeBoard = Boolean(isVisibleInNoticeBoard);
      }
    } else if (action === 'REJECT') {
      docUpdates.currentReviewerId = null;
      docUpdates.isVisibleInNoticeBoard = false;
    } else if (action === 'PUBLISH') {
      docUpdates.publishedBy = userId;
      docUpdates.publishedAt = now;
      docUpdates.isVisibleInNoticeBoard =
        isVisibleInNoticeBoard !== undefined ? Boolean(isVisibleInNoticeBoard) : true;
    } else if (['RETRACT', 'REVERT_TO_PRIVATE', 'ARCHIVE'].includes(action)) {
      docUpdates.isVisibleInNoticeBoard = false;
      docUpdates.currentReviewerId = null;
    }

    const updatedDoc = await KmsDocument.findOneAndUpdate(
      { _id: doc._id, isDeleted: false, status: doc.status },
      { $set: docUpdates },
      { new: true }
    );

    if (!updatedDoc) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'WORKFLOW_CONFLICT',
        message: 'Document state changed concurrently. Please refresh and retry.',
      });
    }

    const workflowLog = await KmsWorkflowLog.create({
      documentId: doc._id,
      fromStatus: doc.status,
      toStatus: updatedDoc.status,
      action,
      actorId: userId,
      reviewerId: resolvedReviewerId,
      remarks: trimmedRemarks,
      isVisibleInNoticeBoard: Boolean(updatedDoc.isVisibleInNoticeBoard),
    });

    await recordKmsAudit({
      actorId: userId,
      action: `DOCUMENT_${action}`,
      targetType: 'Document',
      targetId: doc._id,
      metadata: {
        fromStatus: doc.status,
        toStatus: updatedDoc.status,
        remarks: trimmedRemarks,
        isVisibleInNoticeBoard: updatedDoc.isVisibleInNoticeBoard,
      },
      req,
    });

    if (updatedDoc.status === 'Published') {
      await dispatchKmsSubscriptionAlerts({
        document: updatedDoc,
        action: 'PUBLISHED',
        actorId: userId,
      });
    }

    return sendKmsSuccess(res, {
      data: {
        document: updatedDoc,
        workflowLog,
      },
    });
  } catch (err) {
    return next(err);
  }
};

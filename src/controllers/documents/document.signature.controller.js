import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../../config/app.config.js';
import { DocumentSignature } from '../../models/documents/document.signature.model.js';
import { DocumentSignatureHistory } from '../../models/documents/document.signature.history.model.js';
import { Document } from '../../models/documents/document.model.js';
import { DocumentForward } from '../../models/documents/document.forward.model.js';
import { Department } from '../../models/organization/department.model.js';
import { Ministry } from '../../models/organization/ministry.model.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { sendSignatureOtpEmail } from '../../utils/shared/mail.util.js';
import { generateSignatureStampPng } from '../../utils/documents/signature.image.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';

const toApiSignatureImageUrl = (documentId, signatureId, storedUrl) => {
  if (!storedUrl) return storedUrl;
  if (storedUrl.startsWith('/api/')) return storedUrl;
  return `/api/documents/${documentId}/signatures/${signatureId}/image`;
};

/**
 * 1. Request Digital Signature (POST /api/documents/:id/signatures/request)
 * Records IP and Device, generates 6-digit OTP, and emails it to the user.
 */
export const requestSignature = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    const document = await Document.findById(documentId);
    if (!document) {
      return res.status(404).json({
        success: false,
        message: 'Document not found',
      });
    }

    const existingSignature = await DocumentSignature.findOne({
      documentId: document._id,
      userId: req.user.id,
    })
      .select('_id isVerified')
      .lean();

    if (existingSignature) {
      if (!existingSignature.isVerified) {
        return res.status(409).json({
          success: false,
          message: 'OTP has already been sent for this document. Please verify it using verify-otp.',
          data: {
            signatureId: existingSignature._id,
            isVerified: false,
          },
        });
      }

      return res.status(409).json({
        success: false,
        message: 'You have already signed this document',
      });
    }

    // Capture user's current network IP and Device / User-Agent
    const ipAddress =
      req.headers['x-forwarded-for']?.split(',')[0].trim() ||
      req.socket?.remoteAddress ||
      req.ip ||
      '';

    const device = req.headers['user-agent'] || 'Unknown Device';

    // Generate secure 6-digit numeric OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const otpExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes expiry

    const signature = await DocumentSignature.create({
      documentId: document._id,
      userId: req.user.id,
      ipAddress,
      device,
      isVerified: false,
      status: 'pending',
      otp,
      otpExpiresAt,
    });

    // Send OTP to user's registered email
    const recipientEmail = req.user.email;
    await sendSignatureOtpEmail(recipientEmail, otp, document.title).catch((err) => {
      console.warn('Failed to send signature OTP email:', err.message);
    });

    await recordDocumentLog({
      fileId: document._id,
      fileNumber: document.fileNumber || '',
      user: req.user,
      action: 'Signature OTP Requested',
      details: `Digital signature requested by ${req.user.name || req.user.email} from IP: ${ipAddress}`,
      req,
    });

    res.status(201).json({
      success: true,
      message: 'Verification OTP has been sent to your registered email address.',
      data: {
        signatureId: signature._id,
        documentId: document._id,
        ipAddress,
        device,
        isVerified: false,
        status: 'pending',
        expiresInMinutes: 10,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 2. Verify Signature OTP (POST /api/documents/:id/signatures/:sigId/verify-otp)
 * Verifies the 6-digit OTP, marks isVerified: true, and sets signedAt timestamp.
 */
export const verifySignatureOtp = async (req, res, next) => {
  try {
    const { id: documentId, sigId } = req.params;
    const { otp } = req.body;

    if (!sigId || !isValidObjectId(sigId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid signature ID format',
      });
    }

    if (!otp || typeof otp !== 'string' || !otp.trim()) {
      return res.status(400).json({
        success: false,
        message: '6-digit OTP is required',
      });
    }

    const signature = await DocumentSignature.findOne({
      _id: sigId,
      documentId,
    });

    if (!signature) {
      return res.status(404).json({
        success: false,
        message: 'Signature record not found for this document',
      });
    }

    if (signature.userId.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You can only verify your own signature request',
      });
    }

    if (signature.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'This digital signature has already been verified',
      });
    }

    if (signature.otpExpiresAt && signature.otpExpiresAt < new Date()) {
      const newOtp = Math.floor(100000 + Math.random() * 900000).toString();
      const newOtpExpiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes expiry

      signature.otp = newOtp;
      signature.otpExpiresAt = newOtpExpiresAt;
      await signature.save();

      const document = await Document.findById(signature.documentId)
        .select('title fileNumber')
        .lean();

      await sendSignatureOtpEmail(req.user.email, newOtp, document?.title || 'Document').catch(
        (err) => {
          console.warn('Failed to resend expired signature OTP email:', err.message);
        }
      );

      await recordDocumentLog({
        fileId: signature.documentId,
        fileNumber: document?.fileNumber || '',
        user: req.user,
        action: 'Signature OTP Resent',
        details: `Previous OTP expired. A new OTP was automatically sent to ${req.user.email}.`,
        req,
      });

      return res.status(400).json({
        success: false,
        message: 'OTP has expired. A new 6-digit OTP has been sent to your registered email address.',
        data: {
          signatureId: signature._id,
          otpResent: true,
          expiresInMinutes: 10,
        },
      });
    }

    if (signature.otp !== otp.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Invalid OTP code. Please enter the correct code from your email',
      });
    }

    // Resolve ministry/department name in at most one lean query for the signature stamp
    let ministryName = '';
    if (req.user.departmentId) {
      const dept = await Department.findById(req.user.departmentId)
        .populate('ministryId', 'name')
        .select('name ministryId')
        .lean();
      ministryName = dept?.ministryId?.name || dept?.name || '';
    } else if (req.user.ministryId) {
      const ministry = await Ministry.findById(req.user.ministryId).select('name').lean();
      ministryName = ministry?.name || '';
    }

    const signedAt = new Date();
    const signatureImageUrl = await generateSignatureStampPng({
      documentId: signature.documentId,
      signatureId: signature._id,
      signerName: req.user.name || req.user.email,
      designation: req.user.designation || '',
      employeeId: req.user.employeeId || '',
      ministryName,
      signatoryLabel: req.user.isAuthorizedOfficer ? 'Executive Signatory' : 'Authorized Signatory',
      signedAt,
    });

    // Mark verified and auto-approve, attach generated PNG stamp, and set timestamps
    signature.isVerified = true;
    signature.status = 'approve';
    signature.signedAt = signedAt;
    signature.approvedAt = signedAt;
    signature.signatureImageUrl = signatureImageUrl;
    signature.otp = undefined;
    signature.otpExpiresAt = undefined;
    await signature.save();

    await recordDocumentLog({
      fileId: signature.documentId,
      user: req.user,
      action: 'Signature OTP Verified',
      details: `Digital signature verified via OTP and approved automatically for ${req.user.name || req.user.email}.`,
      req,
    });

    const responseData = signature.toJSON();
    responseData.signatureImageUrl = toApiSignatureImageUrl(
      signature.documentId,
      signature._id,
      signature.signatureImageUrl
    );

    res.status(200).json({
      success: true,
      message: 'Digital signature verified and approved successfully via OTP.',
      data: responseData,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 3. Admin Review Signature (PATCH /api/documents/:id/signatures/:sigId/review)
 * Super Admin or Department Admin approves or rejects the verified signature.
 */
export const reviewSignature = async (req, res, next) => {
  try {
    const { id: documentId, sigId } = req.params;
    const { status, rejectionReason } = req.body;

    if (!sigId || !isValidObjectId(sigId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid signature ID format',
      });
    }

    const validDecisions = ['approve', 'reject'];
    if (!status || !validDecisions.includes(status.toLowerCase())) {
      return res.status(400).json({
        success: false,
        message: "Status must be either 'approve' or 'reject'",
      });
    }

    const signature = await DocumentSignature.findOne({
      _id: sigId,
      documentId,
    }).populate('userId', 'name email designation departmentId');

    if (!signature) {
      return res.status(404).json({
        success: false,
        message: 'Signature record not found',
      });
    }

    if (!signature.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'Cannot review or approve a signature that has not completed email OTP verification',
      });
    }

    const decision = status.toLowerCase();
    signature.status = decision;
    signature.approvedBy = req.user.id;
    signature.approvedAt = new Date();

    if (decision === 'reject') {
      signature.rejectionReason = (rejectionReason || 'Rejected by reviewing authority').trim();
    } else {
      signature.rejectionReason = '';
    }

    await signature.save();

    await recordDocumentLog({
      fileId: signature.documentId,
      user: req.user,
      action: decision === 'approve' ? 'Signature Approved' : 'Signature Rejected',
      details: `Digital signature for ${signature.userId?.name || signature.userId?.email} marked as '${decision}' by ${req.user.name || req.user.email}${decision === 'reject' ? ` (Reason: ${signature.rejectionReason})` : ''}`,
      req,
    });

    res.status(200).json({
      success: true,
      message: `Digital signature ${decision === 'approve' ? 'approved' : 'rejected'} successfully`,
      data: signature,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 4. List All Signatures for a Document (GET /api/documents/:id/signatures)
 * Optional query params:
 *   - ?signatureId=<ObjectId>
 *   - ?userId=<ObjectId>
 *   - ?signedPage=<positive integer>
 *   - ?history=true  (returns flat DocumentSignatureHistory entries in `data`)
 *   - ?page=1&pageSize=10  (also supports limit)
 */
export const getDocumentSignatures = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    const { signatureId, userId, signedPage, history } = req.query;

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (signatureId && !isValidObjectId(signatureId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid signatureId filter format',
      });
    }

    if (userId && !isValidObjectId(userId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid userId filter format',
      });
    }

    let parsedPageNumber = null;
    if (signedPage !== undefined && String(signedPage).trim() !== '') {
      parsedPageNumber = Number(signedPage);
      if (!Number.isInteger(parsedPageNumber) || parsedPageNumber < 1) {
        return res.status(400).json({
          success: false,
          message: 'signedPage must be a positive integer (1 or greater)',
        });
      }
    }

    const { page, pageSize, skip } = getPaginationParams(req.query);
    const shouldReturnHistory = String(history || '').toLowerCase() === 'true';

    if (shouldReturnHistory) {
      const historyFilter = { documentId };
      if (signatureId) historyFilter.signatureId = signatureId;
      if (userId) historyFilter.userId = userId;
      if (parsedPageNumber !== null) historyFilter.pageNumber = parsedPageNumber;

      const [entries, total] = await Promise.all([
        DocumentSignatureHistory.find(historyFilter)
          .select('position signatureId userId pageNumber notes createdAt')
          .populate('signatureId', 'signatureImageUrl')
          .populate('userId', 'name email employeeId designation')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(pageSize),
        DocumentSignatureHistory.countDocuments(historyFilter),
      ]);

      const formattedEntries = entries.map((entry) => {
        const obj = entry.toJSON();
        if (obj.signatureId && obj.signatureId.signatureImageUrl) {
          obj.signatureId.signatureImageUrl = toApiSignatureImageUrl(
            documentId,
            obj.signatureId.id || obj.signatureId._id,
            obj.signatureId.signatureImageUrl
          );
        }
        return {
          position: obj.position,
          signatureId: obj.signatureId,
          userId: obj.userId,
          pageNumber: obj.pageNumber,
          notes: obj.notes,
          signedAt: obj.createdAt,
          id: obj.id,
        };
      });

      return res.status(200).json(
        formatPaginatedResponse({ total, page, pageSize, data: formattedEntries })
      );
    }

    const signatureFilter = { documentId };
    if (signatureId) signatureFilter._id = signatureId;
    if (userId) signatureFilter.userId = userId;

    if (parsedPageNumber !== null) {
      const matchedSigIds = await DocumentSignatureHistory.distinct('signatureId', {
        documentId,
        pageNumber: parsedPageNumber,
      });

      if (signatureFilter._id) {
        const requestedId = signatureFilter._id.toString();
        const isMatched = matchedSigIds.some((id) => id.toString() === requestedId);
        signatureFilter._id = isMatched ? signatureFilter._id : { $in: [] };
      } else {
        signatureFilter._id = { $in: matchedSigIds };
      }
    }

    const [signatures, total] = await Promise.all([
      DocumentSignature.find(signatureFilter)
        .select('userId signedAt isVerified status signatureImageUrl createdAt')
        .populate('userId', 'name email designation employeeId departmentId')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageSize),
      DocumentSignature.countDocuments(signatureFilter),
    ]);

    const formattedSignatures = signatures.map((sig) => {
      const obj = sig.toJSON();
      if (obj.signatureImageUrl) {
        obj.signatureImageUrl = toApiSignatureImageUrl(
          documentId,
          obj.id || obj._id,
          obj.signatureImageUrl
        );
      }
      return obj;
    });

    return res.status(200).json(
      formatPaginatedResponse({ total, page, pageSize, data: formattedSignatures })
    );
  } catch (error) {
    next(error);
  }
};

/**
 * 5. Record Signature History (POST /api/documents/:id/signatures/history)
 * Stores a separate history entry with pageNumber, optional position, and notes.
 * Prevents duplicate entries for the same documentId + signatureId + pageNumber.
 */
export const addSignatureHistory = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    const { signatureId, pageNumber, position, notes } = req.body;

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (!signatureId || !isValidObjectId(signatureId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid signatureId is required',
      });
    }

    const parsedPage = Number(pageNumber);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      return res.status(400).json({
        success: false,
        message: 'pageNumber must be a positive integer (1 or greater)',
      });
    }

    const normalizedPosition = { x: null, y: null, width: null, height: null };
    if (position && typeof position === 'object') {
      for (const key of ['x', 'y', 'width', 'height']) {
        if (position[key] !== undefined && position[key] !== null) {
          const val = Number(position[key]);
          if (!Number.isFinite(val)) {
            return res.status(400).json({
              success: false,
              message: `position.${key} must be a valid number`,
            });
          }
          normalizedPosition[key] = val;
        }
      }
    }

    const signature = await DocumentSignature.findOne({
      _id: signatureId,
      documentId,
    })
      .select('_id userId isVerified')
      .lean();

    if (!signature) {
      return res.status(404).json({
        success: false,
        message: 'Signature record not found for this document',
      });
    }

    if (signature.userId.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You can only add history for your own digital signature',
      });
    }

    if (!signature.isVerified) {
      return res.status(400).json({
        success: false,
        message: 'Signature must be verified via OTP before adding it to a page',
      });
    }

    const existingEntry = await DocumentSignatureHistory.findOne({
      documentId,
      signatureId,
      pageNumber: parsedPage,
    })
      .select('_id')
      .lean();

    if (existingEntry) {
      return res.status(409).json({
        success: false,
        message: `Signature is already placed on page ${parsedPage} for this document`,
      });
    }

    const entry = await DocumentSignatureHistory.create({
      documentId,
      signatureId,
      userId: req.user.id,
      pageNumber: parsedPage,
      position: normalizedPosition,
      notes: typeof notes === 'string' ? notes.trim() : '',
    });

    res.status(201).json({
      success: true,
      message: 'Signature history recorded successfully',
      data: entry,
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Signature is already placed on this page for this document',
      });
    }
    next(error);
  }
};

/**
 * 7. Update Signature History (PATCH /api/documents/:id/signatures/history)
 * Updates only position and/or notes for the entry matching signatureId and pageNumber.
 */
export const updateSignatureHistory = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    const { signatureId, pageNumber, position, notes } = req.body;

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (!signatureId || !isValidObjectId(signatureId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid signatureId is required',
      });
    }

    const parsedPage = Number(pageNumber);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      return res.status(400).json({
        success: false,
        message: 'pageNumber must be a positive integer (1 or greater)',
      });
    }

    const updateFields = {};
    if (position !== undefined) {
      if (!position || typeof position !== 'object') {
        return res.status(400).json({
          success: false,
          message: 'position must be an object with numeric x, y, width, height fields',
        });
      }
      for (const key of ['x', 'y', 'width', 'height']) {
        if (position[key] !== undefined && position[key] !== null) {
          const val = Number(position[key]);
          if (!Number.isFinite(val)) {
            return res.status(400).json({
              success: false,
              message: `position.${key} must be a valid number`,
            });
          }
          updateFields[`position.${key}`] = val;
        }
      }
    }

    if (notes !== undefined) {
      updateFields.notes = typeof notes === 'string' ? notes.trim() : '';
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Provide position and/or notes to update',
      });
    }

    const filter = { documentId, signatureId, pageNumber: parsedPage };
    const isAdmin = ['super_admin', 'department_admin'].includes(req.user.role);
    if (!isAdmin) {
      filter.userId = req.user.id;
    }

    const updated = await DocumentSignatureHistory.findOneAndUpdate(
      filter,
      { $set: updateFields },
      { new: true, runValidators: true }
    );

    if (!updated) {
      return res.status(404).json({
        success: false,
        message: 'Signature history entry not found for the given signatureId and pageNumber',
      });
    }

    res.status(200).json({
      success: true,
      message: 'Signature history updated successfully',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * 8. Delete Signature History Entry (DELETE /api/documents/:id/signatures/history)
 * Deletes a history entry matching signatureId and pageNumber (from body or query).
 */
export const deleteSignatureHistory = async (req, res, next) => {
  try {
    const documentId = req.params.id;
    const signatureId = req.body?.signatureId ?? req.query?.signatureId;
    const pageNumber = req.body?.pageNumber ?? req.query?.pageNumber;

    if (!documentId || !isValidObjectId(documentId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID format',
      });
    }

    if (!signatureId || !isValidObjectId(signatureId)) {
      return res.status(400).json({
        success: false,
        message: 'Valid signatureId is required',
      });
    }

    const parsedPage = Number(pageNumber);
    if (!Number.isInteger(parsedPage) || parsedPage < 1) {
      return res.status(400).json({
        success: false,
        message: 'pageNumber must be a positive integer (1 or greater)',
      });
    }

    const filter = { documentId, signatureId, pageNumber: parsedPage };
    const existing = await DocumentSignatureHistory.findOne(filter);
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: 'Signature history entry not found for the given signatureId and pageNumber',
      });
    }

    if (existing.userId.toString() !== req.user.id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You can only delete your own signature history entry',
      });
    }

    const forwardedAfterPlacement = await DocumentForward.exists({
      documentId,
      status: { $in: ['sent', 'resend', 'receive'] },
      forwardedAt: { $gte: existing.createdAt },
    });

    if (forwardedAfterPlacement) {
      return res.status(403).json({
        success: false,
        message: 'Cannot delete a signature history entry after the document has been forwarded',
      });
    }

    await DocumentSignatureHistory.deleteOne({ _id: existing._id });

    res.status(200).json({
      success: true,
      message: 'Signature history entry deleted successfully',
      data: existing,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Stream signature stamp PNG via /api route so reverse proxies don't bypass Express CORS/auth.
 * (GET /api/documents/:id/signatures/:sigId/image)
 */
export const getSignatureImage = async (req, res, next) => {
  try {
    const { id: documentId, sigId } = req.params;

    if (!documentId || !isValidObjectId(documentId) || !sigId || !isValidObjectId(sigId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid document ID or signature ID format',
      });
    }

    const baseUploadDir = path.resolve(process.cwd(), appConfig.uploadDir || 'uploads');
    const filePath = path.join(baseUploadDir, 'uploaded-files', documentId, 'signatures', `${sigId}.png`);

    if (!fs.existsSync(filePath)) {
      return res.status(404).json({
        success: false,
        message: 'Signature image not found',
      });
    }

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    return res.sendFile(filePath);
  } catch (error) {
    next(error);
  }
};

export default {
  requestSignature,
  verifySignatureOtp,
  reviewSignature,
  getDocumentSignatures,
  getSignatureImage,
  addSignatureHistory,
  updateSignatureHistory,
  deleteSignatureHistory,
};

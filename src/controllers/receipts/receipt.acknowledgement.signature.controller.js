import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import mongoose from 'mongoose';
import { ReceiptAcknowledgement as Ack } from '../../models/receipts/receipt.acknowledgement.model.js';
import { loadAck } from './receipt.acknowledgement.controller.js';
import { appConfig } from '../../config/app.config.js';
import { sendSignatureOtpEmail } from '../../utils/shared/mail.util.js';
import { generateSignatureStampPng } from '../../utils/documents/signature.image.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import { acknowledgementPrivateRoot } from '../../middlewares/receipts/receipt.acknowledgement.upload.js';

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const userIdOf = (req) => req.user.id || req.user._id;
const digest = (ackId, signatureId, userId, otp) =>
  createHmac('sha256', appConfig.jwtSecret)
    .update([ackId, signatureId, userId, otp].join(':')).digest('hex');
const imageUrl = (ackId, signatureId) =>
  '/api/receipts/acknowledgements/' + ackId + '/signatures/' + signatureId + '/image';

const publicSignature = (signature) => {
  if (!signature) return null;
  const value = signature.toObject ? signature.toObject() : { ...signature };
  delete value.otpHash;
  delete value.otpExpiresAt;
  delete value.imagePath;
  delete value.attempts;
  return value;
};

export const requestAcknowledgementSignature = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    if (!appConfig.jwtSecret || !req.user.email) return fail(res, 503, 'Signature OTP service is not configured');
    if (ack.status !== 'created' || !ack.attachment?.filePath) {
      return fail(res, 409, 'A created acknowledgement with an uploaded PDF is required');
    }
    const signatureId = new mongoose.Types.ObjectId();
    const otp = randomInt(100000, 1000000).toString();
    const now = new Date();
    console.log(`Signature OTP for acknowledgement ${ack._id} requested by user ${userIdOf(req)}: ${otp}`);
    const updated = await Ack.findOneAndUpdate({
      _id: ack._id, status: 'created',
      $or: [
        { 'digitalSignature.requestedAt': { $exists: false } },
        { 'digitalSignature.requestedAt': { $lte: new Date(now.getTime() - 60000) } },
      ],
    }, { $set: { digitalSignature: {
      _id: signatureId, userId: userIdOf(req), ipAddress: req.ip || req.socket?.remoteAddress || '',
      device: String(req.headers['user-agent'] || '').slice(0, 500), requestedAt: now,
      otpHash: digest(ack._id, signatureId, userIdOf(req), otp),
      otpExpiresAt: new Date(now.getTime() + 10 * 60 * 1000), attempts: 0, isVerified: false,
    } } }, { new: true, runValidators: true });
    if (!updated) return fail(res, 429, 'Wait before requesting another signature OTP');
    try {
      await sendSignatureOtpEmail(req.user.email, otp, ack.subject, {
        ipAddress: req.ip || '', senderUserName: req.user.name || '',
      });
    } catch {
      await Ack.updateOne({ _id: ack._id, 'digitalSignature._id': signatureId }, { $unset: { digitalSignature: 1 } });
      return fail(res, 502, 'Unable to send signature OTP email');
    }
    return res.status(201).json({ success: true, message: 'Signature OTP sent to your registered email', data: {
      acknowledgementId: ack._id, signatureId, expiresInMinutes: 10, isVerified: false,
    } });
  } catch (error) { next(error); }
};

export const verifyAcknowledgementSignature = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    const { sigId } = req.params;
    const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';
    if (!isValidObjectId(sigId) || !/^\d{6}$/.test(otp)) return fail(res, 400, 'Valid signature ID and six digit OTP are required');
    if (!appConfig.jwtSecret) return fail(res, 503, 'Signature OTP service is not configured');
    const signature = ack.digitalSignature;
    if (!signature || signature._id.toString() !== sigId) return fail(res, 404, 'Signature request not found');
    if (signature.userId.toString() !== userIdOf(req).toString()) return fail(res, 403, 'Only the requesting user can verify this OTP');
    let signedAt = signature.signedAt;
    if (signature.isVerified && signature.imagePath) return fail(res, 409, 'Signature already verified');
    if (!signature.isVerified) {
      if (!signature.otpExpiresAt || signature.otpExpiresAt <= new Date() || signature.attempts >= 5) {
        return fail(res, 400, 'OTP expired or attempt limit reached. Request a new OTP.');
      }
      const expected = Buffer.from(signature.otpHash || '', 'hex');
      const supplied = Buffer.from(digest(ack._id, sigId, userIdOf(req), otp), 'hex');
      const filter = {
        _id: ack._id, status: 'created', 'digitalSignature._id': sigId,
        'digitalSignature.userId': userIdOf(req), 'digitalSignature.isVerified': false,
        'digitalSignature.otpExpiresAt': { $gt: new Date() }, 'digitalSignature.attempts': { $lt: 5 },
      };
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
        await Ack.updateOne(filter, { $inc: { 'digitalSignature.attempts': 1 } });
        return fail(res, 400, 'Invalid OTP');
      }
      signedAt = new Date();
      const consumed = await Ack.findOneAndUpdate(
        { ...filter, 'digitalSignature.otpHash': signature.otpHash },
        { $set: { 'digitalSignature.isVerified': true, 'digitalSignature.signedAt': signedAt },
          $unset: { 'digitalSignature.otpHash': 1, 'digitalSignature.otpExpiresAt': 1 } },
        { new: true }
      );
      if (!consumed) return fail(res, 409, 'Signature request changed or expired');
    }
    let imagePath;
    try {
      imagePath = await generateSignatureStampPng({
        documentId: ack._id, signatureId: sigId, signerName: req.user.name || req.user.email,
        designation: req.user.designation || '', employeeId: req.user.employeeId || '',
        signatoryLabel: req.user.isAuthorizedOfficer ? 'Executive Signatory' : 'Authorized Signatory',
        signedAt, outputDirectory: acknowledgementPrivateRoot,
      });
      const image = imageUrl(ack._id, sigId);
      const saved = await Ack.updateOne({ _id: ack._id, status: 'created', 'digitalSignature._id': sigId,
        'digitalSignature.isVerified': true }, { $set: { 'digitalSignature.imagePath': imagePath, 'digitalSignature.imageUrl': image } });
      if (!saved.matchedCount) {
        await unlink(imagePath).catch(() => {});
        return fail(res, 409, 'Signature request changed');
      }
      return res.json({ success: true, message: 'Signature OTP verified', data: {
        signatureId: sigId, acknowledgementId: ack._id, isVerified: true, signedAt, imageUrl: image,
      } });
    } catch (error) {
      // Preserve the verified OTP record if image generation or persistence fails.
      // The requesting user can retry verification to regenerate the image.
      if (imagePath) await unlink(imagePath).catch(() => {});
      throw error;
    }
  } catch (error) { next(error); }
};

export const viewAcknowledgementSignatureImage = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    const signature = ack.digitalSignature;
    if (!isValidObjectId(req.params.sigId) || !signature || signature._id.toString() !== req.params.sigId ||
      !signature.isVerified || !signature.imagePath) return fail(res, 404, 'Verified signature image not found');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    return res.sendFile(signature.imagePath, (error) => { if (error) next(error); });
  } catch (error) { next(error); }
};

export const listAcknowledgementSignatures = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    const signature = publicSignature(ack.digitalSignature);
    return res.json({ success: true, data: signature ? [signature] : [] });
  } catch (error) { next(error); }
};

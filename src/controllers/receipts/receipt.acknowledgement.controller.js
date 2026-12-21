import { open } from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import mongoose from 'mongoose';
import { Receipt } from '../../models/receipts/receipt.model.js';
import { ReceiptMovement } from '../../models/receipts/receipt.movement.model.js';
import { DocumentContact } from '../../models/documents/document.contact.model.js';
import { ReceiptAcknowledgement as Ack } from '../../models/receipts/receipt.acknowledgement.model.js';
import { ReceiptAcknowledgementRecipient as Recipient } from '../../models/receipts/receipt.acknowledgement.recipient.model.js';
import { User } from '../../models/users/user.model.js';
import { Notification } from '../../models/notifications/notification.model.js';
import { sendMail } from '../../utils/shared/mail.util.js';
import { getPaginationParams, formatPaginatedResponse } from '../../utils/shared/pagination.util.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';
import { canManageAcknowledgement, validateAcknowledgementRecipients, acknowledgementUserScope, publicRecipientFields } from '../../utils/receipts/receipt.acknowledgement.util.js';

const fail = (res, code, message) => res.status(code).json({ success: false, message });
const userIdOf = (req) => req.user.id || req.user._id;

const loadReceipt = async (req, res, id) => {
  if (!isValidObjectId(id)) { fail(res, 400, 'Invalid receipt ID'); return null; }
  const receipt = await Receipt.findById(id).lean();
  if (!receipt) { fail(res, 404, 'Receipt not found'); return null; }
  const sentByUser = await ReceiptMovement.exists({
    receiptId: id, fromUserId: userIdOf(req), status: { $ne: 'recalled' },
  });
  if (!canManageAcknowledgement(req.user, receipt, Boolean(sentByUser))) {
    fail(res, 403, 'Receipt acknowledgement access denied'); return null;
  }
  return receipt;
};

export const loadAck = async (req, res) => {
  if (!isValidObjectId(req.params.id)) { fail(res, 400, 'Invalid acknowledgement ID'); return null; }
  const ack = await Ack.findById(req.params.id);
  if (!ack) { fail(res, 404, 'Acknowledgement not found'); return null; }
  if (!await loadReceipt(req, res, ack.receiptId)) return null;
  return ack;
};

const cleanContent = (body) => {
  const subject = typeof body?.subject === 'string' ? body.subject.trim() : '';
  const content = typeof body?.content === 'string' ? body.content.trim() : '';
  if (!subject || subject.length > 300 || !content || content.length > 100000) return null;
  return { subject, content };
};

const fileUrl = (id) => '/api/receipts/acknowledgements/' + id + '/file/stream';

const uploadedAttachment = async (req, res, id) => {
  if (!req.file) return {};
  const file = await open(req.file.path, 'r');
  try {
    const header = Buffer.alloc(5);
    const { bytesRead } = await file.read(header, 0, 5, 0);
    if (bytesRead !== 5 || header.toString() !== '%PDF-') {
      fail(res, 400, 'Invalid PDF file');
      return null;
    }
  } finally { await file.close(); }
  return { attachment: {
    filePath: req.file.path, fileUrl: fileUrl(id), originalName: req.file.originalname, size: req.file.size,
  } };
};

export const createAcknowledgement = async (req, res, next) => {
  try {
    const receipt = await loadReceipt(req, res, req.params.receiptId);
    if (!receipt) return;
    const fields = cleanContent(req.body);
    if (!fields) return fail(res, 400, 'Valid subject and content are required');
    const acknowledgementId = new mongoose.Types.ObjectId();
    const attachment = await uploadedAttachment(req, res, acknowledgementId);
    if (!attachment) return;
    const contact = await DocumentContact.findOne({ receiptId: receipt._id }).lean();
    const ack = await Ack.create({
      _id: acknowledgementId,
      receiptId: receipt._id,
      acknowledgementNumber: receipt.receiptNumber + '-ACK',
      ...fields,
      ...attachment,
      createdBy: userIdOf(req),
    });
    if (req.file) req.keepAcknowledgementUpload = true;
    return res.status(201).json({ success: true, data: { ...ack.toObject(), suggestedRecipient: contact || null } });
  } catch (error) {
    if (error.code === 11000) return fail(res, 409, 'Acknowledgement already exists for this receipt');
    next(error);
  }
};

export const listAcknowledgements = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const userId = userIdOf(req);
    // Limit the receipt set to the same relationships accepted by loadReceipt.
    const sentIds = await ReceiptMovement.distinct('receiptId', { fromUserId: userId, status: { $ne: 'recalled' } });
    const receipts = await Receipt.find({
      status: { $ne: 'closed' },
      $or: [{ currentHolderId: userId }, { status: 'created', createdBy: userId }, { _id: { $in: sentIds } }],
    }).distinct('_id');
    const filter = { receiptId: { $in: receipts }, status: 'created' };
    const [total, data] = await Promise.all([
      Ack.countDocuments(filter),
      Ack.find(filter).select('-digitalSignature.otpHash -digitalSignature.otpExpiresAt -digitalSignature.imagePath -digitalSignature.attempts -attachment.filePath -signature.filePath').sort({ createdAt: -1, _id: -1 }).skip(skip).limit(pageSize).lean(),
    ]);
    return res.json(formatPaginatedResponse({ total, page, pageSize, data }));
  } catch (error) { next(error); }
};

export const getAcknowledgement = async (req, res, next) => {
  try {
    if (req.query.format === 'pdf') return streamAcknowledgementFile(req, res, next);
    const ack = await loadAck(req, res);
    if (!ack) return;
    const recipients = await Recipient.find({ acknowledgementId: ack._id }).lean();
    return res.json({ success: true, data: { ...ack.toObject(), recipients } });
  } catch (error) { next(error); }
};

// Files are resolved from the acknowledgement record after authorization.
export const streamAcknowledgementFile = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) return fail(res, 400, 'Invalid acknowledgement ID');
    const ack = await Ack.findById(req.params.id).lean();
    if (!ack) return fail(res, 404, 'Acknowledgement not found');
    const recipient = await Recipient.exists({
      acknowledgementId: ack._id, userId: userIdOf(req), type: 'internal', status: 'sent',
    });
    if (!recipient) {
      const receipt = await Receipt.findById(ack.receiptId).lean();
      if (!receipt) return fail(res, 404, 'Receipt not found');
      const sentByUser = await ReceiptMovement.exists({
        receiptId: ack.receiptId, fromUserId: userIdOf(req), status: { $ne: 'recalled' },
      });
      if (!canManageAcknowledgement(req.user, receipt, Boolean(sentByUser))) {
        return fail(res, 403, 'Acknowledgement file access denied');
      }
    }
    const filePath = ack.signature?.filePath || ack.attachment?.filePath;
    if (!filePath) return fail(res, 404, 'Acknowledgement PDF not found');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', (req.query.download === 'true' ? 'attachment' : 'inline') + '; filename="acknowledgement-' + ack._id + '.pdf"');
    const stream = createReadStream(path.resolve(filePath));
    stream.on('error', (error) => {
      if (res.headersSent) return res.destroy(error);
      if (error.code === 'ENOENT') return fail(res, 404, 'Acknowledgement PDF not found');
      next(error);
    });
    res.on('close', () => stream.destroy());
    return stream.pipe(res);
  } catch (error) { next(error); }
};

export const editAcknowledgement = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    const fields = cleanContent(req.body);
    if (!fields) return fail(res, 400, 'Valid subject and content are required');
    const attachment = await uploadedAttachment(req, res, ack._id);
    if (!attachment) return;
    const updated = await Ack.findOneAndUpdate({ _id: ack._id, status: 'created' }, { $set: { ...fields, ...attachment } }, { new: true, runValidators: true });
    if (!updated) return fail(res, 409, 'Only unsigned created acknowledgements can be edited');
    if (req.file) req.keepAcknowledgementUpload = true;
    return res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

// Ink signing stores an uploaded signed PDF. DSC/eSign require provider integration.
export const signAcknowledgement = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    const mode = req.body?.mode;
    if (!['ink', 'otp'].includes(mode)) return fail(res, 400, 'Signing mode must be ink or otp');
    if (mode === 'otp') {
      const digital = ack.digitalSignature;
      if (!isValidObjectId(req.body?.signatureId) || !digital?.isVerified ||
        !digital.imagePath || digital._id.toString() !== req.body.signatureId || digital.userId.toString() !== userIdOf(req).toString()) {
        return fail(res, 403, 'A verified signature belonging to this user is required');
      }
    }
    if (!req.file) return fail(res, 400, 'Signed PDF is required');
    const file = await open(req.file.path, 'r');
    try {
      const header = Buffer.alloc(5);
      const { bytesRead } = await file.read(header, 0, 5, 0);
      if (bytesRead !== 5 || header.toString() !== '%PDF-') return fail(res, 400, 'Invalid PDF file');
    } finally { await file.close(); }
    const filter = { _id: ack._id, status: 'created' };
    if (mode === 'otp') {
      filter['digitalSignature._id'] = ack.digitalSignature._id;
      filter['digitalSignature.isVerified'] = true;
      filter['digitalSignature.userId'] = userIdOf(req);
    }
    const updated = await Ack.findOneAndUpdate(
      filter,
      { $set: { status: 'signed', signature: { mode, signatureId: mode === 'otp' ? ack.digitalSignature._id : null,
        filePath: req.file.path, fileUrl: fileUrl(ack._id), signedAt: new Date(), signedBy: userIdOf(req) } } },
      { new: true, runValidators: true }
    );
    if (!updated) return fail(res, 409, 'Acknowledgement is no longer editable');
    req.keepAcknowledgementUpload = true;
    return res.json({ success: true, data: updated });
  } catch (error) { next(error); }
};

// Previously dispatched public recipients added by the current user.
export const listPublicAcknowledgementRecipients = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 200) : '';
    const userId = new mongoose.Types.ObjectId(userIdOf(req));
    const earlierAcks = await Ack.distinct('_id', { createdBy: userId });
    const ownership = [{ addedBy: userId }, { addedBy: null, acknowledgementId: { $in: earlierAcks } }];
    const match = { $or: ownership, type: 'public', status: 'sent' };
    if (search) {
      const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(escaped, 'i');
      match.$and = [{ $or: ['name', 'designation', 'address', 'organization', 'email'].map((key) => ({ [key]: regex })) }];
    }
    const [result] = await Recipient.aggregate([
      { $match: match }, { $sort: { createdAt: -1, _id: -1 } },
      { $group: {
        _id: { name: { $toLower: { $ifNull: ['$name', ''] } },
          address: { $toLower: { $ifNull: ['$address', ''] } }, email: { $toLower: { $ifNull: ['$email', ''] } } },
        record: { $first: '$$ROOT' },
      } },
      { $replaceRoot: { newRoot: '$record' } }, { $sort: { name: 1, _id: 1 } },
      { $facet: { metadata: [{ $count: 'total' }], data: [
        { $skip: skip }, { $limit: pageSize },
        { $project: { name: 1, designation: 1, address: 1, organization: 1, ministryDepartment: 1,
          country: 1, state: 1, city: 1, pincode: 1, landline: 1, fax: 1, email: 1, mobile: 1 } },
      ] } },
    ]);
    return res.json(formatPaginatedResponse({ total: result?.metadata[0]?.total || 0, page, pageSize, data: result?.data || [] }));
  } catch (error) { next(error); }
};

const resolveRecipients = async (req, items) => {
  if (!Array.isArray(items) || !items.length || items.length > 100) return { error: 'Provide between 1 and 100 recipients' };
  if (items.some((r) => !r || !['public', 'internal', 'external'].includes(r.type))) return { error: 'Invalid recipient type' };
  const internal = items.filter((r) => r.type === 'internal');
  const saved = items.filter((r) => r.type === 'public' && r.recipientId);
  if (internal.some((r) => !isValidObjectId(r.userId)) || saved.some((r) => !isValidObjectId(r.recipientId))) {
    return { error: 'Invalid recipient or user ID' };
  }
  const scope = acknowledgementUserScope(req.user);
  if (internal.length && !scope) return { error: 'Internal recipient scope unavailable' };
  const earlierAcks = saved.length ? await Ack.distinct('_id', { createdBy: userIdOf(req) }) : [];
  const [users, contacts] = await Promise.all([
    internal.length ? User.find({ ...scope, _id: { $in: internal.map((r) => r.userId) } }).select('name designation email phone').lean() : [],
    saved.length ? Recipient.find({ _id: { $in: saved.map((r) => r.recipientId) },
      $or: [{ addedBy: userIdOf(req) }, { addedBy: null, acknowledgementId: { $in: earlierAcks } }],
      type: 'public', status: 'sent' }).lean() : [],
  ]);
  const userMap = new Map(users.map((u) => [u._id.toString(), u]));
  const contactMap = new Map(contacts.map((c) => [c._id.toString(), c]));
  const resolved = [];
  for (const r of items) {
    if (r.type === 'internal') {
      const user = userMap.get(r.userId.toString());
      if (!user) return { error: 'Internal user is unavailable in your scope' };
      resolved.push({ ...r, name: user.name, designation: user.designation || '', email: user.email || '', mobile: user.phone || '' });
    } else if (r.type === 'public') {
      const contact = r.recipientId ? contactMap.get(r.recipientId.toString()) : r;
      if (!contact) return { error: 'Saved public recipient is unavailable' };
      const fields = publicRecipientFields(contact);
      if (!fields) return { error: 'Invalid public recipient details' };
      if (!r.recipientId && (!fields.name || !fields.designation || !fields.address)) {
        return { error: 'New public recipients require name, designation and address' };
      }
      resolved.push({ ...fields, type: 'public', dispatchMode: r.dispatchMode,
        deliveryModes: r.deliveryModes, dispatchNumber: r.dispatchNumber,
        emailSubject: r.emailSubject, emailMessage: r.emailMessage });
    } else resolved.push(r);
  }
  const keys = new Set();
  for (const r of resolved) {
    const key = r.type === 'internal' ? 'internal:' + r.userId :
      r.type === 'public' ? JSON.stringify(['public', r.name.toLowerCase(), r.address.toLowerCase(), r.email.toLowerCase()]) : null;
    if (key && keys.has(key)) return { error: 'Duplicate recipient' };
    if (key) keys.add(key);
  }
  return { items: resolved };
};

export const sendAcknowledgement = async (req, res, next) => {
  try {
    const ack = await loadAck(req, res);
    if (!ack) return;
    const resolved = await resolveRecipients(req, req.body?.recipients);
    if (resolved.error) return fail(res, 400, resolved.error);
    const items = resolved.items;
    const error = validateAcknowledgementRecipients(items);
    if (error) return fail(res, 400, error);
    if (!ack.signature?.filePath && !ack.attachment?.filePath) {
      return fail(res, 400, 'Upload an acknowledgement PDF before sending');
    }
    // External eOffice delivery needs a connected remote instance.
    if (items.some((r) => r.type === 'external')) return fail(res, 501, 'External eOffice dispatch is not configured');
    for (const r of items) {
      const modes = r.deliveryModes || [];
      if (modes.includes('sms')) return fail(res, 501, 'Automated SMS delivery is not configured');
      if (r.type === 'public') {
        if (modes.some((mode) => !['postal', 'email'].includes(mode))) return fail(res, 400, 'Invalid public delivery mode');
        if ((modes.includes('postal') || !modes.length) &&
          (typeof r.dispatchNumber !== 'string' || !r.dispatchNumber.trim())) {
          return fail(res, 400, 'Manual public dispatch requires a dispatchNumber');
        }
      }
      if (r.type === 'internal' && modes.some((mode) => !['eoffice', 'email'].includes(mode))) {
        return fail(res, 400, 'Internal recipients support eoffice and email delivery');
      }
    }
    const locked = await Ack.findOneAndUpdate(
      { _id: ack._id, status: { $in: ['created', 'signed'] } },
      { $set: { status: 'dispatching' } }, { new: true }
    );
    if (!locked) return fail(res, 409, 'Acknowledgement has already been sent or is dispatching');
    const recipients = await Recipient.insertMany(items.map((r) => ({
      ...publicRecipientFields(r), addedBy: userIdOf(req),
      acknowledgementId: ack._id, type: r.type, userId: r.type === 'internal' ? r.userId : null,
      name: r.name, email: r.email || '', mobile: r.mobile || '', dispatchMode: r.dispatchMode,
      deliveryModes: r.deliveryModes || [], dispatchNumber: r.dispatchNumber || '',
      emailSubject: r.emailSubject || '', emailMessage: r.emailMessage || '',
    })));
    for (const r of recipients) {
      try {
        if (r.type === 'internal') {
          await Notification.create({
            title: 'Receipt Acknowledgement', message: ack.subject + '\n' + ack.content + '\n' + fileUrl(ack._id),
            classification: 'Workflow Directive', broadcast: 'specific_user',
            createdBy: userIdOf(req), targetUser: r.userId,
          });
        }
        if (r.deliveryModes?.includes('email')) {
          await sendMail({
            to: r.email, subject: r.emailSubject || ack.subject, text: r.emailMessage || ack.content,
            attachments: [{ filename: 'receipt-acknowledgement.pdf', path: ack.signature?.filePath || ack.attachment.filePath }],
          });
        }
        r.status = 'sent';
        r.dispatchedAt = new Date();
      } catch (_error) {
        r.status = 'failed';
        r.error = 'Dispatch failed';
      }
      await r.save();
    }
    const failed = recipients.filter((r) => r.status === 'failed').length;
    // Preserve dispatching state on partial failure for operator reconciliation.
    if (!failed) await Ack.updateOne({ _id: ack._id }, { $set: { status: 'sent' } });
    return res.status(failed ? 207 : 200).json({
      success: !failed, message: failed ? 'Some recipients failed; reconciliation required' : 'Acknowledgement sent',
      data: { acknowledgementId: ack._id, recipients },
    });
  } catch (error) { next(error); }
};

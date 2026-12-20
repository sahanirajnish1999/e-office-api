import { Document } from '../../models/documents/document.model.js';
import { DocumentVolumeCounter } from '../../models/documents/document.volume.counter.model.js';
import { DocumentPermission } from '../../models/documents/document.permission.model.js';
import { DocumentForward } from '../../models/documents/document.forward.model.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { generateNextCompNo } from '../../utils/documents/document.util.js';
import { buildVolumeMetadata, volumeFileNumber, volumeSourceError } from '../../utils/documents/document.volume.util.js';

export const createVolume = async (req, res, next) => {
  try {
    const fail = (status, message) => res.status(status).json({ success: false, message });
    // Section membership is represented by an explicit permission until the
    // project has a dedicated dealing-section membership model.
    if (!req.user.permissions?.canCreateVolume) return fail(403, 'Dealing Section volume permission required.');
    const parent = await Document.findById(req.params.id);
    if (!parent) return fail(404, 'Document not found');
    const sourceError = volumeSourceError(parent);
    if (sourceError) return fail(409, sourceError);
    const creator = req.user.id || req.user._id;
    if (String(parent.currentHolderId || '') !== String(creator))
      return fail(409, 'Physical file must be received and held by the current user.');
    // A newly created physical file is already in its creator's custody.
    // For forwarded files require confirmation of physical receipt.
    const latestForward = await DocumentForward.findOne({ documentId: parent._id, status: { $in: ['sent', 'resend', 'receive'] } })
      .sort({ sentAt: -1, createdAt: -1 }).lean();
    if (latestForward
      ? (latestForward.status !== 'receive' ||
         String(latestForward.receivedBy || latestForward.targetUserId) !== String(creator) ||
         !latestForward.isPhysicalFileReceived)
      : String(parent.createdBy) !== String(creator))
      return fail(409, 'Physical file receipt must be confirmed before creating a volume.');
    const body = req.body || {};
    if ((Object.hasOwn(body, 'description') && (typeof body.description !== 'string' || !body.description.trim())) ||
        (Object.hasOwn(body, 'remarks') && typeof body.remarks !== 'string'))
      return fail(400, 'Description must be non-empty text and remarks must be text.');
    const metadata = buildVolumeMetadata(parent, body);
    let volume;
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const counter = await DocumentVolumeCounter.findOneAndUpdate(
          { _id: parent._id }, { $inc: { sequence: 1 } },
          { upsert: true, new: true, setDefaultsOnInsert: false }
        );
        const compNo = await generateNextCompNo(Document);
        volume = await Document.create({
          ...metadata, fileNumber: volumeFileNumber(parent.fileNumber, counter.sequence),
          compNo, documentKind: 'volume', parentDocumentId: parent._id, volumeNumber: counter.sequence,
          departmentId: parent.departmentId, createdBy: creator, currentHolderId: creator,
          registrationDate: new Date(), status: 'active',
        });
        break;
      } catch (error) {
        if (error.code !== 11000) throw error;
      }
    }
    if (!volume) return fail(409, 'Unable to allocate a volume number. Retry creation.');
    await DocumentPermission.create({
      documentId: volume._id, userId: creator, departmentId: parent.departmentId, grantedBy: creator,
      permissions: { canAddOfficialNoting: true, canApproveNoting: true, canWithdrawFile: true, canDeletePartial: true },
    });
    for (const [fileId, fileNumber, action, details] of [
      [parent._id, parent.fileNumber, 'VOLUME_CREATED', `Created ${volume.fileNumber}`],
      [volume._id, volume.fileNumber, 'FILE_CREATED', `Volume created from ${parent.fileNumber}`],
    ]) await recordDocumentLog({ fileId, fileNumber, user: req.user, action, details, req });
    return res.status(201).json({ success: true, data: volume });
  } catch (error) {
    next(error);
  }
};

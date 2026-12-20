import { Document } from '../../models/documents/document.model.js';
import { DocumentPartCounter } from '../../models/documents/document.part.counter.model.js';
import { DocumentPermission } from '../../models/documents/document.permission.model.js';
import { recordDocumentLog } from '../../utils/documents/document.logger.js';
import { generateNextCompNo } from '../../utils/documents/document.util.js';
import { buildPartMetadata, isClosedPartSource, partFileNumber } from '../../utils/documents/document.part.util.js';
import { checkDocumentAccess } from '../../middlewares/documents/document.access.middleware.js';

export const createPart = async (req, res, next) => {
  try {
    const parent = await Document.findById(req.params.id);
    if (!parent) return res.status(404).json({ success: false, message: 'Document not found' });
    if (parent.documentKind === 'part' || parent.parentDocumentId) {
      return res.status(400).json({ success: false, message: 'Only main files can have parts' });
    }
    if (isClosedPartSource(parent.status)) {
      return res.status(409).json({
        success: false,
        message: 'Cannot create a part because the main file is closed or archived.',
      });
    }
    if ((Object.hasOwn(req.body || {}, 'description') &&
      (typeof req.body.description !== 'string' || !req.body.description.trim())) ||
      (Object.hasOwn(req.body || {}, 'remarks') && typeof req.body.remarks !== 'string')) {
      return res.status(400).json({ success: false, message: 'Description must be non-empty text and remarks must be text' });
    }
    const creator = req.user.id || req.user._id;
    const metadata = buildPartMetadata(parent, req.body || {});
    let part;
    for (let attempt = 0; attempt < 20; attempt++) {
      let counter;
      try {
        counter = await DocumentPartCounter.findOneAndUpdate(
          { _id: parent._id }, { $inc: { sequence: 1 } },
          { upsert: true, new: true, setDefaultsOnInsert: false }
        );
      } catch (error) {
        if (error.code === 11000) continue;
        throw error;
      }
      const compNo = await generateNextCompNo(Document);
      try {
        part = await Document.create({
          ...metadata, fileNumber: partFileNumber(parent.fileNumber, counter.sequence),
          compNo, documentKind: 'part', parentDocumentId: parent._id, partNumber: counter.sequence,
          departmentId: parent.departmentId, createdBy: creator, currentHolderId: creator,
          registrationDate: new Date(), status: 'active',
        });
        break;
      } catch (error) {
        if (error.code !== 11000) throw error;
        // Existing file numbers and concurrent component allocations can collide.
      }
    }
    if (!part) return res.status(409).json({ success: false, message: 'Unable to allocate a part number. Retry creation.' });

    await DocumentPermission.create({
      documentId: part._id, userId: creator, departmentId: parent.departmentId, grantedBy: creator,
      permissions: { canAddOfficialNoting: true, canApproveNoting: true, canWithdrawFile: true, canDeletePartial: true },
    });
    for (const [fileId, fileNumber, action, details] of [
      [parent._id, parent.fileNumber, 'PART_CREATED', `Created ${part.fileNumber}`],
      [part._id, part.fileNumber, 'FILE_CREATED', `Part created from ${parent.fileNumber}`],
    ]) await recordDocumentLog({ fileId, fileNumber, user: req.user, action, details, req });

    return res.status(201).json({ success: true, data: part });
  } catch (error) {
    next(error);
  }
};

// Reuse the normal file access rules for each linked part.
export function canViewPart(req, id) {
  return new Promise((resolve, reject) => {
    const scoped = { ...req, params: { ...req.params, id: String(id) } };
    const response = { status() { return this; }, json() { resolve(false); } };
    checkDocumentAccess('canView')(scoped, response, (error) => error ? reject(error) : resolve(true));
  });
}


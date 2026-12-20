import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { KmsDocument } from '../../models/kms/kms.document.model.js';
import { KmsDocumentContent } from '../../models/kms/kms.document.content.model.js';
import { KmsAttachment } from '../../models/kms/kms.attachment.model.js';
import { KmsFolder } from '../../models/kms/kms.folder.model.js';
import { KmsShare } from '../../models/kms/kms.share.model.js';
import { KmsWorkflowLog } from '../../models/kms/kms.workflow.log.model.js';
import { KmsComment } from '../../models/kms/kms.comment.model.js';
import {
  getKmsPagination,
  sendKmsSuccess,
  sendKmsPaginated,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import {
  normalizeStringList,
  normalizeObjectIdList,
  isValidHttpUrl,
  sanitizeOnlineHtml,
  derivePreviewMeta,
  moveKmsFileToDocFolder,
  removeKmsDocFolder,
} from '../../utils/kms/kms.document.util.js';
import {
  getRequestUserId,
  toObjectId,
  parseObjectId,
  buildTextSearchOrClause,
  combineMatchClauses,
  buildKmsSortStage,
  buildSingleLookupStage,
  buildFacetPaginationStage,
  extractPaginatedFacetResult,
} from '../../utils/kms/kms.query.util.js';
import {
  isKmsAdmin,
  canCreateInRepository,
  ensurePersonalRootFolder,
  evaluateFolderAccess,
  evaluateDocumentAccess,
  getUserGroupIds,
  resolveUserShareTargets,
} from '../../services/kms/kms.acl.service.js';

const resolveSharedDocumentIds = async (userObjectId) => {
  const groupIds = await getUserGroupIds(userObjectId);
  const principalOr = [{ principalType: 'User', principalId: userObjectId }];
  if (groupIds.length > 0) {
    principalOr.push({ principalType: 'Group', principalId: { $in: groupIds } });
  }
  const shares = await KmsShare.find({
    targetType: 'Document',
    $or: principalOr,
  })
    .select('targetId')
    .lean();
  return shares.map((s) => s.targetId);
};
import { recordKmsAudit } from '../../services/kms/kms.audit.service.js';
import { computeFileSha256 } from '../../middlewares/kms/kms.upload.middleware.js';

const getUserId = getRequestUserId;

const collectUploadedFiles = (req) => {
  const list = [];
  if (req.file) list.push(req.file);
  if (Array.isArray(req.files)) {
    list.push(...req.files);
  } else if (req.files && typeof req.files === 'object') {
    for (const key of Object.keys(req.files)) {
      if (Array.isArray(req.files[key])) {
        list.push(...req.files[key]);
      }
    }
  }
  return list;
};

const cleanupTempFiles = (files = []) => {
  for (const file of files) {
    if (file?.path && fs.existsSync(file.path)) {
      try {
        fs.unlinkSync(file.path);
      } catch (error) {
        console.warn(`KMS temporary file cleanup failed: ${file.path}`, error.message);
      }
    }
  }
};

const newDocumentUpload = (documentId) => ({
  documentId,
  movedPaths: [],
  attachmentsAttempted: false,
  contentAttempted: false,
  stage: 'files',
});

const isUncertainMongoWrite = (error) =>
  error instanceof mongoose.mongo.MongoError &&
  (![11000, 121].includes(error.code) ||
    error instanceof mongoose.mongo.MongoWriteConcernError ||
    Boolean(error.writeConcernError || error.result?.getWriteConcernError?.()));

const removeUploadedPath = async (filePath) => {
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn(`KMS permanent file cleanup failed: ${filePath}`, error.message);
    }
  }
};

// Save the dependent records first. A new document becomes visible only after
// its files, attachment records and optional content have been written.
const persistNewDocument = async (upload, document, attachments, content, singleAttachment = false) => {
  if (attachments.length > 0) {
    upload.attachmentsAttempted = true;
    upload.stage = 'attachments';
    if (singleAttachment) await KmsAttachment.create(attachments[0]);
    else await KmsAttachment.insertMany(attachments);
  }

  let contentDoc = null;
  if (content) {
    upload.contentAttempted = true;
    upload.stage = 'content';
    contentDoc = await KmsDocumentContent.create(content);
  }

  upload.stage = 'document';
  const createdDoc = await KmsDocument.create(document);
  upload.stage = 'committed';
  return { document: createdDoc, content: contentDoc };
};

const cleanupFailedNewDocument = async (upload, error) => {
  if (!upload || upload.stage === 'committed') return;

  const { documentId, movedPaths, stage } = upload;
  const uncertainWrite = isUncertainMongoWrite(error);

  // A document insert may have succeeded despite the client receiving an error.
  // Keep its dependencies if it exists or its outcome cannot be established.
  if (stage === 'document') {
    if (uncertainWrite) {
      console.warn(`KMS new document ${documentId}: retained upload after uncertain document write`);
      return;
    }
    try {
      const existing = await KmsDocument.findById(documentId).select('_id').read('primary').lean();
      if (existing) {
        console.warn(`KMS new document ${documentId}: retained upload because document exists`);
        return;
      }
    } catch (checkError) {
      console.warn(`KMS new document ${documentId}: unable to verify document write`, checkError.message);
      return;
    }
  }

  if (upload.contentAttempted && !(stage === 'content' && uncertainWrite)) {
    try {
      const result = await KmsDocumentContent.deleteOne({ documentId }, { writeConcern: { w: 'majority' } });
      if (!result.acknowledged) throw new Error('Content deletion was not acknowledged');
    } catch (cleanupError) {
      console.warn(`KMS new document ${documentId}: content cleanup failed`, cleanupError.message);
    }
  } else if (upload.contentAttempted) {
    console.warn(`KMS new document ${documentId}: retained content after uncertain write`);
  }

  // Confirm deletion of staged attachment records before removing their files.
  // On an uncertain insert, a delayed commit could still reference the files.
  if (upload.attachmentsAttempted) {
    if (stage === 'attachments' && uncertainWrite) {
      console.warn(`KMS new document ${documentId}: retained files after uncertain attachment write`);
      return;
    }
    try {
      const result = await KmsAttachment.deleteMany({ documentId }, { writeConcern: { w: 'majority' } });
      if (!result.acknowledged) throw new Error('Attachment deletion was not acknowledged');
    } catch (cleanupError) {
      console.warn(`KMS new document ${documentId}: attachment cleanup failed; retained files`, cleanupError.message);
      return;
    }
  }

  for (const filePath of movedPaths) {
    await removeUploadedPath(filePath);
  }
  for (const directory of new Set(movedPaths.map((filePath) => path.dirname(filePath)))) {
    try {
      await fs.promises.rmdir(directory);
    } catch (cleanupError) {
      if (!['ENOENT', 'ENOTEMPTY'].includes(cleanupError.code)) {
        console.warn(`KMS new document ${documentId}: directory cleanup failed`, cleanupError.message);
      }
    }
  }
};

const cleanupFailedUpdateFiles = async (movedFiles, error) => {
  for (const file of movedFiles) {
    if (file.committed) {
      console.warn(`KMS attachment ${file.path}: retained committed attachment after update failure`);
      continue;
    }

    if (file.writeAttempted) {
      if (isUncertainMongoWrite(error)) {
        console.warn(`KMS attachment ${file.path}: retained file after uncertain write`);
        continue;
      }
      try {
        const existing = await KmsAttachment.findOne({ documentId: file.documentId, storagePath: file.path })
          .select('_id')
          .read('primary')
          .lean();
        if (existing) {
          console.warn(`KMS attachment ${file.path}: retained file because attachment exists`);
          continue;
        }
      } catch (checkError) {
        console.warn(`KMS attachment ${file.path}: unable to verify write; retained file`, checkError.message);
        continue;
      }
    }

    await removeUploadedPath(file.path);
  }
};

const isPdfFile = (file) =>
  path.extname(file.originalname || '').toLowerCase() === '.pdf' &&
  String(file.mimetype || '').toLowerCase() === 'application/pdf';

const resolveTargetCollection = async (user, collectionId, repositoryTypeHint) => {
  if (collectionId) {
    if (!mongoose.Types.ObjectId.isValid(collectionId)) {
      return { error: { statusCode: 400, code: 'INVALID_COLLECTION_ID', message: 'Invalid collectionId' } };
    }
    const folder = await KmsFolder.findOne({ _id: collectionId, isDeleted: false }).lean();
    if (!folder) {
      return { error: { statusCode: 404, code: 'FOLDER_NOT_FOUND', message: 'Target folder not found' } };
    }
    const folderAccess = await evaluateFolderAccess(folder, user);
    const allowed =
      canCreateInRepository(user, folder.repositoryType) &&
      (folderAccess.edit || folderAccess.knowledgeManager);
    if (!allowed) {
      return {
        error: {
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'You do not have permission to create documents in this folder',
        },
      };
    }
    return { folder };
  }

  const repoType = repositoryTypeHint === 'central' ? 'central' : 'personal';
  if (repoType === 'central') {
    return {
      error: {
        statusCode: 400,
        code: 'COLLECTION_REQUIRED',
        message: 'collectionId is required when creating a document in Central Repository',
      },
    };
  }

  if (!canCreateInRepository(user, 'personal')) {
    return {
      error: { statusCode: 403, code: 'FORBIDDEN', message: 'You do not have permission to create documents in this folder' },
    };
  }
  const personalRoot = await ensurePersonalRootFolder(user);
  if (!personalRoot) {
    return { error: { statusCode: 400, code: 'FOLDER_ERROR', message: 'Unable to resolve personal root folder' } };
  }
  const folderAccess = await evaluateFolderAccess(personalRoot, user);
  if (!folderAccess.edit && !folderAccess.knowledgeManager) {
    return {
      error: { statusCode: 403, code: 'FORBIDDEN', message: 'You do not have permission to create documents in this folder' },
    };
  }
  return { folder: personalRoot };
};

const performCopyDocument = async (req, res, sourceDocId) => {
  if (!mongoose.Types.ObjectId.isValid(sourceDocId)) {
    return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Source document not found' });
  }

  const sourceDoc = await KmsDocument.findOne({ _id: sourceDocId, isDeleted: false }).lean();
  if (!sourceDoc) {
    return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Source document not found' });
  }

  const access = await evaluateDocumentAccess(sourceDoc, req.user);
  if (!access.view) {
    return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Source document not found' });
  }

  const destCollectionId = req.body.targetCollectionId || req.body.collectionId || sourceDoc.collectionId;
  const { folder: targetFolder, error: folderError } = await resolveTargetCollection(req.user, destCollectionId);
  if (folderError) {
    return sendKmsError(res, folderError);
  }

  const newDocId = new mongoose.Types.ObjectId();
  const upload = newDocumentUpload(newDocId);
  try {
    const newTitle = req.body.title && String(req.body.title).trim()
      ? String(req.body.title).trim()
      : `${sourceDoc.title} (Copy)`;
    const userId = getUserId(req.user);

    const [sourceContent, sourceAttachments] = await Promise.all([
      KmsDocumentContent.findOne({ documentId: sourceDoc._id }).lean(),
      KmsAttachment.find({ documentId: sourceDoc._id, isDeleted: false }).lean(),
    ]);

    const clonedAttachments = [];
    for (const att of sourceAttachments) {
      let newStoragePath = att.storagePath;
      if (att.storagePath && fs.existsSync(att.storagePath)) {
        const destDir = path.join(path.dirname(path.dirname(att.storagePath)), newDocId.toString());
        fs.mkdirSync(destDir, { recursive: true });
        newStoragePath = path.join(destDir, path.basename(att.storagePath));
        fs.copyFileSync(att.storagePath, newStoragePath);
        upload.movedPaths.push(newStoragePath);
      }
      clonedAttachments.push({
        documentId: newDocId,
        fileName: att.fileName,
        originalName: att.originalName,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        storageProvider: att.storageProvider || 'local',
        storagePath: newStoragePath,
        checksum: att.checksum || '',
        uploadedBy: userId,
      });
    }

    const newPreview = derivePreviewMeta({
      docId: newDocId,
      type: sourceDoc.type,
      externalUrl: sourceDoc.externalUrl,
      attachment: clonedAttachments[0] || null,
    });

    const documentPayload = {
      _id: newDocId,
      title: newTitle,
      normalizedTitle: newTitle.toLowerCase(),
      description: sourceDoc.description,
      organisation: sourceDoc.organisation,
      type: sourceDoc.type,
      audience: sourceDoc.audience,
      language: sourceDoc.language,
      keywords: sourceDoc.keywords,
      author: sourceDoc.author,
      referenceNo: sourceDoc.referenceNo,
      externalUrl: sourceDoc.externalUrl,
      preview: newPreview,
      collectionId: targetFolder._id,
      repositoryType: targetFolder.repositoryType,
      departmentId: targetFolder.departmentId || sourceDoc.departmentId || null,
      createdBy: userId,
      status: 'Private',
      securityClassification: sourceDoc.securityClassification,
      inheritFolderPermissions: sourceDoc.inheritFolderPermissions,
    };
    const contentPayload = sourceContent
      ? {
          documentId: newDocId,
          onlineContent: sourceContent.onlineContent || '',
          relevantDocuments: sourceContent.relevantDocuments || [],
        }
      : null;
    const { document: copiedDoc } = await persistNewDocument(upload, documentPayload, clonedAttachments, contentPayload);

    await recordKmsAudit({
      actorId: userId,
      action: 'DOCUMENT_COPY',
      targetType: 'Document',
      targetId: copiedDoc._id,
      metadata: { sourceDocumentId: sourceDoc._id, targetCollectionId: targetFolder._id },
      req,
    });

    return sendKmsSuccess(res, { statusCode: 201, data: { document: copiedDoc } });
  } catch (error) {
    await cleanupFailedNewDocument(upload, error);
    throw error;
  }
};

const performBatchCreateDocuments = async (req, res, uploadedFiles) => {
  const userId = getUserId(req.user);
  if (uploadedFiles.length === 0) {
    return sendKmsError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'At least one file is required for batch upload',
    });
  }

  const {
    collectionId,
    repositoryType,
    description = 'Batch uploaded document',
    organisation = '',
    type = 'Document',
    audience,
    language = 'English',
    keywords,
    author = '',
    titles,
    securityClassification = 'Internal',
  } = req.body;

  const { folder, error: folderError } = await resolveTargetCollection(req.user, collectionId, repositoryType);
  if (folderError) {
    cleanupTempFiles(uploadedFiles);
    return sendKmsError(res, folderError);
  }

  const parsedTitles = normalizeStringList(titles);
  const created = [];
  const failed = [];

  for (let i = 0; i < uploadedFiles.length; i += 1) {
    const file = uploadedFiles[i];
    const baseName = path.basename(file.originalname, path.extname(file.originalname));
    const docTitle = parsedTitles[i] || baseName || `Document ${i + 1}`;
    const docId = new mongoose.Types.ObjectId();
    const upload = newDocumentUpload(docId);

    try {
      const moved = moveKmsFileToDocFolder(file.path, docId);
      if (moved) upload.movedPaths.push(moved.destPath);
      const checksum = file.sha256 || (moved ? await computeFileSha256(moved.destPath) : '');
      const attachmentPayload = moved
        ? {
            documentId: docId,
            fileName: moved.fileName,
            originalName: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            storageProvider: 'local',
            storagePath: moved.destPath,
            checksum,
            uploadedBy: userId,
          }
        : null;

      const preview = derivePreviewMeta({
        docId,
        type: String(type || 'Document').trim(),
        attachment: attachmentPayload,
      });

      const documentPayload = {
        _id: docId,
        title: docTitle,
        normalizedTitle: docTitle.toLowerCase(),
        description: String(description || docTitle).trim(),
        organisation: String(organisation || '').trim(),
        type: String(type || 'Document').trim(),
        audience: normalizeStringList(audience),
        language: String(language || 'English').trim(),
        keywords: normalizeStringList(keywords).map((k) => k.toLowerCase()),
        author: String(author || '').trim(),
        preview,
        collectionId: folder._id,
        repositoryType: folder.repositoryType,
        departmentId: folder.departmentId || req.user.departmentId || null,
        createdBy: userId,
        status: 'Private',
        securityClassification,
      };
      const { document: doc } = await persistNewDocument(
        upload, documentPayload, attachmentPayload ? [attachmentPayload] : [], null, true
      );
      created.push(doc);
    } catch (itemErr) {
      cleanupTempFiles([file]);
      await cleanupFailedNewDocument(upload, itemErr);
      failed.push({
        fileName: file.originalname,
        title: docTitle,
        reason: itemErr?.code === 11000 ? 'Duplicate title in folder' : itemErr.message,
      });
    }
  }

  await recordKmsAudit({
    actorId: userId,
    action: 'DOCUMENT_BATCH_CREATE',
    targetType: 'Folder',
    targetId: folder._id,
    metadata: { createdCount: created.length, failedCount: failed.length },
    req,
  });

  const statusCode = created.length > 0 ? 201 : 400;
  return sendKmsSuccess(res, { statusCode, data: { created, failed } });
};

/**
 * POST /api/kms/documents
 * Unified creation endpoint: Single Upload / OnlineDocument / Link / Batch (?mode=batch or multi-files) / Copy (copyFromDocumentId).
 */
export const createKmsDocument = async (req, res, next) => {
  const uploadedFiles = collectUploadedFiles(req);
  let upload = null;
  try {
    if (req.body?.copyFromDocumentId) {
      cleanupTempFiles(uploadedFiles);
      return await performCopyDocument(req, res, req.body.copyFromDocumentId);
    }

    const isBatch =
      req.body?.mode === 'batch' ||
      req.query?.mode === 'batch' ||
      (Array.isArray(req.files?.files) && req.files.files.length > 1 && !req.body?.title);

    if (isBatch) {
      return await performBatchCreateDocuments(req, res, uploadedFiles);
    }

    const userId = getUserId(req.user);
    const {
      title,
      description,
      organisation = '',
      type = 'Document',
      audience,
      language = 'English',
      keywords,
      author = '',
      referenceNo = '',
      relevantDocuments,
      onlineContent = '',
      externalUrl = '',
      collectionId,
      repositoryType,
      departmentId,
      securityClassification = 'Internal',
      inheritFolderPermissions = true,
      isVisibleInNoticeBoard = false,
      status,
    } = req.body;

    if (!title || !String(title).trim() || !description || !String(description).trim()) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'title and description are required',
      });
    }

    const docType = String(type || 'Document').trim();

    if (docType === 'Link' && !isValidHttpUrl(externalUrl)) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'A valid http/https externalUrl is required for Link documents',
      });
    }

    if (docType === 'OnlineDocument') {
      const sanitizedHtml = sanitizeOnlineHtml(onlineContent);
      if (!sanitizedHtml && uploadedFiles.length === 0) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'onlineContent or a PDF referenceDocument is required for OnlineDocument',
        });
      }
      const nonPdf = uploadedFiles.find((f) => !isPdfFile(f));
      if (nonPdf) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, {
          statusCode: 400,
          code: 'INVALID_FILE_TYPE',
          message: 'OnlineDocument referenceDocument only allows .pdf files',
        });
      }
    }

    const { folder, error: folderError } = await resolveTargetCollection(req.user, collectionId, repositoryType);
    if (folderError) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, folderError);
    }

    const docId = new mongoose.Types.ObjectId();
    upload = newDocumentUpload(docId);
    const trimmedTitle = String(title).trim();
    const resolvedRepo = folder.repositoryType;
    const resolvedStatus =
      status && isKmsAdmin(req.user) && resolvedRepo === 'central' ? status : 'Private';

    const attachmentDocs = [];
    for (const file of uploadedFiles) {
      const moved = moveKmsFileToDocFolder(file.path, docId);
      if (moved) {
        upload.movedPaths.push(moved.destPath);
        const checksum = file.sha256 || (await computeFileSha256(moved.destPath));
        attachmentDocs.push({
          documentId: docId,
          fileName: moved.fileName,
          originalName: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          storageProvider: 'local',
          storagePath: moved.destPath,
          checksum,
          uploadedBy: userId,
        });
      }
    }

    const primaryAttachment = attachmentDocs[0] || null;
    const preview = derivePreviewMeta({
      docId,
      type: docType,
      externalUrl: docType === 'Link' ? String(externalUrl).trim() : '',
      attachment: primaryAttachment,
    });

    const documentPayload = {
      _id: docId,
      title: trimmedTitle,
      normalizedTitle: trimmedTitle.toLowerCase(),
      description: String(description).trim(),
      organisation: String(organisation || '').trim(),
      type: docType,
      audience: normalizeStringList(audience),
      language: String(language || 'English').trim(),
      keywords: normalizeStringList(keywords).map((k) => k.toLowerCase()),
      author: String(author || '').trim(),
      referenceNo: String(referenceNo || '').trim(),
      externalUrl: docType === 'Link' ? String(externalUrl).trim() : '',
      preview,
      collectionId: folder._id,
      repositoryType: resolvedRepo,
      departmentId:
        resolvedRepo !== 'central' && departmentId && mongoose.Types.ObjectId.isValid(departmentId)
          ? departmentId
          : folder.departmentId || req.user.departmentId || null,
      createdBy: userId,
      status: resolvedStatus,
      isVisibleInNoticeBoard: Boolean(isVisibleInNoticeBoard === true || isVisibleInNoticeBoard === 'true'),
      securityClassification,
      inheritFolderPermissions: inheritFolderPermissions !== false && inheritFolderPermissions !== 'false',
    };

    const sanitizedHtml = docType === 'OnlineDocument' ? sanitizeOnlineHtml(onlineContent) : '';
    const relDocIds = normalizeObjectIdList(relevantDocuments, docId);
    const contentPayload = sanitizedHtml || relDocIds.length > 0
      ? { documentId: docId, onlineContent: sanitizedHtml, relevantDocuments: relDocIds }
      : null;
    const { document: createdDoc, content: contentDoc } = await persistNewDocument(
      upload, documentPayload, attachmentDocs, contentPayload
    );

    await recordKmsAudit({
      actorId: userId,
      action: 'DOCUMENT_CREATE',
      targetType: 'Document',
      targetId: createdDoc._id,
      metadata: {
        title: createdDoc.title,
        type: createdDoc.type,
        repositoryType: createdDoc.repositoryType,
        attachmentCount: attachmentDocs.length,
      },
      req,
    });

    return sendKmsSuccess(res, {
      statusCode: 201,
      data: {
        document: createdDoc,
        content: contentDoc,
        attachments: attachmentDocs,
      },
    });
  } catch (err) {
    cleanupTempFiles(uploadedFiles);
    await cleanupFailedNewDocument(upload, err);
    if (err?.code === 11000) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'DUPLICATE_TITLE',
        message: 'A document with this title already exists in the selected folder',
      });
    }
    return next(err);
  }
};

/**
 * GET /api/kms/documents
 * Lists Central / My Docs / Notice Board / Pending Review documents OR ?mode=relevant autocomplete (min 3 chars).
 */
export const listKmsDocuments = async (req, res, next) => {
  try {
    const userId = getUserId(req.user);
    const userObjectId = toObjectId(userId);
    const admin = isKmsAdmin(req.user);

    // Compact Relevant Documents autocomplete mode (?mode=relevant&q=...)
    if (req.query.mode === 'relevant') {
      const rawQ = String(req.query.q || '').trim();
      if (rawQ.length < 3) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Minimum three characters are required for relevant document search',
        });
      }

      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 15, 1), 30);
      const textSearchOr = buildTextSearchOrClause(rawQ, ['title', 'referenceNo', 'keywords', 'author']);
      let aclClause = null;
      if (!admin) {
        const sharedIds = await resolveSharedDocumentIds(userObjectId);
        aclClause = {
          $or: [
            { createdBy: userObjectId },
            { _id: { $in: sharedIds } },
            {
              repositoryType: 'central',
              status: { $in: ['Visible', 'Published'] },
              securityClassification: { $nin: ['Restricted', 'Confidential'] },
            },
          ],
        };
      }

      const items = await KmsDocument.find(combineMatchClauses({ isDeleted: false }, textSearchOr, aclClause))
        .select('_id title type referenceNo status collectionId preview.previewType')
        .sort({ updatedAt: -1 })
        .limit(limit)
        .lean();

      return sendKmsSuccess(res, { data: { items } });
    }

    const { page, limit, skip } = getKmsPagination(req.query);
    const {
      tab = 'central',
      collectionId,
      type,
      status,
      language,
      q,
      sortBy = 'updatedAt',
      sortOrder = 'desc',
    } = req.query;

    const match = { isDeleted: false };
    let tabOrClause = null;
    let skipAclForTab = false;

    if (tab === 'my') {
      match.repositoryType = 'personal';
      match.createdBy = userObjectId;
      skipAclForTab = true;
    } else if (tab === 'notice-board') {
      match.repositoryType = 'central';
      match.status = 'Published';
      match.isVisibleInNoticeBoard = true;
    } else if (tab === 'pending') {
      match.repositoryType = 'central';
      match.status = 'Pending';
      if (!admin && !req.user?.permissions?.canReviewKms) {
        match.currentReviewerId = userObjectId;
      }
      skipAclForTab = true;
    } else if (tab === 'all_recent') {
      match.createdAt = { $gte: new Date(Date.now() - 30 * 86400000) };
    } else if (tab === 'shared') {
      const shareTargets = await resolveUserShareTargets(userId);
      const sharedClauses = [];
      if (shareTargets.sharedDocIds.length > 0) {
        sharedClauses.push({ _id: { $in: shareTargets.sharedDocIds } });
      }
      if (shareTargets.sharedFolderIds.length > 0) {
        sharedClauses.push({ collectionId: { $in: shareTargets.sharedFolderIds } });
      }
      if (sharedClauses.length === 0) {
        return sendKmsPaginated(res, { page, limit });
      }
      tabOrClause = { $or: sharedClauses };
    } else if (tab === 'subscribed') {
      const KmsSubscriptionModel = mongoose.models.KmsSubscription;
      if (!KmsSubscriptionModel) {
        return sendKmsPaginated(res, { page, limit });
      }
      const subs = await KmsSubscriptionModel.find({ userId: userObjectId, isActive: { $ne: false } })
        .select('targetType targetId')
        .lean();
      const subDocIds = subs.filter((s) => s.targetType === 'Document').map((s) => s.targetId);
      const subFolderIds = subs.filter((s) => s.targetType === 'Folder').map((s) => s.targetId);
      if (subDocIds.length === 0 && subFolderIds.length === 0) {
        return sendKmsPaginated(res, { page, limit });
      }
      tabOrClause = {
        $or: [
          ...(subDocIds.length > 0 ? [{ _id: { $in: subDocIds } }] : []),
          ...(subFolderIds.length > 0 ? [{ collectionId: { $in: subFolderIds } }] : []),
        ],
      };
    } else if (tab === 'published') {
      match.repositoryType = 'central';
      match.status = 'Published';
    } else if (tab === 'my_submissions') {
      match.repositoryType = 'central';
      match.createdBy = userObjectId;
      skipAclForTab = true;
    } else if (tab === 'whats_new') {
      const days = Math.min(Math.max(Number.parseInt(req.query.days, 10) || 30, 1), 90);
      const sinceDate = new Date(Date.now() - days * 86400000);
      match.repositoryType = 'central';
      match.status = 'Published';
      tabOrClause = { $or: [{ publishedAt: { $gte: sinceDate } }, { updatedAt: { $gte: sinceDate } }] };
      if (req.query.noticeBoardOnly === 'true') {
        match.isVisibleInNoticeBoard = true;
      }
    } else {
      match.repositoryType = 'central';
    }

    if (collectionId) {
      const collectionObjId = parseObjectId(collectionId);
      if (!collectionObjId) {
        return sendKmsError(res, { statusCode: 400, code: 'INVALID_COLLECTION_ID', message: 'Invalid collectionId' });
      }
      match.collectionId = collectionObjId;
    }

    if (type) match.type = String(type).trim();
    if (status && !['notice-board', 'pending', 'published', 'whats_new'].includes(tab)) {
      match.status = String(status).trim();
    }
    if (language) match.language = String(language).trim();

    const searchOrClause = buildTextSearchOrClause(q, ['title', 'description', 'referenceNo', 'keywords', 'author']);

    let aclClause = null;
    if (!admin && !skipAclForTab) {
      const sharedIds = await resolveSharedDocumentIds(userObjectId);
      aclClause = {
        $or: [
          { createdBy: userObjectId },
          { _id: { $in: sharedIds } },
          {
            status: { $in: ['Visible', 'Published'] },
            securityClassification: { $nin: ['Restricted', 'Confidential'] },
          },
        ],
      };
    }

    const finalMatch = combineMatchClauses(match, tabOrClause, searchOrClause, aclClause);
    const sortStage = buildKmsSortStage(
      { sortBy, sortOrder },
      { allowedFields: ['createdAt', 'updatedAt', 'title', 'viewCount', 'downloadCount'] }
    );

    const aggResult = await KmsDocument.aggregate([
      { $match: finalMatch },
      sortStage,
      buildFacetPaginationStage({
        skip,
        limit,
        itemStages: [
          buildSingleLookupStage({
            from: 'kmsfolders',
            localField: 'collectionId',
            as: 'collection',
            project: { _id: 1, name: 1, slug: 1, repositoryType: 1 },
          }),
          {
            $addFields: {
              collection: { $arrayElemAt: ['$collection', 0] },
            },
          },
          { $project: { normalizedTitle: 0, __v: 0 } },
        ],
      }),
    ]);

    const { items, total } = extractPaginatedFacetResult(aggResult);
    return sendKmsPaginated(res, { items, total, page, limit });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/kms/documents/:id
 * Returns lightweight KmsDocument hydrated with KmsDocumentContent + KmsAttachment + access.
 */
export const getKmsDocumentById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const doc = await KmsDocument.findOne({ _id: id, isDeleted: false }).lean();
    if (!doc) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const access = await evaluateDocumentAccess(doc, req.user);
    if (!access.view) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const includeSet = new Set(
      String(req.query.include || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    const includeAll = includeSet.has('all');
    const wantHistory = includeAll || includeSet.has('history');
    const wantComments = includeAll || includeSet.has('comments');

    const [content, attachments, , history, comments] = await Promise.all([
      KmsDocumentContent.findOne({ documentId: doc._id })
        .populate('relevantDocuments', '_id title type referenceNo status preview')
        .lean(),
      KmsAttachment.find({ documentId: doc._id, isDeleted: false })
        .select('-storagePath -__v')
        .sort({ createdAt: 1 })
        .lean(),
      KmsDocument.updateOne({ _id: doc._id }, { $inc: { viewCount: 1 } }),
      wantHistory
        ? KmsWorkflowLog.find({ documentId: doc._id })
            .populate('actorId', 'name email role')
            .populate('reviewerId', 'name email role')
            .sort({ createdAt: -1 })
            .lean()
        : Promise.resolve(null),
      wantComments
        ? KmsComment.find({ documentId: doc._id, isDeleted: false })
            .populate('authorId', 'name email role designation')
            .sort({ createdAt: 1 })
            .lean()
        : Promise.resolve(null),
    ]);

    return sendKmsSuccess(res, {
      data: {
        document: { ...doc, viewCount: (doc.viewCount || 0) + 1 },
        content: content || { onlineContent: '', relevantDocuments: [] },
        attachments,
        access,
        ...(wantHistory ? { history: history || [] } : {}),
        ...(wantComments ? { comments: comments || [] } : {}),
      },
    });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/kms/documents/:id/file
 * Unified binary stream endpoint: inline preview by default, or ?download=true (attachment + downloadCount++).
 */
export const serveKmsDocumentFile = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { attachmentId } = req.query;
    const isDownload = req.query.download === 'true';

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const doc = await KmsDocument.findOne({ _id: id, isDeleted: false }).lean();
    if (!doc) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const access = await evaluateDocumentAccess(doc, req.user);
    if (!access.view) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const attachmentFilter = { documentId: doc._id, isDeleted: false };
    if (attachmentId && mongoose.Types.ObjectId.isValid(attachmentId)) {
      attachmentFilter._id = attachmentId;
    }

    const attachment = await KmsAttachment.findOne(attachmentFilter).sort({ createdAt: 1 }).lean();

    if (!isDownload && !attachment && doc.type === 'Link') {
      return sendKmsSuccess(res, {
        data: { previewType: 'link', externalUrl: doc.externalUrl },
      });
    }

    if (!isDownload && !attachment && doc.type === 'OnlineDocument') {
      const content = await KmsDocumentContent.findOne({ documentId: doc._id }).lean();
      return sendKmsSuccess(res, {
        data: { previewType: 'html', onlineContent: content?.onlineContent || '' },
      });
    }

    if (!attachment || !attachment.storagePath || !fs.existsSync(attachment.storagePath)) {
      return sendKmsError(res, {
        statusCode: 404,
        code: 'FILE_NOT_FOUND',
        message: isDownload ? 'Downloadable file not found' : 'Preview file not found',
      });
    }

    if (isDownload) {
      await Promise.all([
        KmsDocument.updateOne({ _id: doc._id }, { $inc: { downloadCount: 1 } }),
        recordKmsAudit({
          actorId: getUserId(req.user),
          action: 'DOCUMENT_DOWNLOAD',
          targetType: 'Document',
          targetId: doc._id,
          metadata: { attachmentId: attachment._id, fileName: attachment.originalName },
          req,
        }),
      ]);
    }

    const safeName = encodeURIComponent(attachment.originalName || attachment.fileName);
    res.setHeader('Content-Type', attachment.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');

    return fs.createReadStream(attachment.storagePath).pipe(res);
  } catch (err) {
    return next(err);
  }
};

/**
 * PATCH /api/kms/documents/:id
 * Unified document update: metadata, rename (title), move (collectionId), restore (isDeleted: false),
 * Notice Board toggle (isVisibleInNoticeBoard), KmsDocumentContent split, and attachment add/remove.
 */
export const updateKmsDocument = async (req, res, next) => {
  const uploadedFiles = collectUploadedFiles(req);
  const movedFiles = [];
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const userId = getUserId(req.user);
    const {
      isDeleted,
      title,
      description,
      organisation,
      type,
      audience,
      language,
      keywords,
      author,
      referenceNo,
      externalUrl,
      securityClassification,
      inheritFolderPermissions,
      isVisibleInNoticeBoard,
      collectionId,
      targetCollectionId,
      onlineContent,
      relevantDocuments,
      removeAttachmentIds,
    } = req.body || {};

    // Restore flow when isDeleted === false on a soft-deleted document
    if (isDeleted === false || isDeleted === 'false') {
      const deletedDoc = await KmsDocument.findOne({ _id: id, isDeleted: true });
      if (deletedDoc) {
        cleanupTempFiles(uploadedFiles);
        const access = await evaluateDocumentAccess(deletedDoc, req.user);
        if (!access.edit && !access.knowledgeManager) {
          return sendKmsError(res, {
            statusCode: 403,
            code: 'FORBIDDEN',
            message: 'Insufficient permission to restore document',
          });
        }
        const parentFolder = await KmsFolder.findOne({ _id: deletedDoc.collectionId, isDeleted: false }).lean();
        if (!parentFolder) {
          return sendKmsError(res, {
            statusCode: 400,
            code: 'PARENT_FOLDER_DELETED',
            message: 'Restore the parent folder before restoring this document',
          });
        }
        const restored = await KmsDocument.findOneAndUpdate(
          { _id: deletedDoc._id, isDeleted: true },
          { $set: { isDeleted: false, deletedAt: null, deletedBy: null } },
          { new: true }
        );
        await recordKmsAudit({
          actorId: userId,
          action: 'DOCUMENT_RESTORE',
          targetType: 'Document',
          targetId: deletedDoc._id,
          metadata: { title: deletedDoc.title },
          req,
        });
        return sendKmsSuccess(res, { data: { document: restored } });
      }
    }

    const doc = await KmsDocument.findOne({ _id: id, isDeleted: false });
    if (!doc) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const access = await evaluateDocumentAccess(doc, req.user);
    if (!access.view) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const updates = {};

    // Notice Board toggle guard
    if (isVisibleInNoticeBoard !== undefined) {
      const canPublish =
        isKmsAdmin(req.user) || Boolean(req.user?.permissions?.canPublishKms) || Boolean(access.knowledgeManager);
      if (!canPublish) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, {
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'Insufficient permission to update Notice Board visibility',
        });
      }
      const nextBool = isVisibleInNoticeBoard === true || isVisibleInNoticeBoard === 'true';
      if (nextBool && (doc.repositoryType !== 'central' || doc.status !== 'Published')) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, {
          statusCode: 409,
          code: 'INVALID_WORKFLOW_STATE',
          message: 'Only Published central documents can be pinned to Notice Board',
        });
      }
      updates.isVisibleInNoticeBoard = nextBool;
    } else if (!access.edit && !access.knowledgeManager) {
      cleanupTempFiles(uploadedFiles);
      return sendKmsError(res, { statusCode: 403, code: 'FORBIDDEN', message: 'Insufficient permission to edit document' });
    }

    if (title !== undefined) {
      const trimmed = String(title).trim();
      if (!trimmed) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'title cannot be empty' });
      }
      updates.title = trimmed;
      updates.normalizedTitle = trimmed.toLowerCase();
    }
    if (description !== undefined) updates.description = String(description).trim();
    if (organisation !== undefined) updates.organisation = String(organisation).trim();
    if (type !== undefined) updates.type = String(type).trim();
    if (audience !== undefined) updates.audience = normalizeStringList(audience);
    if (language !== undefined) updates.language = String(language).trim();
    if (keywords !== undefined) updates.keywords = normalizeStringList(keywords).map((k) => k.toLowerCase());
    if (author !== undefined) updates.author = String(author).trim();
    if (referenceNo !== undefined) updates.referenceNo = String(referenceNo).trim();
    if (securityClassification !== undefined) updates.securityClassification = securityClassification;
    if (inheritFolderPermissions !== undefined) {
      updates.inheritFolderPermissions = inheritFolderPermissions === true || inheritFolderPermissions === 'true';
    }

    // Move flow when collectionId or targetCollectionId provided
    const destCollectionId = targetCollectionId || collectionId;
    if (destCollectionId && String(destCollectionId) !== String(doc.collectionId)) {
      const { folder: targetFolder, error: folderError } = await resolveTargetCollection(req.user, destCollectionId);
      if (folderError) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, folderError);
      }
      updates.collectionId = targetFolder._id;
      updates.repositoryType = targetFolder.repositoryType;
      if (doc.repositoryType !== targetFolder.repositoryType) {
        updates.status = 'Private';
        if (targetFolder.repositoryType === 'personal') {
          updates.isVisibleInNoticeBoard = false;
        }
      }
    }

    const nextType = updates.type || doc.type;
    if (externalUrl !== undefined) {
      if (nextType === 'Link' && !isValidHttpUrl(externalUrl)) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'A valid http/https externalUrl is required for Link documents',
        });
      }
      updates.externalUrl = String(externalUrl).trim();
      if (nextType === 'Link') {
        updates.preview = derivePreviewMeta({ docId: doc._id, type: 'Link', externalUrl: updates.externalUrl });
      }
    }

    // Handle uploaded new attachments
    if (uploadedFiles.length > 0 && nextType === 'OnlineDocument') {
      const nonPdf = uploadedFiles.find((f) => !isPdfFile(f));
      if (nonPdf) {
        cleanupTempFiles(uploadedFiles);
        return sendKmsError(res, {
          statusCode: 400,
          code: 'INVALID_FILE_TYPE',
          message: 'OnlineDocument only allows .pdf reference attachments',
        });
      }
    }

    const attachmentPayloads = [];
    for (const file of uploadedFiles) {
      const moved = moveKmsFileToDocFolder(file.path, doc._id);
      if (moved) {
        const pendingFile = { documentId: doc._id, path: moved.destPath, writeAttempted: false, committed: false };
        movedFiles.push(pendingFile);
        const checksum = file.sha256 || (await computeFileSha256(moved.destPath));
        const payload = {
          documentId: doc._id,
          fileName: moved.fileName,
          originalName: file.originalname,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          storageProvider: 'local',
          storagePath: moved.destPath,
          checksum,
          uploadedBy: userId,
        };
        attachmentPayloads.push({ pendingFile, payload });
      }
    }

    const addedAttachments = [];
    for (const { pendingFile, payload } of attachmentPayloads) {
      pendingFile.writeAttempted = true;
      const attachment = await KmsAttachment.create(payload);
      pendingFile.committed = true;
      addedAttachments.push(attachment);
    }

    // Handle attachment soft-deletions
    const removeIds = normalizeObjectIdList(removeAttachmentIds);
    if (removeIds.length > 0) {
      await KmsAttachment.updateMany(
        { _id: { $in: removeIds }, documentId: doc._id, isDeleted: false },
        { $set: { isDeleted: true, deletedAt: new Date(), deletedBy: userId } }
      );
    }

    if (addedAttachments.length > 0 || removeIds.length > 0) {
      const primary = await KmsAttachment.findOne({ documentId: doc._id, isDeleted: false })
        .sort({ createdAt: 1 })
        .lean();
      updates.preview = derivePreviewMeta({
        docId: doc._id,
        type: nextType,
        externalUrl: updates.externalUrl ?? doc.externalUrl,
        attachment: primary,
      });
    }

    const updatedDoc =
      Object.keys(updates).length > 0
        ? await KmsDocument.findOneAndUpdate(
            { _id: doc._id, isDeleted: false },
            { $set: updates },
            { new: true, runValidators: true }
          )
        : doc;

    if (onlineContent !== undefined || relevantDocuments !== undefined) {
      const contentUpdate = {};
      if (onlineContent !== undefined) contentUpdate.onlineContent = sanitizeOnlineHtml(onlineContent);
      if (relevantDocuments !== undefined) {
        contentUpdate.relevantDocuments = normalizeObjectIdList(relevantDocuments, doc._id);
      }
      await KmsDocumentContent.findOneAndUpdate(
        { documentId: doc._id },
        { $set: contentUpdate, $setOnInsert: { documentId: doc._id } },
        { upsert: true, new: true }
      );
    }

    if (isVisibleInNoticeBoard !== undefined) {
      await KmsWorkflowLog.create({
        documentId: doc._id,
        fromStatus: doc.status,
        toStatus: doc.status,
        action: 'NOTICE_BOARD_TOGGLE',
        actorId: userId,
        remarks: String(req.body.remarks || '').trim(),
        isVisibleInNoticeBoard: Boolean(updatedDoc.isVisibleInNoticeBoard),
      });
    }

    await recordKmsAudit({
      actorId: userId,
      action: 'DOCUMENT_UPDATE',
      targetType: 'Document',
      targetId: doc._id,
      metadata: {
        updatedFields: Object.keys(updates),
        addedAttachments: addedAttachments.length,
        removedAttachments: removeIds.length,
      },
      req,
    });

    return sendKmsSuccess(res, {
      data: {
        document: updatedDoc,
        ...(addedAttachments.length > 0 ? { addedAttachments } : {}),
      },
    });
  } catch (err) {
    cleanupTempFiles(uploadedFiles);
    await cleanupFailedUpdateFiles(movedFiles, err);
    if (err?.code === 11000) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'DUPLICATE_TITLE',
        message: 'A document with this title already exists in the folder',
      });
    }
    return next(err);
  }
};

/**
 * DELETE /api/kms/documents/:id
 * Soft-deletes by default; ?permanent=true allowed for super_admin only.
 */
export const deleteKmsDocument = async (req, res, next) => {
  try {
    const { id } = req.params;
    const permanent = req.query.permanent === 'true';
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const doc = await KmsDocument.findById(id);
    if (!doc) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }

    const access = await evaluateDocumentAccess(doc, req.user);
    if (!access.view) {
      return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
    }
    if (!access.edit && !access.knowledgeManager) {
      return sendKmsError(res, { statusCode: 403, code: 'FORBIDDEN', message: 'Insufficient permission to delete document' });
    }

    const userId = getUserId(req.user);

    if (permanent) {
      if (req.user.role !== 'super_admin') {
        return sendKmsError(res, {
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'Only super_admin can permanently delete a document',
        });
      }
      await Promise.all([
        KmsDocument.deleteOne({ _id: doc._id }),
        KmsDocumentContent.deleteOne({ documentId: doc._id }),
        KmsAttachment.deleteMany({ documentId: doc._id }),
        KmsShare.deleteMany({ targetType: 'Document', targetId: doc._id }),
      ]);
      removeKmsDocFolder(doc._id);
    } else {
      if (doc.isDeleted) {
        return sendKmsError(res, { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' });
      }
      await KmsDocument.updateOne(
        { _id: doc._id },
        { $set: { isDeleted: true, deletedAt: new Date(), deletedBy: userId } }
      );
    }

    await recordKmsAudit({
      actorId: userId,
      action: permanent ? 'DOCUMENT_PERMANENT_DELETE' : 'DOCUMENT_DELETE',
      targetType: 'Document',
      targetId: doc._id,
      metadata: { title: doc.title, permanent },
      req,
    });

    return sendKmsSuccess(res, { data: { deleted: true, permanent } });
  } catch (err) {
    return next(err);
  }
};

import mongoose from 'mongoose';
import { KmsFolder } from '../../models/kms/kms.folder.model.js';
import { KMS_REPOSITORY_TYPES } from '../../models/kms/kms.schemas.js';
import {
  canCreateInRepository,
  ensurePersonalRootFolder,
  evaluateFolderAccess,
  isKmsAdmin,
  toSlugSegment,
} from '../../services/kms/kms.acl.service.js';
import {
  getKmsPagination,
  sendKmsSuccess,
  sendKmsPaginated,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import {
  getRequestUserId,
  toObjectId,
  buildFacetPaginationStage,
  extractPaginatedFacetResult,
} from '../../utils/kms/kms.query.util.js';
import { recordKmsAudit } from '../../services/kms/kms.audit.service.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';

const FOLDER_STATUS_ACTIONS = Object.freeze({
  NoChange: null,
  Private: 'Private',
  Submit: 'Pending',
  MakeVisible: 'Visible',
  Publish: 'Published',
});

const fetchActiveFolderOrError = async (id, res) => {
  if (!isValidObjectId(id)) {
    sendKmsError(res, {
      statusCode: 400,
      code: 'INVALID_IDENTIFIER',
      message: 'Invalid folder ID format',
    });
    return null;
  }

  const folder = await KmsFolder.findOne({ _id: id, isDeleted: false }).lean();
  if (!folder) {
    sendKmsError(res, {
      statusCode: 404,
      code: 'FOLDER_NOT_FOUND',
      message: 'Folder not found',
    });
    return null;
  }
  return folder;
};

export const listKmsFolders = async (req, res, next) => {
  try {
    const { page, limit, skip } = getKmsPagination(req.query, 20, 100);
    const { repositoryType, parentFolderId, departmentId } = req.query;
    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);

    if (repositoryType && !KMS_REPOSITORY_TYPES.includes(repositoryType)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Invalid repositoryType. Allowed: ${KMS_REPOSITORY_TYPES.join(', ')}`,
      });
    }

    if (repositoryType === 'personal' && !parentFolderId) {
      await ensurePersonalRootFolder(req.user);
    }

    const match = { isDeleted: false };
    if (repositoryType) {
      match.repositoryType = repositoryType;
    }

    if (parentFolderId === 'null' || parentFolderId === '') {
      match.parentFolderId = null;
    } else if (parentFolderId) {
      if (!isValidObjectId(parentFolderId)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'INVALID_IDENTIFIER',
          message: 'Invalid parentFolderId format',
        });
      }
      match.parentFolderId = new mongoose.Types.ObjectId(parentFolderId);
    }

    if (departmentId) {
      if (!isValidObjectId(departmentId)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'INVALID_IDENTIFIER',
          message: 'Invalid departmentId format',
        });
      }
      match.departmentId = new mongoose.Types.ObjectId(departmentId);
    }

    // Non-admin visibility guard at $match stage
    if (req.user.role !== 'super_admin') {
      if (repositoryType === 'personal') {
        match.ownerId = userObjId;
      } else if (repositoryType === 'central' && !isKmsAdmin(req.user)) {
        match.status = { $in: ['Visible', 'Published'] };
      } else if (!repositoryType && !isKmsAdmin(req.user)) {
        match.$or = [
          { repositoryType: 'personal', ownerId: userObjId },
          { repositoryType: 'central', status: { $in: ['Visible', 'Published'] } },
        ];
      }
    }

    const result = await KmsFolder.aggregate([
      { $match: match },
      { $sort: { name: 1 } },
      buildFacetPaginationStage({
        skip,
        limit,
        countField: 'total',
        itemStages: [{ $project: { __v: 0 } }],
      }),
    ]);

    const { items, total } = extractPaginatedFacetResult(result);

    return sendKmsPaginated(res, {
      message: 'Folders retrieved successfully',
      items,
      total,
      page,
      limit,
    });
  } catch (error) {
    return next(error);
  }
};

export const getKmsFolderById = async (req, res, next) => {
  try {
    const folder = await fetchActiveFolderOrError(req.params.id, res);
    if (!folder) return;

    const access = await evaluateFolderAccess(folder, req.user);
    if (!access.view) {
      return sendKmsError(res, {
        statusCode: 404,
        code: 'FOLDER_NOT_FOUND',
        message: 'Folder not found',
      });
    }

    let breadcrumbs = [];
    if (Array.isArray(folder.ancestors) && folder.ancestors.length > 0) {
      const ancestorDocs = await KmsFolder.find({
        _id: { $in: folder.ancestors },
        isDeleted: false,
      })
        .select('_id name path')
        .lean();
      const byId = new Map(ancestorDocs.map((a) => [a._id.toString(), a]));
      breadcrumbs = folder.ancestors
        .map((ancId) => byId.get(ancId.toString()))
        .filter(Boolean);
    }

    return sendKmsSuccess(res, {
      message: 'Folder retrieved successfully',
      data: {
        ...folder,
        breadcrumbs,
        effectivePermissions: access,
      },
    });
  } catch (error) {
    return next(error);
  }
};

const performCopyFolder = async (req, res, sourceFolderId) => {
  const source = await fetchActiveFolderOrError(sourceFolderId, res);
  if (!source) return null;

  const access = await evaluateFolderAccess(source, req.user);
  if (!access.view) {
    return sendKmsError(res, {
      statusCode: 404,
      code: 'FOLDER_NOT_FOUND',
      message: 'Folder not found',
    });
  }

  const {
    parentFolderId = null,
    targetParentFolderId = null,
    title,
    name,
  } = req.body || {};
  const destParentId = targetParentFolderId || parentFolderId;
  let targetParent = null;
  let targetRepo = source.repositoryType;

  if (destParentId) {
    targetParent = await fetchActiveFolderOrError(destParentId, res);
    if (!targetParent) return null;
    targetRepo = targetParent.repositoryType;

    const targetAccess = await evaluateFolderAccess(targetParent, req.user);
    if (!targetAccess.edit && !targetAccess.knowledgeManager) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to copy into the target folder',
      });
    }
  } else if (targetRepo === 'central' && !isKmsAdmin(req.user)) {
    return sendKmsError(res, {
      statusCode: 403,
      code: 'CENTRAL_ADMIN_ONLY',
      message: 'Only Admins can copy folders into the Central Docs root',
    });
  }

  const userId = getRequestUserId(req.user);
  const copyName = String(title || name || `${source.name} (Copy)`).trim();
  const slug = toSlugSegment(copyName);
  const ancestors = targetParent
    ? [...(targetParent.ancestors || []), targetParent._id]
    : [];
  const copyPath = targetParent ? `${targetParent.path}/${slug}` : `/${slug}`;

  const copied = await KmsFolder.create({
    name: copyName,
    normalizedName: copyName.toLowerCase(),
    description: source.description,
    repositoryType: targetRepo,
    ownerId: targetRepo === 'personal' ? userId : null,
    parentFolderId: targetParent ? targetParent._id : null,
    ancestors,
    path: copyPath,
    departmentId: targetParent?.departmentId || source.departmentId || null,
    status: 'Private',
    inheritParentPermissions: source.inheritParentPermissions,
    createdBy: userId,
  });

  await recordKmsAudit({
    user: req.user,
    action: 'FolderChange',
    entityType: 'KmsFolder',
    entityId: copied._id,
    metadata: { operation: 'copy', sourceFolderId: source._id },
    req,
  });

  return sendKmsSuccess(res, {
    statusCode: 201,
    message: 'Folder copied successfully',
    data: copied,
  });
};

export const createKmsFolder = async (req, res, next) => {
  try {
    if (req.body?.copyFromFolderId) {
      return await performCopyFolder(req, res, req.body.copyFromFolderId);
    }

    const {
      title,
      name,
      description,
      repositoryType = 'personal',
      parentFolderId = null,
      departmentId = null,
      inheritParentPermissions = true,
    } = req.body || {};

    const cleanName = String(title || name || '').trim();
    const cleanDescription = String(description || '').trim();

    if (!cleanName || !cleanDescription) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Folder title and description are required',
      });
    }

    if (!KMS_REPOSITORY_TYPES.includes(repositoryType)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Invalid repositoryType. Allowed: ${KMS_REPOSITORY_TYPES.join(', ')}`,
      });
    }

    if (!canCreateInRepository(req.user, repositoryType)) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'CENTRAL_ADMIN_ONLY',
        message: 'Only Admins or Knowledge Managers can create folders in Central Docs',
      });
    }

    const userId = getRequestUserId(req.user);
    let parentFolder = null;

    if (parentFolderId) {
      parentFolder = await fetchActiveFolderOrError(parentFolderId, res);
      if (!parentFolder) return;

      if (parentFolder.repositoryType !== repositoryType) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'REPOSITORY_MISMATCH',
          message: 'Parent folder belongs to a different repositoryType',
        });
      }

      const parentAccess = await evaluateFolderAccess(parentFolder, req.user);
      if (!parentAccess.edit && !parentAccess.knowledgeManager) {
        return sendKmsError(res, {
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'You do not have permission to create folders inside this parent folder',
        });
      }
    } else if (repositoryType === 'personal') {
      parentFolder = await ensurePersonalRootFolder(req.user);
    }

    const slug = toSlugSegment(cleanName);
    const ancestors = parentFolder
      ? [...(parentFolder.ancestors || []), parentFolder._id]
      : [];
    const folderPath = parentFolder ? `${parentFolder.path}/${slug}` : `/${slug}`;
    const resolvedDeptId =
      departmentId && isValidObjectId(departmentId)
        ? departmentId
        : parentFolder?.departmentId || req.user.departmentId || null;

    const created = await KmsFolder.create({
      name: cleanName,
      normalizedName: cleanName.toLowerCase(),
      description: cleanDescription,
      repositoryType,
      ownerId: repositoryType === 'personal' ? userId : null,
      parentFolderId: parentFolder ? parentFolder._id : null,
      ancestors,
      path: folderPath,
      departmentId: resolvedDeptId,
      status: 'Private',
      inheritParentPermissions: Boolean(inheritParentPermissions),
      createdBy: userId,
    });

    await recordKmsAudit({
      user: req.user,
      action: 'FolderChange',
      entityType: 'KmsFolder',
      entityId: created._id,
      metadata: { operation: 'create', repositoryType, path: folderPath },
      req,
    });

    return sendKmsSuccess(res, {
      statusCode: 201,
      message: 'Folder created successfully',
      data: created,
    });
  } catch (error) {
    return next(error);
  }
};

export const updateKmsFolder = async (req, res, next) => {
  try {
    const folder = await fetchActiveFolderOrError(req.params.id, res);
    if (!folder) return;

    const access = await evaluateFolderAccess(folder, req.user);
    if (!access.edit && !access.knowledgeManager) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to edit this folder',
      });
    }

    const {
      title,
      name,
      description,
      inheritParentPermissions,
      parentFolderId,
      targetParentFolderId,
      status,
      action,
    } = req.body || {};
    const updates = {};

    if (title !== undefined || name !== undefined) {
      const cleanName = String(title || name || '').trim();
      if (!cleanName) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Folder title cannot be empty',
        });
      }
      updates.name = cleanName;
      updates.normalizedName = cleanName.toLowerCase();
    }

    if (description !== undefined) {
      const cleanDesc = String(description || '').trim();
      if (!cleanDesc) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Folder description cannot be empty',
        });
      }
      updates.description = cleanDesc;
    }

    if (inheritParentPermissions !== undefined) {
      updates.inheritParentPermissions = Boolean(inheritParentPermissions);
    }

    // Handle optional status / action transition inside PUT /folders/:id
    if (status !== undefined || action !== undefined) {
      const requestedStatus = action !== undefined ? FOLDER_STATUS_ACTIONS[action] : status;
      if (
        (action !== undefined && !Object.prototype.hasOwnProperty.call(FOLDER_STATUS_ACTIONS, action)) ||
        (status !== undefined && !['Private', 'Pending', 'Visible', 'Published'].includes(status))
      ) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Invalid folder status or action',
        });
      }
      if (requestedStatus && requestedStatus !== folder.status) {
        if (['Visible', 'Published'].includes(requestedStatus)) {
          if (!isKmsAdmin(req.user) && !access.review && !access.knowledgeManager) {
            return sendKmsError(res, {
              statusCode: 403,
              code: 'FORBIDDEN',
              message: 'Only Admins, Reviewers, or Knowledge Managers can publish a folder',
            });
          }
        }
        updates.status = requestedStatus;
      }
    }

    // Handle optional move (parentFolderId / targetParentFolderId) and/or path recalculation
    const hasMoveParam = parentFolderId !== undefined || targetParentFolderId !== undefined;
    const rawDestParent = targetParentFolderId !== undefined ? targetParentFolderId : parentFolderId;
    const oldPath = folder.path;
    let needsDescendantSync = false;

    if (hasMoveParam) {
      if (rawDestParent && rawDestParent.toString() === folder._id.toString()) {
        return sendKmsError(res, {
          statusCode: 409,
          code: 'CIRCULAR_FOLDER_REFERENCE',
          message: 'Cannot move a folder into itself',
        });
      }

      let targetParent = null;
      if (rawDestParent) {
        targetParent = await fetchActiveFolderOrError(rawDestParent, res);
        if (!targetParent) return;

        const isDescendant = (targetParent.ancestors || []).some(
          (ancId) => ancId.toString() === folder._id.toString()
        );
        if (isDescendant) {
          return sendKmsError(res, {
            statusCode: 409,
            code: 'CIRCULAR_FOLDER_REFERENCE',
            message: 'Cannot move a folder into one of its descendants',
          });
        }

        if (targetParent.repositoryType !== folder.repositoryType) {
          return sendKmsError(res, {
            statusCode: 400,
            code: 'REPOSITORY_MISMATCH',
            message: 'Cannot move folder across central and personal repositories',
          });
        }

        const targetAccess = await evaluateFolderAccess(targetParent, req.user);
        if (!targetAccess.edit && !targetAccess.knowledgeManager) {
          return sendKmsError(res, {
            statusCode: 403,
            code: 'FORBIDDEN',
            message: 'You do not have permission to move into the target folder',
          });
        }
      } else if (folder.repositoryType === 'central' && !isKmsAdmin(req.user)) {
        return sendKmsError(res, {
          statusCode: 403,
          code: 'CENTRAL_ADMIN_ONLY',
          message: 'Only Admins can move folders to the Central Docs root',
        });
      }

      const newAncestors = targetParent ? [...(targetParent.ancestors || []), targetParent._id] : [];
      const effectiveSlug = toSlugSegment(updates.name || folder.name);
      updates.parentFolderId = targetParent ? targetParent._id : null;
      updates.ancestors = newAncestors;
      updates.path = targetParent ? `${targetParent.path}/${effectiveSlug}` : `/${effectiveSlug}`;
      needsDescendantSync = true;
    } else if (updates.name) {
      const parentPath = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : '';
      updates.path = `${parentPath}/${toSlugSegment(updates.name)}`;
      needsDescendantSync = true;
    }

    if (Object.keys(updates).length === 0) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'No valid update fields provided',
      });
    }

    const updated = await KmsFolder.findOneAndUpdate(
      { _id: folder._id, isDeleted: false },
      { $set: updates },
      { new: true, runValidators: true }
    ).lean();

    if (needsDescendantSync && updates.path) {
      const newAncestors = updates.ancestors || folder.ancestors || [];
      const newPath = updates.path;
      const descendants = await KmsFolder.find({ ancestors: folder._id, isDeleted: false })
        .select('_id name ancestors path')
        .lean();

      if (descendants.length > 0) {
        const folderIdStr = folder._id.toString();
        const bulkOps = descendants.map((desc) => {
          const idx = (desc.ancestors || []).findIndex((a) => a.toString() === folderIdStr);
          const trailingAncestors = idx >= 0 ? desc.ancestors.slice(idx) : [folder._id];
          const updatedAncestors = [...newAncestors, ...trailingAncestors];
          const suffix = desc.path.startsWith(oldPath)
            ? desc.path.slice(oldPath.length)
            : `/${toSlugSegment(desc.name)}`;
          return {
            updateOne: {
              filter: { _id: desc._id },
              update: { $set: { ancestors: updatedAncestors, path: `${newPath}${suffix}` } },
            },
          };
        });
        await KmsFolder.bulkWrite(bulkOps);
      }
    }

    await recordKmsAudit({
      user: req.user,
      action: 'FolderChange',
      entityType: 'KmsFolder',
      entityId: folder._id,
      metadata: { operation: 'update', updatedFields: Object.keys(updates) },
      req,
    });

    return sendKmsSuccess(res, {
      message: 'Folder updated successfully',
      data: updated,
    });
  } catch (error) {
    return next(error);
  }
};

export const deleteKmsFolder = async (req, res, next) => {
  try {
    const folder = await fetchActiveFolderOrError(req.params.id, res);
    if (!folder) return;

    const access = await evaluateFolderAccess(folder, req.user);
    if (!access.edit && !access.knowledgeManager && !isKmsAdmin(req.user)) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to delete this folder',
      });
    }

    const forceCascade = String(req.query.force || '').toLowerCase() === 'true';
    const childFolderCount = await KmsFolder.countDocuments({
      parentFolderId: folder._id,
      isDeleted: false,
    });

    const KmsDocumentModel = mongoose.models.KmsDocument;
    const childDocCount = KmsDocumentModel
      ? await KmsDocumentModel.countDocuments({ collectionId: folder._id, isDeleted: false })
      : 0;

    if ((childFolderCount > 0 || childDocCount > 0) && !forceCascade) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'FOLDER_NOT_EMPTY',
        message: `Folder is not empty (${childFolderCount} subfolder(s), ${childDocCount} document(s)). Pass ?force=true to cascade soft-delete.`,
      });
    }

    if (forceCascade && !isKmsAdmin(req.user) && folder.ownerId?.toString() !== getRequestUserId(req.user)?.toString()) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only Admins or the folder owner can force-delete a non-empty folder',
      });
    }

    const now = new Date();
    const deletedBy = getRequestUserId(req.user);

    await KmsFolder.updateMany(
      {
        $or: [{ _id: folder._id }, { ancestors: folder._id }],
        isDeleted: false,
      },
      { $set: { isDeleted: true, deletedAt: now, deletedBy } }
    );

    if (forceCascade && KmsDocumentModel) {
      const descendantIds = await KmsFolder.find({ ancestors: folder._id }).distinct('_id');
      await KmsDocumentModel.updateMany(
        { collectionId: { $in: [folder._id, ...descendantIds] }, isDeleted: false },
        { $set: { isDeleted: true, deletedAt: now, deletedBy } }
      );
    }

    await recordKmsAudit({
      user: req.user,
      action: 'FolderChange',
      entityType: 'KmsFolder',
      entityId: folder._id,
      metadata: { operation: 'delete', forceCascade },
      req,
    });

    return sendKmsSuccess(res, {
      message: 'Folder soft-deleted successfully',
      data: { _id: folder._id, isDeleted: true },
    });
  } catch (error) {
    return next(error);
  }
};

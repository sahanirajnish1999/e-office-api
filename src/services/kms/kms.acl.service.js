import mongoose from 'mongoose';
import { KmsFolder } from '../../models/kms/kms.folder.model.js';
import { KmsShare } from '../../models/kms/kms.share.model.js';
import { KmsGroup } from '../../models/kms/kms.group.model.js';

const FULL_ACCESS = Object.freeze({
  view: true,
  edit: true,
  review: true,
  knowledgeManager: true,
});

const READ_ONLY_ACCESS = Object.freeze({
  view: true,
  edit: false,
  review: false,
  knowledgeManager: false,
});

const NO_ACCESS = Object.freeze({
  view: false,
  edit: false,
  review: false,
  knowledgeManager: false,
});

export const toSlugSegment = (name) =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/gi, '-')
    .replace(/^-+|-+$/g, '') || 'folder';

export const isKmsAdmin = (user) => {
  if (!user) return false;
  return (
    user.role === 'super_admin' ||
    user.role === 'ministry_admin' ||
    user.role === 'department_admin' ||
    Boolean(user.permissions?.canManageKmsFolders) ||
    Boolean(user.permissions?.canPublishKms)
  );
};

export const canCreateInRepository = (user, repositoryType) => {
  if (!user) return false;
  if (repositoryType === 'central') {
    return isKmsAdmin(user);
  }
  return user.role === 'super_admin' || user.role === 'ministry_admin' || user.permissions?.canCreateKms !== false;
};

/**
 * Ensures the logged-in user has a personal "My Documents" root folder.
 */
export const ensurePersonalRootFolder = async (user) => {
  const userId = user?.id || user?._id;
  if (!userId) return null;

  const existing = await KmsFolder.findOne({
    repositoryType: 'personal',
    ownerId: userId,
    parentFolderId: null,
    isDeleted: false,
  }).lean();

  if (existing) return existing;

  try {
    const created = await KmsFolder.create({
      name: 'My Documents',
      normalizedName: 'my documents',
      description: 'Personal KMS document repository',
      repositoryType: 'personal',
      ownerId: userId,
      parentFolderId: null,
      ancestors: [],
      path: '/my-documents',
      departmentId: user.departmentId || null,
      status: 'Private',
      createdBy: userId,
    });
    return created.toObject ? created.toObject() : created;
  } catch (err) {
    if (err?.code === 11000) {
      return KmsFolder.findOne({
        repositoryType: 'personal',
        ownerId: userId,
        parentFolderId: null,
        isDeleted: false,
      }).lean();
    }
    throw err;
  }
};

export const getUserGroupIds = async (userId) => {
  if (!userId) return [];
  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;
  const groups = await KmsGroup.find({
    isDeleted: false,
    $or: [{ ownerId: userObjectId }, { members: userObjectId }],
  })
    .select('_id')
    .lean();
  return groups.map((g) => g._id);
};

export const resolveUserShareTargets = async (userId) => {
  if (!userId) return { sharedDocIds: [], sharedFolderIds: [] };
  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;
  const groupIds = await getUserGroupIds(userObjectId);
  const principalOr = [{ principalType: 'User', principalId: userObjectId }];
  if (groupIds.length > 0) {
    principalOr.push({ principalType: 'Group', principalId: { $in: groupIds } });
  }
  const shares = await KmsShare.find({ $or: principalOr })
    .select('targetType targetId')
    .lean();

  const sharedDocIds = [];
  const sharedFolderIds = [];
  for (const s of shares) {
    if (s.targetType === 'Document' && s.targetId) sharedDocIds.push(s.targetId);
    else if (s.targetType === 'Folder' && s.targetId) sharedFolderIds.push(s.targetId);
  }
  return { sharedDocIds, sharedFolderIds };
};

export const buildDocumentAclMatch = (user, { sharedDocIds = [], sharedFolderIds = [] } = {}) => {
  if (isKmsAdmin(user)) return null;
  const userId = user?.id || user?._id;
  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  const orClauses = [
    { createdBy: userObjectId },
    ...(sharedDocIds.length > 0 ? [{ _id: { $in: sharedDocIds } }] : []),
    ...(sharedFolderIds.length > 0
      ? [{ collectionId: { $in: sharedFolderIds }, status: { $in: ['Visible', 'Published'] } }]
      : []),
    {
      repositoryType: 'central',
      status: { $in: ['Visible', 'Published'] },
      securityClassification: { $nin: ['Restricted', 'Confidential'] },
    },
  ];

  return { $or: orClauses };
};

export const buildFolderAclMatch = (user, { sharedFolderIds = [] } = {}) => {
  if (isKmsAdmin(user)) return null;
  const userId = user?.id || user?._id;
  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  return {
    $or: [
      { repositoryType: 'personal', ownerId: userObjectId },
      ...(sharedFolderIds.length > 0 ? [{ _id: { $in: sharedFolderIds } }] : []),
      { repositoryType: 'central', status: { $in: ['Visible', 'Published'] } },
    ],
  };
};

const resolveTargetShareAccess = async ({ targetType, targetIds, userObjectId }) => {
  const shares = await KmsShare.find({
    targetType,
    targetId: { $in: targetIds },
  })
    .select('principalType principalId roles')
    .lean();

  if (!shares || shares.length === 0) return null;

  const userIdStr = String(userObjectId);
  const groupPrincipalIds = [
    ...new Set(
      shares
        .filter((s) => s.principalType === 'Group' && s.principalId)
        .map((s) => String(s.principalId))
    ),
  ];

  let userGroupSet = null;
  if (groupPrincipalIds.length > 0) {
    const memberGroups = await KmsGroup.find({
      _id: { $in: groupPrincipalIds },
      isDeleted: false,
      $or: [{ ownerId: userObjectId }, { members: userObjectId }],
    })
      .select('_id')
      .lean();
    userGroupSet = new Set(memberGroups.map((g) => String(g._id)));
  }

  const merged = { ...NO_ACCESS };
  for (const share of shares) {
    const matchesUser =
      share.principalType === 'User' && String(share.principalId) === userIdStr;
    const matchesGroup =
      share.principalType === 'Group' &&
      userGroupSet !== null &&
      userGroupSet.has(String(share.principalId));

    if (!matchesUser && !matchesGroup) continue;
    if (share.roles?.view) merged.view = true;
    if (share.roles?.edit) merged.edit = true;
    if (share.roles?.review) merged.review = true;
    if (share.roles?.knowledgeManager) merged.knowledgeManager = true;
  }

  if (merged.view || merged.edit || merged.review || merged.knowledgeManager) {
    return merged;
  }
  return null;
};

/**
 * Resolve effective folder permissions for a user using Pattern B KmsShare + ancestor inheritance.
 */
export const evaluateFolderAccess = async (folder, user) => {
  if (!folder || !user || folder.isDeleted) return { ...NO_ACCESS };

  const userId = (user.id || user._id)?.toString();
  if (user.role === 'super_admin') return { ...FULL_ACCESS };

  if (folder.repositoryType === 'personal') {
    if (folder.ownerId?.toString() === userId) {
      return { ...FULL_ACCESS };
    }
  } else if (folder.repositoryType === 'central') {
    if (isKmsAdmin(user)) {
      if (
        user.role === 'ministry_admin' ||
        user.permissions?.canManageKmsFolders ||
        !folder.departmentId ||
        folder.departmentId?.toString() === user.departmentId?.toString()
      ) {
        return { ...FULL_ACCESS };
      }
    }
    if (folder.createdBy?.toString() === userId) {
      return { ...FULL_ACCESS };
    }
  }

  // Check Pattern B KmsShare on folder and optionally its ancestors
  const targetIds = [folder._id];
  if (folder.inheritParentPermissions !== false && Array.isArray(folder.ancestors)) {
    targetIds.push(...folder.ancestors);
  }

  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  const shareAccess = await resolveTargetShareAccess({
    targetType: 'Folder',
    targetIds,
    userObjectId,
  });
  if (shareAccess) return shareAccess;

  if (folder.repositoryType === 'central' && ['Published', 'Visible'].includes(folder.status)) {
    return { ...READ_ONLY_ACCESS };
  }

  return { ...NO_ACCESS };
};

/**
 * Evaluates a user's effective access on a KmsDocument.
 * Checks super_admin, owner/creator, securityClassification, Pattern B KmsShare,
 * inherited KmsFolder permissions, and Published central visibility.
 */
export const evaluateDocumentAccess = async (doc, user) => {
  if (!doc || !user) return { ...NO_ACCESS };
  if (user.role === 'super_admin') return { ...FULL_ACCESS };

  const userId = String(user.id || user._id || '');
  const isOwnerOrCreator =
    (doc.ownerId && String(doc.ownerId) === userId) ||
    (doc.createdBy && String(doc.createdBy) === userId);

  if (doc.repositoryType === 'personal') {
    if (isOwnerOrCreator) return { ...FULL_ACCESS };
  } else if (isKmsAdmin(user) || isOwnerOrCreator) {
    return { ...FULL_ACCESS };
  }

  const userObjectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  const docShareAccess = await resolveTargetShareAccess({
    targetType: 'Document',
    targetIds: [doc._id],
    userObjectId,
  });
  if (docShareAccess) return docShareAccess;

  // Restricted/Confidential documents require explicit share or admin/creator access
  if (['Restricted', 'Confidential'].includes(doc.securityClassification)) {
    return { ...NO_ACCESS };
  }

  // Reviewers can view/review Pending documents in central repo
  if (
    doc.repositoryType === 'central' &&
    doc.status === 'Pending' &&
    user.permissions?.canReviewKms
  ) {
    return { view: true, edit: false, review: true, knowledgeManager: false };
  }

  // Inherit folder permissions when enabled
  if (doc.inheritFolderPermissions !== false && doc.collectionId) {
    const folder = await KmsFolder.findById(doc.collectionId).lean();
    if (folder && !folder.isDeleted) {
      const folderAccess = await evaluateFolderAccess(folder, user);
      if (doc.repositoryType === 'central' && !['Published', 'Visible'].includes(doc.status)) {
        if (folderAccess.edit || folderAccess.review || folderAccess.knowledgeManager) {
          return folderAccess;
        }
        return { ...NO_ACCESS };
      }
      if (folderAccess.view || folderAccess.edit || folderAccess.review || folderAccess.knowledgeManager) {
        return folderAccess;
      }
    }
  }

  if (doc.repositoryType === 'central' && ['Published', 'Visible'].includes(doc.status)) {
    return { ...READ_ONLY_ACCESS };
  }

  return { ...NO_ACCESS };
};

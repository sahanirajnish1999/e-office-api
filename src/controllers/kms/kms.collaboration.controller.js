import mongoose from 'mongoose';
import { KmsContact } from '../../models/kms/kms.contact.model.js';
import { KmsGroup } from '../../models/kms/kms.group.model.js';
import {
  KmsShare,
  KMS_SHARE_TARGET_TYPES,
  KMS_SHARE_PRINCIPAL_TYPES,
} from '../../models/kms/kms.share.model.js';
import { KmsDocument } from '../../models/kms/kms.document.model.js';
import { KmsFolder } from '../../models/kms/kms.folder.model.js';
import { User } from '../../models/users/user.model.js';
import { sendKmsShareEmail } from '../../utils/shared/mail.util.js';
import {
  getKmsPagination,
  sendKmsSuccess,
  sendKmsPaginated,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import { normalizeObjectIdList } from '../../utils/kms/kms.document.util.js';
import {
  getRequestUserId,
  toObjectId,
  buildRegexFilter,
  buildTextSearchOrClause,
  buildSingleLookupStage,
  buildFacetPaginationStage,
  extractPaginatedFacetResult,
} from '../../utils/kms/kms.query.util.js';
import {
  isKmsAdmin,
  evaluateDocumentAccess,
  evaluateFolderAccess,
} from '../../services/kms/kms.acl.service.js';
import { recordKmsAudit } from '../../services/kms/kms.audit.service.js';

// Identity & ObjectId helpers imported from ../utils/kms.query.util.js

/**
 * GET /api/kms/contacts
 * Lists caller's Contact Book OR Share Picker (?searchIn=all|contacts|groups|users&q=..., min 3 chars).
 */
export const listKmsContactsOrPicker = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const { searchIn, q = '' } = req.query;

    if (searchIn) {
      const allowedScopes = new Set(['all', 'contacts', 'groups', 'users']);
      if (!allowedScopes.has(searchIn)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'searchIn must be one of: all, contacts, groups, users',
        });
      }

      const rawQ = String(q).trim();
      if (rawQ.length < 3) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Minimum three characters are required for share picker search',
        });
      }

      const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 15, 1), 30);
      const regex = buildRegexFilter(rawQ);

      const [contacts, groups, users] = await Promise.all([
        searchIn === 'all' || searchIn === 'contacts'
          ? KmsContact.find({
              ownerId: userObjId,
              $or: [{ name: regex }, { email: regex }, { designation: regex }, { departmentName: regex }],
            })
              .populate('contactUserId', '_id name email role departmentId')
              .limit(limit)
              .lean()
          : [],
        searchIn === 'all' || searchIn === 'groups'
          ? KmsGroup.find({
              isDeleted: false,
              $and: [
                {
                  $or: [
                    { ownerId: userObjId },
                    { members: userObjId },
                    ...(req.user.departmentId
                      ? [{ visibility: 'department', departmentId: req.user.departmentId }]
                      : []),
                  ],
                },
                { $or: [{ name: regex }, { description: regex }] },
              ],
            })
              .select('_id name description ownerId members visibility')
              .limit(limit)
              .lean()
          : [],
        searchIn === 'all' || searchIn === 'users'
          ? User.find({
              isActive: { $ne: false },
              _id: { $ne: userObjId },
              $or: [{ name: regex }, { email: regex }, { designation: regex }],
            })
              .select('_id name email role designation departmentId')
              .limit(limit)
              .lean()
          : [],
      ]);

      return sendKmsSuccess(res, {
        data: { contacts, groups, users },
      });
    }

    const { page, limit, skip } = getKmsPagination(req.query, 20, 100);
    const match = { ownerId: userObjId };
    const textSearchOr = buildTextSearchOrClause(q, ['name', 'email', 'phone', 'designation', 'departmentName']);
    if (textSearchOr) {
      match.$or = textSearchOr.$or;
    }

    const agg = await KmsContact.aggregate([
      { $match: match },
      { $sort: { createdAt: -1, _id: -1 } },
      buildFacetPaginationStage({
        skip,
        limit,
        itemStages: [
          buildSingleLookupStage({
            from: 'users',
            localField: 'contactUserId',
            as: 'user',
            project: { _id: 1, name: 1, email: 1, role: 1, departmentId: 1 },
          }),
          {
            $addFields: {
              user: { $arrayElemAt: ['$user', 0] },
            },
          },
          { $project: { __v: 0 } },
        ],
      }),
    ]);

    const { items, total } = extractPaginatedFacetResult(agg);
    return sendKmsPaginated(res, { items, total, page, limit });
  } catch (err) {
    return next(err);
  }
};

/**
 * POST /api/kms/contacts
 * Adds internal User(s) (contactUserId / userIds[]) or an external contact to caller's Contact Book.
 */
export const createKmsContact = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const {
      contactUserId,
      userIds,
      name = '',
      email = '',
      phone = '',
      designation = '',
      departmentName = '',
      notes = '',
    } = req.body || {};

    const internalIds = normalizeObjectIdList(userIds || contactUserId, userId);

    if (contactUserId && String(contactUserId) === String(userId)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'You cannot add yourself to your Contact Book',
      });
    }

    if (internalIds.length > 0) {
      const targetUsers = await User.find({
        _id: { $in: internalIds },
        isActive: { $ne: false },
      })
        .select('_id name email designation')
        .lean();

      if (targetUsers.length === 0) {
        return sendKmsError(res, {
          statusCode: 404,
          code: 'USER_NOT_FOUND',
          message: 'No active target users found',
        });
      }

      const created = [];
      for (const target of targetUsers) {
        try {
          const doc = await KmsContact.create({
            ownerId: userObjId,
            contactUserId: target._id,
            name: target.name || '',
            email: target.email || '',
            designation: target.designation || '',
            notes: String(notes || '').trim(),
          });
          created.push(doc);
        } catch (dupErr) {
          if (dupErr?.code !== 11000) throw dupErr;
        }
      }

      if (created.length === 0) {
        return sendKmsError(res, {
          statusCode: 409,
          code: 'DUPLICATE_CONTACT',
          message: 'Contact(s) already exist in your Contact Book',
        });
      }

      await recordKmsAudit({
        actorId: userId,
        action: 'CONTACT_ADD',
        targetType: 'Contact',
        targetId: created[0]._id,
        metadata: { count: created.length, internal: true },
        req,
      });

      return sendKmsSuccess(res, {
        statusCode: 201,
        data: created.length === 1 && !Array.isArray(userIds) ? created[0] : created,
      });
    }

    const cleanName = String(name).trim();
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = String(phone).trim();
    if (!cleanName || (!cleanEmail && !cleanPhone)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Provide contactUserId/userIds, or name plus email/phone for an external contact',
      });
    }

    const createdContact = await KmsContact.create({
      ownerId: userObjId,
      contactUserId: null,
      name: cleanName,
      email: cleanEmail,
      phone: cleanPhone,
      designation: String(designation).trim(),
      departmentName: String(departmentName).trim(),
      notes: String(notes).trim(),
    });

    await recordKmsAudit({
      actorId: userId,
      action: 'CONTACT_ADD',
      targetType: 'Contact',
      targetId: createdContact._id,
      metadata: { internal: false, name: cleanName },
      req,
    });

    return sendKmsSuccess(res, { statusCode: 201, data: createdContact });
  } catch (err) {
    if (err?.code === 11000) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'DUPLICATE_CONTACT',
        message: 'Contact already exists in your Contact Book',
      });
    }
    return next(err);
  }
};

/**
 * DELETE /api/kms/contacts/:id
 */
export const deleteKmsContact = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'CONTACT_NOT_FOUND', message: 'Contact not found' });
    }

    const userId = getRequestUserId(req.user);
    const deleted = await KmsContact.findOneAndDelete({
      _id: id,
      ownerId: toObjectId(userId),
    }).lean();

    if (!deleted) {
      return sendKmsError(res, { statusCode: 404, code: 'CONTACT_NOT_FOUND', message: 'Contact not found' });
    }

    await recordKmsAudit({
      actorId: userId,
      action: 'CONTACT_DELETE',
      targetType: 'Contact',
      targetId: deleted._id,
      metadata: { name: deleted.name },
      req,
    });

    return sendKmsSuccess(res, { data: { deleted: true, _id: deleted._id } });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/kms/groups
 * Lists active KMS Groups owned by, joined by, or department-visible to the caller.
 */
export const listKmsGroups = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const { page, limit, skip } = getKmsPagination(req.query, 20, 100);
    const q = String(req.query.q || '').trim();

    const visibilityClauses = [{ ownerId: userObjId }, { members: userObjId }];
    if (req.user.departmentId) {
      visibilityClauses.push({ visibility: 'department', departmentId: req.user.departmentId });
    }

    const match = { isDeleted: false, $or: visibilityClauses };
    const textSearchOr = buildTextSearchOrClause(q, ['name', 'description']);
    if (textSearchOr) {
      match.$and = [textSearchOr];
    }

    const agg = await KmsGroup.aggregate([
      { $match: match },
      { $sort: { updatedAt: -1, _id: -1 } },
      buildFacetPaginationStage({
        skip,
        limit,
        itemStages: [
          buildSingleLookupStage({
            from: 'users',
            localField: 'members',
            as: 'memberDetails',
            project: { _id: 1, name: 1, email: 1, designation: 1 },
          }),
          {
            $addFields: {
              memberCount: { $size: { $ifNull: ['$members', []] } },
            },
          },
          { $project: { normalizedName: 0, __v: 0 } },
        ],
      }),
    ]);

    const { items, total } = extractPaginatedFacetResult(agg);
    return sendKmsPaginated(res, { items, total, page, limit });
  } catch (err) {
    return next(err);
  }
};

/**
 * POST /api/kms/groups
 */
export const createKmsGroup = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const {
      name,
      description = '',
      memberIds = [],
      visibility = 'private',
    } = req.body || {};

    const cleanName = String(name || '').trim();
    if (!cleanName) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Group name is required',
      });
    }

    if (!['private', 'department'].includes(visibility)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'visibility must be private or department',
      });
    }

    const normalizedMemberIds = normalizeObjectIdList(memberIds);
    let validMemberIds = [];
    if (normalizedMemberIds.length > 0) {
      const foundUsers = await User.find({
        _id: { $in: normalizedMemberIds },
        isActive: { $ne: false },
      })
        .select('_id')
        .lean();
      validMemberIds = foundUsers.map((u) => u._id);
    }

    const created = await KmsGroup.create({
      name: cleanName,
      normalizedName: cleanName.toLowerCase(),
      description: String(description).trim(),
      ownerId: userObjId,
      members: validMemberIds,
      visibility,
      departmentId: req.user.departmentId || null,
    });

    await recordKmsAudit({
      actorId: userId,
      action: 'GROUP_CREATE',
      targetType: 'Group',
      targetId: created._id,
      metadata: { name: cleanName, memberCount: validMemberIds.length },
      req,
    });

    return sendKmsSuccess(res, { statusCode: 201, data: created });
  } catch (err) {
    if (err?.code === 11000) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'DUPLICATE_GROUP_NAME',
        message: 'You already have a group with this name',
      });
    }
    return next(err);
  }
};

/**
 * PUT /api/kms/groups/:id
 * Unified update: rename/metadata, full member replace, or incremental addMemberIds / removeMemberIds.
 */
export const updateKmsGroup = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'GROUP_NOT_FOUND', message: 'Group not found' });
    }

    const group = await KmsGroup.findOne({ _id: id, isDeleted: false }).lean();
    if (!group) {
      return sendKmsError(res, { statusCode: 404, code: 'GROUP_NOT_FOUND', message: 'Group not found' });
    }

    const userId = getRequestUserId(req.user);
    if (String(group.ownerId) !== String(userId) && !isKmsAdmin(req.user)) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only the group owner or KMS Admin can update this group',
      });
    }

    const { name, description, visibility, memberIds, addMemberIds, removeMemberIds } = req.body || {};
    const $set = {};

    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) {
        return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Group name cannot be empty' });
      }
      $set.name = cleanName;
      $set.normalizedName = cleanName.toLowerCase();
    }
    if (description !== undefined) $set.description = String(description).trim();
    if (visibility !== undefined) {
      if (!['private', 'department'].includes(visibility)) {
        return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Invalid visibility value' });
      }
      $set.visibility = visibility;
    }

    if (memberIds !== undefined) {
      const parsed = normalizeObjectIdList(memberIds);
      const validUsers = parsed.length
        ? await User.find({ _id: { $in: parsed }, isActive: { $ne: false } }).select('_id').lean()
        : [];
      $set.members = validUsers.map((u) => u._id);
    } else if (addMemberIds !== undefined || removeMemberIds !== undefined) {
      const parsedAdd = normalizeObjectIdList(addMemberIds);
      const parsedRemove = normalizeObjectIdList(removeMemberIds);
      const validAdd = parsedAdd.length
        ? await User.find({ _id: { $in: parsedAdd }, isActive: { $ne: false } }).select('_id').lean()
        : [];

      if (validAdd.length > 0 || parsedRemove.length > 0) {
        const removeSet = new Set(parsedRemove.map(String));
        $set.members = Array.from(
          new Set([
            ...(group.members || []).map(String).filter((id) => !removeSet.has(id)),
            ...validAdd.map((u) => String(u._id)),
          ])
        );
      }
    }

    if (Object.keys($set).length === 0) {
      return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'No valid update fields provided' });
    }

    const updated = await KmsGroup.findOneAndUpdate(
      { _id: group._id, isDeleted: false },
      { $set },
      { new: true, runValidators: true }
    ).lean();

    await recordKmsAudit({
      actorId: userId,
      action: 'GROUP_UPDATE',
      targetType: 'Group',
      targetId: group._id,
      metadata: { updatedKeys: Object.keys($set), hasMemberDelta: Boolean(addMemberIds !== undefined || removeMemberIds !== undefined) },
      req,
    });

    return sendKmsSuccess(res, { data: updated });
  } catch (err) {
    if (err?.code === 11000) {
      return sendKmsError(res, {
        statusCode: 409,
        code: 'DUPLICATE_GROUP_NAME',
        message: 'You already have a group with this name',
      });
    }
    return next(err);
  }
};

/**
 * DELETE /api/kms/groups/:id
 */
export const deleteKmsGroup = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'GROUP_NOT_FOUND', message: 'Group not found' });
    }

    const group = await KmsGroup.findOne({ _id: id, isDeleted: false }).lean();
    if (!group) {
      return sendKmsError(res, { statusCode: 404, code: 'GROUP_NOT_FOUND', message: 'Group not found' });
    }

    const userId = getRequestUserId(req.user);
    if (String(group.ownerId) !== String(userId) && !isKmsAdmin(req.user)) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only the group owner or KMS Admin can delete this group',
      });
    }

    await Promise.all([
      KmsGroup.updateOne(
        { _id: group._id },
        { $set: { isDeleted: true, deletedAt: new Date(), deletedBy: userId } }
      ),
      KmsShare.deleteMany({ principalType: 'Group', principalId: group._id }),
    ]);

    await recordKmsAudit({
      actorId: userId,
      action: 'GROUP_DELETE',
      targetType: 'Group',
      targetId: group._id,
      metadata: { name: group.name },
      req,
    });

    return sendKmsSuccess(res, { data: { deleted: true, _id: group._id } });
  } catch (err) {
    return next(err);
  }
};

const resolveShareTarget = async ({ targetType, targetId, user }) => {
  if (!KMS_SHARE_TARGET_TYPES.includes(targetType)) {
    return {
      error: {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'targetType must be Document or Folder',
      },
    };
  }
  if (!targetId || !mongoose.Types.ObjectId.isValid(targetId)) {
    return {
      error: {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Valid targetId is required',
      },
    };
  }

  if (targetType === 'Folder') {
    const folder = await KmsFolder.findOne({ _id: targetId, isDeleted: false }).lean();
    if (!folder) {
      return { error: { statusCode: 404, code: 'FOLDER_NOT_FOUND', message: 'Folder not found' } };
    }
    const access = await evaluateFolderAccess(folder, user);
    return { target: folder, access };
  }

  const doc = await KmsDocument.findOne({ _id: targetId, isDeleted: false }).lean();
  if (!doc) {
    return { error: { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' } };
  }
  const access = await evaluateDocumentAccess(doc, user);
  return { target: doc, access };
};

/**
 * GET /api/kms/shares?targetType=Document|Folder&targetId=...
 * Lists Pattern B KmsShare entries on a Document or Folder with hydrated principal metadata.
 */
export const getKmsShares = async (req, res, next) => {
  try {
    const targetType = String(req.query.targetType || '').trim();
    const targetId = req.query.targetId;
    const { target, access, error } = await resolveShareTarget({
      targetType,
      targetId,
      user: req.user,
    });
    if (error) return sendKmsError(res, error);

    if (!access.view) {
      return sendKmsError(res, {
        statusCode: 404,
        code: targetType === 'Folder' ? 'FOLDER_NOT_FOUND' : 'DOCUMENT_NOT_FOUND',
        message: `${targetType} not found`,
      });
    }

    const shares = await KmsShare.find({ targetType, targetId: target._id })
      .sort({ createdAt: 1 })
      .lean();

    const userPrincipalIds = shares
      .filter((s) => s.principalType === 'User')
      .map((s) => s.principalId);
    const groupPrincipalIds = shares
      .filter((s) => s.principalType === 'Group')
      .map((s) => s.principalId);

    const [users, groups] = await Promise.all([
      userPrincipalIds.length
        ? User.find({ _id: { $in: userPrincipalIds } }).select('_id name email designation').lean()
        : [],
      groupPrincipalIds.length
        ? KmsGroup.find({ _id: { $in: groupPrincipalIds }, isDeleted: false })
            .select('_id name description members')
            .lean()
        : [],
    ]);

    const userMap = new Map(users.map((u) => [String(u._id), u]));
    const groupMap = new Map(groups.map((g) => [String(g._id), g]));

    const enriched = shares.map((s) => ({
      ...s,
      principal:
        s.principalType === 'User'
          ? userMap.get(String(s.principalId)) || null
          : groupMap.get(String(s.principalId)) || null,
    }));

    return sendKmsSuccess(res, { data: { shares: enriched } });
  } catch (err) {
    return next(err);
  }
};

/**
 * PUT /api/kms/shares
 * Upserts or replaces Pattern B KmsShare grants for User / Group principals on a Document or Folder.
 */
export const updateKmsShares = async (req, res, next) => {
  try {
    const targetType = String(req.body?.targetType || req.query.targetType || '').trim();
    const targetId = req.body?.targetId || req.query.targetId;
    const { target, access, error } = await resolveShareTarget({
      targetType,
      targetId,
      user: req.user,
    });
    if (error) return sendKmsError(res, error);

    if (!access.view) {
      return sendKmsError(res, {
        statusCode: 404,
        code: targetType === 'Folder' ? 'FOLDER_NOT_FOUND' : 'DOCUMENT_NOT_FOUND',
        message: `${targetType} not found`,
      });
    }

    const canManageShares =
      targetType === 'Folder'
        ? access.knowledgeManager || isKmsAdmin(req.user)
        : access.edit || access.knowledgeManager || isKmsAdmin(req.user);

    if (!canManageShares) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: `Insufficient permission to manage ${targetType.toLowerCase()} sharing`,
      });
    }

    const { shares, mode = 'merge' } = req.body || {};
    if (!Array.isArray(shares)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'shares must be an array of principal entries',
      });
    }

    const grantedBy = getRequestUserId(req.user);
    const bulkOps = [];

    const emailNotifyUserIds = new Set();
    const emailNotifyGroupIds = new Set();

    for (const entry of shares) {
      if (
        !entry?.principalId ||
        !mongoose.Types.ObjectId.isValid(entry.principalId) ||
        !KMS_SHARE_PRINCIPAL_TYPES.includes(entry.principalType)
      ) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'Each share entry requires valid principalType (User|Group) and principalId',
        });
      }

      const roles = {
        view: entry.roles?.view !== false,
        edit: Boolean(entry.roles?.edit),
        review: Boolean(entry.roles?.review),
        knowledgeManager: Boolean(entry.roles?.knowledgeManager),
      };
      const notify = {
        sms: Boolean(entry.notify?.sms),
        email: Boolean(entry.notify?.email),
      };
      if (notify.email) {
        (entry.principalType === 'User' ? emailNotifyUserIds : emailNotifyGroupIds).add(
          String(entry.principalId)
        );
      }

      bulkOps.push({
        updateOne: {
          filter: {
            targetType,
            targetId: target._id,
            principalType: entry.principalType,
            principalId: new mongoose.Types.ObjectId(entry.principalId),
          },
          update: {
            $set: {
              roles,
              notify,
              inheritPermissions:
                entry.inheritPermissions !== undefined ? Boolean(entry.inheritPermissions) : true,
              grantedBy,
            },
          },
          upsert: true,
        },
      });
    }

    // Verify all target User and Group principals actually exist before writing shares
    const userPrincipalIds = [
      ...new Set(shares.filter((s) => s.principalType === 'User').map((s) => String(s.principalId))),
    ];
    const groupPrincipalIds = [
      ...new Set(shares.filter((s) => s.principalType === 'Group').map((s) => String(s.principalId))),
    ];

    const [existingUsers, existingGroups] = await Promise.all([
      userPrincipalIds.length
        ? User.find({ _id: { $in: userPrincipalIds }, isActive: { $ne: false } }).select('_id email').lean()
        : [],
      groupPrincipalIds.length
        ? KmsGroup.find({ _id: { $in: groupPrincipalIds }, isDeleted: false }).select('_id').lean()
        : [],
    ]);

    const foundUserSet = new Set(existingUsers.map((u) => String(u._id)));
    const missingUsers = userPrincipalIds.filter((uid) => !foundUserSet.has(uid));
    if (missingUsers.length > 0) {
      return sendKmsError(res, {
        statusCode: 404,
        code: 'PRINCIPAL_NOT_FOUND',
        message: `Target user(s) not found or inactive: ${missingUsers.join(', ')}`,
      });
    }

    const foundGroupSet = new Set(existingGroups.map((g) => String(g._id)));
    const missingGroups = groupPrincipalIds.filter((gid) => !foundGroupSet.has(gid));
    if (missingGroups.length > 0) {
      return sendKmsError(res, {
        statusCode: 404,
        code: 'PRINCIPAL_NOT_FOUND',
        message: `Target group(s) not found: ${missingGroups.join(', ')}`,
      });
    }

    if (mode === 'replace') {
      await KmsShare.deleteMany({ targetType, targetId: target._id });
    }
    if (bulkOps.length > 0) {
      await KmsShare.bulkWrite(bulkOps);
    }

    if (emailNotifyUserIds.size > 0 || emailNotifyGroupIds.size > 0) {
      const groupEmailAgg = emailNotifyGroupIds.size
        ? await KmsGroup.aggregate([
            {
              $match: {
                _id: { $in: [...emailNotifyGroupIds].map((id) => new mongoose.Types.ObjectId(id)) },
                isDeleted: false,
              },
            },
            {
              $lookup: {
                from: 'users',
                localField: 'members',
                foreignField: '_id',
                as: 'memberDocs',
                pipeline: [
                  { $match: { isActive: { $ne: false }, email: { $exists: true, $ne: '' } } },
                  { $project: { _id: 0, email: 1 } },
                ],
              },
            },
            { $unwind: '$memberDocs' },
            { $group: { _id: null, emails: { $addToSet: '$memberDocs.email' } } },
          ])
        : [];

      const recipientEmails = [
        ...new Set([
          ...existingUsers.map((u) => (emailNotifyUserIds.has(String(u._id)) ? u.email : null)),
          ...(groupEmailAgg[0]?.emails || []),
        ].filter(Boolean)),
      ];

      if (recipientEmails.length > 0) {
        const targetLabel = target.title || target.name || targetType;
        const sharedBy = req.user?.name || req.user?.email || 'KMS User';
        const repository = target.scope === 'personal' ? 'My Docs' : 'Central Repository';
        const sampleRoles = shares.find((s) => s.notify?.email)?.roles || {};
        const permissions =
          ['view', 'edit', 'review', 'knowledgeManager']
            .filter((k) => sampleRoles[k])
            .map((k) => (k === 'knowledgeManager' ? 'Knowledge Manager' : k[0].toUpperCase() + k.slice(1)))
            .join(', ') || 'View';

        sendKmsShareEmail({
          to: recipientEmails,
          targetType,
          targetTitle: targetLabel,
          permissions,
          repository,
          sharedBy,
        }).catch(() => {});
      }
    }

    const updatedShares = await KmsShare.find({ targetType, targetId: target._id }).lean();

    await recordKmsAudit({
      actorId: grantedBy,
      action: 'PermissionChange',
      targetType,
      targetId: target._id,
      metadata: { mode, shareCount: updatedShares.length },
      req,
    });

    return sendKmsSuccess(res, { data: { shares: updatedShares } });
  } catch (err) {
    return next(err);
  }
};

/**
 * DELETE /api/kms/shares?targetType=Document|Folder&targetId=...
 * Caller Quits a shared item (no principalId), OR owner/KM revokes ?principalId=...&principalType=User|Group.
 */
export const removeOrQuitKmsShare = async (req, res, next) => {
  try {
    const targetType = String(req.query.targetType || req.body?.targetType || '').trim();
    const targetId = req.query.targetId || req.body?.targetId;
    const { target, access, error } = await resolveShareTarget({
      targetType,
      targetId,
      user: req.user,
    });
    if (error) return sendKmsError(res, error);

    const userId = String(getRequestUserId(req.user));
    const targetPrincipalId = String(req.query.principalId || req.body?.principalId || userId);
    const targetPrincipalType = String(req.query.principalType || req.body?.principalType || 'User');

    if (
      !mongoose.Types.ObjectId.isValid(targetPrincipalId) ||
      !KMS_SHARE_PRINCIPAL_TYPES.includes(targetPrincipalType)
    ) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Invalid principalId or principalType',
      });
    }

    const isSelfQuit = targetPrincipalType === 'User' && targetPrincipalId === userId;

    if (isSelfQuit) {
      if (String(target.createdBy) === userId || (target.ownerId && String(target.ownerId) === userId)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'CANNOT_QUIT_OWN_ITEM',
          message: `Creator cannot quit their own ${targetType.toLowerCase()}`,
        });
      }

      const removed = await KmsShare.findOneAndDelete({
        targetType,
        targetId: target._id,
        principalType: 'User',
        principalId: toObjectId(userId),
      }).lean();

      if (!removed) {
        return sendKmsError(res, {
          statusCode: 404,
          code: 'SHARE_NOT_FOUND',
          message: 'Direct share entry not found for caller',
        });
      }

      await recordKmsAudit({
        actorId: userId,
        action: 'SHARE_QUIT',
        targetType,
        targetId: target._id,
        metadata: { principalId: userId },
        req,
      });

      return sendKmsSuccess(res, { data: { quit: true, targetType, targetId: target._id } });
    }

    if (!access.view) {
      return sendKmsError(res, {
        statusCode: 404,
        code: targetType === 'Folder' ? 'FOLDER_NOT_FOUND' : 'DOCUMENT_NOT_FOUND',
        message: `${targetType} not found`,
      });
    }
    const canRevoke =
      targetType === 'Folder'
        ? access.knowledgeManager || isKmsAdmin(req.user)
        : access.edit || access.knowledgeManager || isKmsAdmin(req.user);

    if (!canRevoke) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Insufficient permission to revoke shares',
      });
    }

    const revoked = await KmsShare.findOneAndDelete({
      targetType,
      targetId: target._id,
      principalType: targetPrincipalType,
      principalId: toObjectId(targetPrincipalId),
    }).lean();

    if (!revoked) {
      return sendKmsError(res, { statusCode: 404, code: 'SHARE_NOT_FOUND', message: 'Share entry not found' });
    }

    await recordKmsAudit({
      actorId: userId,
      action: 'SHARE_REVOKE',
      targetType,
      targetId: target._id,
      metadata: { principalType: targetPrincipalType, principalId: targetPrincipalId },
      req,
    });

    return sendKmsSuccess(res, { data: { revoked: true, principalId: targetPrincipalId } });
  } catch (err) {
    return next(err);
  }
};

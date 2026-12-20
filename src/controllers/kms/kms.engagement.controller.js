import mongoose from 'mongoose';
import { KmsSubscription } from '../../models/kms/kms.subscription.model.js';
import { KmsFavorite } from '../../models/kms/kms.favorite.model.js';
import { KmsComment } from '../../models/kms/kms.comment.model.js';
import { KmsDocument } from '../../models/kms/kms.document.model.js';
import { KmsFolder } from '../../models/kms/kms.folder.model.js';
import { KmsAuditLog } from '../../models/kms/kms.audit.log.model.js';
import { Notification } from '../../models/notifications/notification.model.js';
import { NotificationDelete } from '../../models/notifications/notification.delete.model.js';
import {
  getKmsPagination,
  sendKmsSuccess,
  sendKmsPaginated,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import {
  getRequestUserId,
  toObjectId,
  parseObjectId,
  parseDateRange,
  buildSingleLookupStage,
  buildFacetPaginationStage,
  extractPaginatedFacetResult,
} from '../../utils/kms/kms.query.util.js';
import {
  isKmsAdmin,
  evaluateDocumentAccess,
  evaluateFolderAccess,
  resolveUserShareTargets,
  buildDocumentAclMatch,
} from '../../services/kms/kms.acl.service.js';
import { recordKmsAudit } from '../../services/kms/kms.audit.service.js';
import { dispatchKmsSubscriptionAlerts } from '../../services/kms/kms.notification.service.js';

// Identity & ObjectId helpers imported from ../utils/kms.query.util.js

const verifyTargetViewAccess = async (targetType, targetId, user) => {
  if (!['Document', 'Folder'].includes(targetType)) {
    return { error: { statusCode: 400, code: 'VALIDATION_ERROR', message: 'targetType must be Document or Folder' } };
  }
  if (!targetId || !mongoose.Types.ObjectId.isValid(targetId)) {
    return { error: { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Valid targetId is required' } };
  }

  if (targetType === 'Document') {
    const doc = await KmsDocument.findOne({ _id: targetId, isDeleted: false }).lean();
    if (!doc) return { error: { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' } };
    const access = await evaluateDocumentAccess(doc, user);
    if (!access.view) {
      return { error: { statusCode: 404, code: 'DOCUMENT_NOT_FOUND', message: 'Document not found' } };
    }
    return { target: doc };
  }

  const folder = await KmsFolder.findOne({ _id: targetId, isDeleted: false }).lean();
  if (!folder) return { error: { statusCode: 404, code: 'FOLDER_NOT_FOUND', message: 'Folder not found' } };
  const access = await evaluateFolderAccess(folder, user);
  if (!access.view) {
    return { error: { statusCode: 404, code: 'FOLDER_NOT_FOUND', message: 'Folder not found' } };
  }
  return { target: folder };
};

const hydrateTargets = async (entries = []) => {
  const docIds = entries.filter((e) => e.targetType === 'Document').map((e) => e.targetId);
  const folderIds = entries.filter((e) => e.targetType === 'Folder').map((e) => e.targetId);

  const [docs, folders] = await Promise.all([
    docIds.length
      ? KmsDocument.find({ _id: { $in: docIds }, isDeleted: false })
          .select('_id title type status referenceNo preview collectionId updatedAt')
          .lean()
      : [],
    folderIds.length
      ? KmsFolder.find({ _id: { $in: folderIds }, isDeleted: false })
          .select('_id name slug path repositoryType status updatedAt')
          .lean()
      : [],
  ]);

  const docMap = new Map(docs.map((d) => [String(d._id), d]));
  const folderMap = new Map(folders.map((f) => [String(f._id), f]));

  return entries
    .map((entry) => {
      const target =
        entry.targetType === 'Document'
          ? docMap.get(String(entry.targetId)) || null
          : folderMap.get(String(entry.targetId)) || null;
      return target ? { ...entry, target } : null;
    })
    .filter(Boolean);
};

// ==========================================
// 1. UNIFIED BOOKMARKS: SUBSCRIPTIONS & FAVORITES (3 Endpoints)
// ==========================================

export const listKmsBookmarks = async (req, res, next) => {
  try {
    const userObjId = toObjectId(getRequestUserId(req.user));
    const kind = String(req.query.kind || 'all').toLowerCase();
    if (!['all', 'subscription', 'favorite'].includes(kind)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'kind must be one of: all, subscription, favorite',
      });
    }

    const { page, limit, skip } = getKmsPagination(req.query, 20, 100);
    const targetTypeFilter =
      req.query.targetType && ['Document', 'Folder'].includes(req.query.targetType)
        ? { targetType: req.query.targetType }
        : {};

    if (kind === 'subscription') {
      const filter = { userId: userObjId, isActive: true, ...targetTypeFilter };
      const [rows, total] = await Promise.all([
        KmsSubscription.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        KmsSubscription.countDocuments(filter),
      ]);
      const items = (await hydrateTargets(rows)).map((r) => ({ ...r, kind: 'subscription' }));
      return sendKmsPaginated(res, { items, total, page, limit });
    }

    if (kind === 'favorite') {
      const filter = { userId: userObjId, ...targetTypeFilter };
      const [rows, total] = await Promise.all([
        KmsFavorite.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
        KmsFavorite.countDocuments(filter),
      ]);
      const items = (await hydrateTargets(rows)).map((r) => ({ ...r, kind: 'favorite' }));
      return sendKmsPaginated(res, { items, total, page, limit });
    }

    const subFilter = { userId: userObjId, isActive: true, ...targetTypeFilter };
    const favFilter = { userId: userObjId, ...targetTypeFilter };
    const [subRows, favRows] = await Promise.all([
      KmsSubscription.find(subFilter).sort({ createdAt: -1 }).limit(limit).lean(),
      KmsFavorite.find(favFilter).sort({ createdAt: -1 }).limit(limit).lean(),
    ]);
    const [subscriptions, favorites] = await Promise.all([
      hydrateTargets(subRows),
      hydrateTargets(favRows),
    ]);

    return sendKmsSuccess(res, {
      data: {
        subscriptions: subscriptions.map((r) => ({ ...r, kind: 'subscription' })),
        favorites: favorites.map((r) => ({ ...r, kind: 'favorite' })),
      },
    });
  } catch (err) {
    return next(err);
  }
};

export const upsertKmsBookmark = async (req, res, next) => {
  try {
    const {
      kind = 'favorite',
      targetType,
      targetId,
      notifyEmail = true,
      notifySms = false,
      notifyInApp = true,
    } = req.body || {};

    if (!['subscription', 'favorite'].includes(kind)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'kind must be subscription or favorite',
      });
    }

    const { error } = await verifyTargetViewAccess(targetType, targetId, req.user);
    if (error) return sendKmsError(res, error);

    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const targetObjId = toObjectId(targetId);

    if (kind === 'subscription') {
      const subscription = await KmsSubscription.findOneAndUpdate(
        { userId: userObjId, targetType, targetId: targetObjId },
        {
          $set: {
            notifyEmail: Boolean(notifyEmail),
            notifySms: Boolean(notifySms),
            notifyInApp: Boolean(notifyInApp),
            isActive: true,
          },
        },
        { upsert: true, new: true, runValidators: true }
      ).lean();

      await recordKmsAudit({
        actorId: userId,
        action: 'SUBSCRIPTION_UPSERT',
        targetType,
        targetId,
        metadata: { notifyEmail, notifySms, notifyInApp },
        req,
      });

      return sendKmsSuccess(res, { statusCode: 201, data: { ...subscription, kind: 'subscription' } });
    }

    const fav = await KmsFavorite.findOneAndUpdate(
      { userId: userObjId, targetType, targetId: targetObjId },
      { $setOnInsert: { userId: userObjId, targetType, targetId: targetObjId } },
      { upsert: true, new: true }
    ).lean();

    return sendKmsSuccess(res, { statusCode: 201, data: { ...fav, kind: 'favorite' } });
  } catch (err) {
    return next(err);
  }
};

export const deleteKmsBookmark = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return sendKmsError(res, { statusCode: 404, code: 'BOOKMARK_NOT_FOUND', message: 'Bookmark not found' });
    }

    const kind = String(req.query.kind || 'all').toLowerCase();
    if (!['all', 'subscription', 'favorite'].includes(kind)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'kind must be all, subscription, or favorite',
      });
    }

    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const objId = toObjectId(id);
    const filter = { userId: userObjId, $or: [{ _id: objId }, { targetId: objId }] };

    let removedSub = null;
    let removedFav = null;

    if (kind === 'subscription' || kind === 'all') {
      removedSub = await KmsSubscription.findOneAndDelete(filter).lean();
    }
    if ((kind === 'favorite' || kind === 'all') && (!removedSub || kind === 'favorite')) {
      removedFav = await KmsFavorite.findOneAndDelete(filter).lean();
    }

    if (!removedSub && !removedFav) {
      return sendKmsError(res, { statusCode: 404, code: 'BOOKMARK_NOT_FOUND', message: 'Bookmark not found' });
    }

    if (removedSub) {
      await recordKmsAudit({
        actorId: userId,
        action: 'SUBSCRIPTION_DELETE',
        targetType: removedSub.targetType,
        targetId: removedSub.targetId,
        req,
      });
    }

    const removed = removedSub || removedFav;
    return sendKmsSuccess(res, {
      data: {
        removed: true,
        kind: removedSub ? 'subscription' : 'favorite',
        _id: removed._id,
      },
    });
  } catch (err) {
    return next(err);
  }
};

// ==========================================
// 2. THREADED COMMENTS (Writes)
// ==========================================

export const createKmsDocumentComment = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { target: doc, error } = await verifyTargetViewAccess('Document', id, req.user);
    if (error) return sendKmsError(res, error);

    const { body, parentCommentId = null } = req.body || {};
    const cleanBody = String(body || '').trim();
    if (!cleanBody) {
      return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Comment body is required' });
    }

    let resolvedParentId = null;
    if (parentCommentId) {
      if (!mongoose.Types.ObjectId.isValid(parentCommentId)) {
        return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Invalid parentCommentId' });
      }
      const parent = await KmsComment.findOne({
        _id: parentCommentId,
        documentId: doc._id,
        isDeleted: false,
      }).lean();
      if (!parent) {
        return sendKmsError(res, { statusCode: 404, code: 'COMMENT_NOT_FOUND', message: 'Parent comment not found' });
      }
      resolvedParentId = parent._id;
    }

    const userId = getRequestUserId(req.user);
    const created = await KmsComment.create({
      documentId: doc._id,
      authorId: toObjectId(userId),
      parentCommentId: resolvedParentId,
      body: cleanBody,
    });

    await Promise.all([
      recordKmsAudit({
        actorId: userId,
        action: 'COMMENT_ADD',
        targetType: 'Document',
        targetId: doc._id,
        metadata: { commentId: created._id, isReply: Boolean(resolvedParentId) },
        req,
      }),
      dispatchKmsSubscriptionAlerts({
        document: doc,
        action: 'COMMENTED',
        actorId: userId,
        message: `New comment on '${doc.title}'`,
      }),
    ]);

    return sendKmsSuccess(res, { statusCode: 201, data: created });
  } catch (err) {
    return next(err);
  }
};

export const updateOrDeleteKmsDocumentComment = async (req, res, next) => {
  try {
    const { id, commentId } = req.params;
    const { error } = await verifyTargetViewAccess('Document', id, req.user);
    if (error) return sendKmsError(res, error);

    if (!mongoose.Types.ObjectId.isValid(commentId)) {
      return sendKmsError(res, { statusCode: 404, code: 'COMMENT_NOT_FOUND', message: 'Comment not found' });
    }

    const comment = await KmsComment.findOne({
      _id: commentId,
      documentId: toObjectId(id),
      isDeleted: false,
    }).lean();
    if (!comment) {
      return sendKmsError(res, { statusCode: 404, code: 'COMMENT_NOT_FOUND', message: 'Comment not found' });
    }

    const userId = getRequestUserId(req.user);
    const isAuthor = String(comment.authorId) === String(userId);
    const { body, isDeleted } = req.body || {};

    if (isDeleted === true || isDeleted === 'true') {
      if (!isAuthor && !isKmsAdmin(req.user)) {
        return sendKmsError(res, {
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'Only comment author or KMS Admin can delete this comment',
        });
      }
      const deleted = await KmsComment.findOneAndUpdate(
        { _id: comment._id, isDeleted: false },
        { $set: { isDeleted: true, deletedAt: new Date(), deletedBy: toObjectId(userId) } },
        { new: true }
      ).lean();

      await recordKmsAudit({
        actorId: userId,
        action: 'COMMENT_DELETE',
        targetType: 'Document',
        targetId: id,
        metadata: { commentId: comment._id },
        req,
      });

      return sendKmsSuccess(res, { data: deleted });
    }

    if (!isAuthor) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'Only the comment author can edit this comment',
      });
    }

    const cleanBody = String(body || '').trim();
    if (!cleanBody) {
      return sendKmsError(res, { statusCode: 400, code: 'VALIDATION_ERROR', message: 'Comment body is required' });
    }

    const updated = await KmsComment.findOneAndUpdate(
      { _id: comment._id, isDeleted: false },
      { $set: { body: cleanBody, isEdited: true } },
      { new: true }
    ).lean();

    return sendKmsSuccess(res, { data: updated });
  } catch (err) {
    return next(err);
  }
};

// ==========================================
// 3. UNIFIED ANALYTICS: DASHBOARD, AUDIT LOGS & MIS (1 Endpoint)
// ==========================================

const getKmsDashboardStats = async (req, res, next) => {
  try {
    const userId = getRequestUserId(req.user);
    const userObjId = toObjectId(userId);
    const admin = isKmsAdmin(req.user);
    const shareTargets = admin ? { sharedDocIds: [], sharedFolderIds: [] } : await resolveUserShareTargets(userId);
    const aclMatch = buildDocumentAclMatch(req.user, shareTargets);
    const since14d = new Date(Date.now() - 14 * 86400000);

    const baseMatch = aclMatch
      ? { $and: [{ isDeleted: false }, aclMatch] }
      : { isDeleted: false };

    const [docAgg, subscriptionsCount, favoritesCount, unreadNotifs] = await Promise.all([
      KmsDocument.aggregate([
        { $match: baseMatch },
        {
          $facet: {
            recentArrivals: [
              { $match: { createdAt: { $gte: since14d } } },
              { $sort: { createdAt: -1 } },
              { $limit: 5 },
              { $project: { _id: 1, title: 1, type: 1, status: 1, createdAt: 1, preview: 1 } },
            ],
            submitted: [
              { $match: { createdBy: userObjId, repositoryType: 'central' } },
              { $count: 'count' },
            ],
            published: [
              { $match: { repositoryType: 'central', status: 'Published' } },
              { $sort: { publishedAt: -1, updatedAt: -1 } },
              { $limit: 5 },
              { $project: { _id: 1, title: 1, type: 1, publishedAt: 1, isVisibleInNoticeBoard: 1 } },
            ],
            publishedCount: [
              { $match: { repositoryType: 'central', status: 'Published' } },
              { $count: 'count' },
            ],
            noticeBoardCount: [
              { $match: { repositoryType: 'central', status: 'Published', isVisibleInNoticeBoard: true } },
              { $count: 'count' },
            ],
          },
        },
      ]),
      KmsSubscription.countDocuments({ userId: userObjId, isActive: true }),
      KmsFavorite.countDocuments({ userId: userObjId }),
      NotificationDelete.distinct('notificationId', { userId: userObjId }).then((deletedIds) =>
        Notification.countDocuments({
          module: 'kms',
          status: 'active',
          ...(deletedIds.length > 0 ? { _id: { $nin: deletedIds } } : {}),
          $or: [{ broadcast: 'global' }, { targetUser: userObjId }],
        })
      ),
    ]);

    const facet = docAgg?.[0] || {};
    return sendKmsSuccess(res, {
      data: {
        recentArrivals: facet.recentArrivals || [],
        submittedCount: facet.submitted?.[0]?.count || 0,
        published: facet.published || [],
        publishedCount: facet.publishedCount?.[0]?.count || 0,
        noticeBoardCount: facet.noticeBoardCount?.[0]?.count || 0,
        subscriptionsCount,
        favoritesCount,
        notificationsCount: unreadNotifs,
      },
    });
  } catch (err) {
    return next(err);
  }
};

const listKmsAuditLogs = async (req, res, next) => {
  try {
    if (!isKmsAdmin(req.user) && !req.user?.permissions?.canViewKmsAudit) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to view KMS audit logs',
      });
    }

    const { page, limit, skip } = getKmsPagination(req.query, 20, 100);
    const { action, entityType, entityId, userId, from, to } = req.query;
    const match = {};

    if (action) match.action = String(action).trim();
    if (entityType) match.entityType = String(entityType).trim();
    const entityObjId = parseObjectId(entityId);
    if (entityObjId) match.entityId = entityObjId;
    const userObjId = parseObjectId(userId);
    if (userObjId) match.userId = userObjId;
    const timestampRange = parseDateRange(from, to);
    if (timestampRange) match.timestamp = timestampRange;

    const agg = await KmsAuditLog.aggregate([
      { $match: match },
      { $sort: { timestamp: -1, _id: -1 } },
      buildFacetPaginationStage({
        skip,
        limit,
        itemStages: [
          buildSingleLookupStage({
            from: 'users',
            localField: 'userId',
            as: 'actor',
            project: { _id: 1, name: 1, email: 1, role: 1 },
          }),
          { $addFields: { actor: { $arrayElemAt: ['$actor', 0] } } },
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

const getKmsMisReport = async (req, res, next) => {
  try {
    if (!isKmsAdmin(req.user) && !req.user?.permissions?.canViewKmsAudit) {
      return sendKmsError(res, {
        statusCode: 403,
        code: 'FORBIDDEN',
        message: 'You do not have permission to view KMS MIS reports',
      });
    }

    const format = String(req.query.format || 'json').toLowerCase();
    const match = { isDeleted: false };
    if (req.query.repositoryType && ['central', 'personal'].includes(req.query.repositoryType)) {
      match.repositoryType = req.query.repositoryType;
    }

    const [agg] = await KmsDocument.aggregate([
      { $match: match },
      {
        $facet: {
          summary: [
            {
              $group: {
                _id: null,
                totalDocuments: { $sum: 1 },
                totalViews: { $sum: { $ifNull: ['$viewCount', 0] } },
                totalDownloads: { $sum: { $ifNull: ['$downloadCount', 0] } },
              },
            },
            { $project: { _id: 0 } },
          ],
          byType: [
            { $group: { _id: '$type', count: { $sum: 1 }, views: { $sum: { $ifNull: ['$viewCount', 0] } } } },
            { $project: { _id: 0, type: '$_id', count: 1, views: 1 } },
            { $sort: { count: -1 } },
          ],
          byStatus: [
            { $group: { _id: '$status', count: { $sum: 1 } } },
            { $project: { _id: 0, status: '$_id', count: 1 } },
            { $sort: { count: -1 } },
          ],
          byRepository: [
            { $group: { _id: '$repositoryType', count: { $sum: 1 } } },
            { $project: { _id: 0, repositoryType: '$_id', count: 1 } },
          ],
          topViewed: [
            { $sort: { viewCount: -1 } },
            { $limit: 5 },
            { $project: { _id: 1, title: 1, type: 1, viewCount: 1, downloadCount: 1 } },
          ],
          topDownloaded: [
            { $sort: { downloadCount: -1 } },
            { $limit: 5 },
            { $project: { _id: 1, title: 1, type: 1, viewCount: 1, downloadCount: 1 } },
          ],
        },
      },
    ]);

    const report = {
      summary: agg?.summary?.[0] || { totalDocuments: 0, totalViews: 0, totalDownloads: 0 },
      byType: agg?.byType || [],
      byStatus: agg?.byStatus || [],
      byRepository: agg?.byRepository || [],
      topViewed: agg?.topViewed || [],
      topDownloaded: agg?.topDownloaded || [],
    };

    if (format === 'csv') {
      const lines = ['Section,Key,Count,Extra'];
      lines.push(`Summary,TotalDocuments,${report.summary.totalDocuments},TotalViews:${report.summary.totalViews}|TotalDownloads:${report.summary.totalDownloads}`);
      for (const row of report.byType) lines.push(`ByType,"${String(row.type || '').replace(/"/g, '""')}",${row.count},Views:${row.views}`);
      for (const row of report.byStatus) lines.push(`ByStatus,"${String(row.status || '').replace(/"/g, '""')}",${row.count},`);
      for (const row of report.byRepository) lines.push(`ByRepository,"${String(row.repositoryType || '').replace(/"/g, '""')}",${row.count},`);

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="kms-mis-report.csv"');
      return res.status(200).send(lines.join('\n'));
    }

    return sendKmsSuccess(res, { data: report });
  } catch (err) {
    return next(err);
  }
};

const ANALYTICS_HANDLERS = {
  dashboard: getKmsDashboardStats,
  mis: getKmsMisReport,
  audit: listKmsAuditLogs,
};

/**
 * GET /api/kms/analytics?view=dashboard|mis|audit&format=json|csv
 * Unified endpoint for Home Dashboard stats, MIS reports (JSON/CSV), and global immutable Audit Logs.
 */
export const getKmsAnalytics = (req, res, next) => {
  const view = String(req.query.view || 'dashboard').toLowerCase();
  const handler = ANALYTICS_HANDLERS[view];
  if (!handler) {
    return sendKmsError(res, {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: 'view must be one of: dashboard, mis, audit',
    });
  }
  return handler(req, res, next);
};

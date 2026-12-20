import mongoose from 'mongoose';
import { KmsSubscription } from '../../models/kms/kms.subscription.model.js';
import { Notification } from '../../models/notifications/notification.model.js';
import { User } from '../../models/users/user.model.js';
import { evaluateDocumentAccess } from './kms.acl.service.js';

/**
 * Dispatches in-app KMS notifications to subscribers of a document or its parent folder,
 * skipping soft-deleted documents and users who no longer have view access.
 */
export const dispatchKmsSubscriptionAlerts = async ({
  document,
  action = 'UPDATED',
  actorId,
  message = '',
}) => {
  if (!document || document.isDeleted) return 0;
  if (mongoose.connection.readyState !== 1 && process.env.KMS_ENABLE_ALERTS !== 'true') {
    return 0;
  }

  const targetFilters = [{ targetType: 'Document', targetId: document._id }];
  if (document.collectionId) {
    targetFilters.push({ targetType: 'Folder', targetId: document.collectionId });
  }

  const subs = await KmsSubscription.find({
    isActive: true,
    notifyInApp: true,
    $or: targetFilters,
  })
    .select('userId')
    .lean();

  if (!subs || subs.length === 0) return 0;

  const actorStr = actorId ? String(actorId) : '';
  const uniqueUserIds = [
    ...new Set(subs.map((s) => String(s.userId)).filter((uid) => uid && uid !== actorStr)),
  ];
  if (uniqueUserIds.length === 0) return 0;

  const subscriberUsers = await User.find({
    _id: { $in: uniqueUserIds },
    isActive: { $ne: false },
  })
    .select('_id role departmentId permissions isActive')
    .lean();

  const notificationsToInsert = [];
  for (const subUser of subscriberUsers) {
    const access = await evaluateDocumentAccess(document, subUser);
    if (!access.view) continue;

    notificationsToInsert.push({
      title: `KMS ${action}: ${document.title}`.slice(0, 200),
      message: message || `Document '${document.title}' was ${action.toLowerCase()}.`,
      classification: 'System Notice',
      priority: 'routine',
      broadcast: 'specific_user',
      createdBy: actorId || subUser._id,
      targetUser: subUser._id,
      module: 'kms',
      kmsEntityType: 'Document',
      kmsEntityId: document._id,
      kmsAction: action,
    });
  }

  if (notificationsToInsert.length > 0) {
    await Notification.insertMany(notificationsToInsert);
  }
  return notificationsToInsert.length;
};

import mongoose from 'mongoose';
import { kmsSchemaOptions } from './kms.schemas.js';

const { Schema } = mongoose;

export const KMS_SHARE_TARGET_TYPES = ['Document', 'Folder'];
export const KMS_SHARE_PRINCIPAL_TYPES = ['User', 'Group'];

const kmsShareSchema = new Schema(
  {
    targetType: {
      type: String,
      enum: KMS_SHARE_TARGET_TYPES,
      required: true,
    },
    targetId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    principalType: {
      type: String,
      enum: KMS_SHARE_PRINCIPAL_TYPES,
      required: true,
    },
    principalId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    roles: {
      view: { type: Boolean, default: true },
      edit: { type: Boolean, default: false },
      review: { type: Boolean, default: false },
      knowledgeManager: { type: Boolean, default: false },
    },
    notify: {
      sms: { type: Boolean, default: false },
      email: { type: Boolean, default: false },
    },
    inheritPermissions: {
      type: Boolean,
      default: true,
    },
    grantedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  kmsSchemaOptions
);

kmsShareSchema.index(
  { targetType: 1, targetId: 1, principalType: 1, principalId: 1 },
  { unique: true }
);
kmsShareSchema.index({ principalType: 1, principalId: 1, targetType: 1 });

export const KmsShare = mongoose.model('KmsShare', kmsShareSchema);
export default KmsShare;

import mongoose from 'mongoose';
import { kmsSchemaOptions } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsSubscriptionSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    targetType: {
      type: String,
      enum: ['Document', 'Folder'],
      required: true,
    },
    targetId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
    notifyEmail: { type: Boolean, default: true },
    notifySms: { type: Boolean, default: false },
    notifyInApp: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
  },
  kmsSchemaOptions
);

kmsSubscriptionSchema.index({ userId: 1, targetType: 1, targetId: 1 }, { unique: true });
kmsSubscriptionSchema.index({ targetType: 1, targetId: 1, isActive: 1 });

export const KmsSubscription = mongoose.model('KmsSubscription', kmsSubscriptionSchema);
export default KmsSubscription;

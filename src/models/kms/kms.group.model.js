import mongoose from 'mongoose';
import { kmsSchemaOptions, softDeleteFields } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsGroupSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Group name is required'],
      trim: true,
    },
    normalizedName: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: '',
    },
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    members: [
      {
        type: Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    visibility: {
      type: String,
      enum: ['private', 'department'],
      default: 'private',
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
    },
    ...softDeleteFields,
  },
  kmsSchemaOptions
);

kmsGroupSchema.index(
  { ownerId: 1, normalizedName: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } }
);
kmsGroupSchema.index({ members: 1, isDeleted: 1 });

export const KmsGroup = mongoose.model('KmsGroup', kmsGroupSchema);
export default KmsGroup;

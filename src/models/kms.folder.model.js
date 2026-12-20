import mongoose from 'mongoose';
import {
  KMS_REPOSITORY_TYPES,
  softDeleteFields,
  kmsSchemaOptions,
} from './kms.schemas.js';

const { Schema } = mongoose;

export const KMS_FOLDER_STATUSES = ['Private', 'Pending', 'Visible', 'Published'];

const kmsFolderSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'Folder title/name is required'],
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
      required: [true, 'Folder description is required'],
      trim: true,
    },
    repositoryType: {
      type: String,
      enum: KMS_REPOSITORY_TYPES,
      required: true,
    },
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    parentFolderId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsFolder',
      default: null,
    },
    ancestors: [
      {
        type: Schema.Types.ObjectId,
        ref: 'KmsFolder',
      },
    ],
    path: {
      type: String,
      required: true,
      trim: true,
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
    },
    status: {
      type: String,
      enum: KMS_FOLDER_STATUSES,
      default: 'Private',
      index: true,
    },
    inheritParentPermissions: {
      type: Boolean,
      default: true,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    ...softDeleteFields,
  },
  kmsSchemaOptions
);

kmsFolderSchema.virtual('title').get(function () {
  return this.name;
});

kmsFolderSchema.index(
  { parentFolderId: 1, normalizedName: 1, repositoryType: 1, ownerId: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } }
);
kmsFolderSchema.index({ ancestors: 1 });
kmsFolderSchema.index({ path: 1 });
kmsFolderSchema.index({ repositoryType: 1, departmentId: 1, isDeleted: 1 });
kmsFolderSchema.index({ repositoryType: 1, ownerId: 1, isDeleted: 1 });

export const KmsFolder = mongoose.model('KmsFolder', kmsFolderSchema);
export default KmsFolder;

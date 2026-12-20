import mongoose from 'mongoose';
import {
  KMS_DOCUMENT_STATUSES,
  KMS_SECURITY_CLASSIFICATIONS,
  KMS_REPOSITORY_TYPES,
  previewSchema,
  softDeleteFields,
  kmsSchemaOptions,
} from './kms.schemas.js';

const { Schema } = mongoose;

const kmsDocumentSchema = new Schema(
  {
    // Core v7.1 Add Document Form Metadata (~1 KB core record)
    title: {
      type: String,
      required: [true, 'Title is required'],
      trim: true,
    },
    normalizedTitle: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
    },
    organisation: { type: String, trim: true, default: '' },
    type: { type: String, required: true, default: 'Document', trim: true },
    audience: [{ type: String, trim: true }],
    language: { type: String, trim: true, default: 'English' },
    keywords: [{ type: String, trim: true, lowercase: true }],
    author: { type: String, trim: true, default: '' },
    referenceNo: { type: String, trim: true, default: '', index: true },

    // Lightweight Content Pointer & Frontend Preview
    externalUrl: { type: String, trim: true, default: '' },
    preview: { type: previewSchema, default: () => ({}) },

    // Collection & Ownership
    collectionId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsFolder',
      required: true,
    },
    repositoryType: {
      type: String,
      enum: KMS_REPOSITORY_TYPES,
      required: true,
    },
    departmentId: {
      type: Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    // Workflow & Access Control (Shares live in KmsShare)
    status: {
      type: String,
      enum: KMS_DOCUMENT_STATUSES,
      default: 'Private',
      index: true,
    },
    isVisibleInNoticeBoard: { type: Boolean, default: false },
    securityClassification: {
      type: String,
      enum: KMS_SECURITY_CLASSIFICATIONS,
      default: 'Internal',
    },
    inheritFolderPermissions: { type: Boolean, default: true },
    currentReviewerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    publishedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    publishedAt: { type: Date, default: null },

    // Metrics & Soft Delete
    viewCount: { type: Number, default: 0, min: 0 },
    downloadCount: { type: Number, default: 0, min: 0 },
    ...softDeleteFields,
  },
  kmsSchemaOptions
);

// Prevent duplicate active titles in the same folder
kmsDocumentSchema.index(
  { collectionId: 1, normalizedTitle: 1 },
  { unique: true, partialFilterExpression: { isDeleted: false } }
);

// Text search on lightweight metadata (language_override avoids Marathi stemming error)
kmsDocumentSchema.index(
  { title: 'text', description: 'text', keywords: 'text', referenceNo: 'text', author: 'text' },
  { language_override: 'textLanguageOverride' }
);

kmsDocumentSchema.index({ isDeleted: 1, repositoryType: 1, status: 1, isVisibleInNoticeBoard: 1, updatedAt: -1 });
kmsDocumentSchema.index({ collectionId: 1, isDeleted: 1, status: 1 });
kmsDocumentSchema.index({ departmentId: 1, status: 1, type: 1 });
kmsDocumentSchema.index({ createdBy: 1, repositoryType: 1, isDeleted: 1 });

export const KmsDocument = mongoose.model('KmsDocument', kmsDocumentSchema);
export default KmsDocument;

import mongoose from 'mongoose';

const { Schema } = mongoose;

export const KMS_DOCUMENT_STATUSES = [
  'Private',
  'Pending',
  'Visible',
  'Published',
  'Rejected',
  'Retracted',
  'Archived',
];

export const KMS_SECURITY_CLASSIFICATIONS = [
  'Public',
  'Internal',
  'Restricted',
  'Confidential',
];

export const KMS_PREVIEW_TYPES = ['pdf', 'image', 'text', 'html', 'link', 'none'];
export const KMS_REPOSITORY_TYPES = ['central', 'personal'];

export const KMS_LANDING_PAGES = [
  'Dashboard',
  'Inbox',
  'CentralDocs',
  'MyDocs',
  'ContactGroup',
  'Share',
  'Pending',
  'Subscribe',
  'ManageSubscription',
  'Published',
];

// Reusable Frontend Preview & Download Summary (5 small scalar fields)
export const previewSchema = new Schema(
  {
    fileName: { type: String, trim: true, default: '' },
    downloadUrl: { type: String, trim: true, default: '' },
    previewUrl: { type: String, trim: true, default: '' },
    previewType: { type: String, enum: KMS_PREVIEW_TYPES, default: 'none' },
    mimeType: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

// Reusable Soft-Delete Fields
export const softDeleteFields = {
  isDeleted: { type: Boolean, default: false, index: true },
  deletedAt: { type: Date, default: null },
  deletedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
};

// Standard KMS Schema Options
export const kmsSchemaOptions = {
  timestamps: true,
  toJSON: {
    transform: (_doc, ret) => {
      delete ret.__v;
      return ret;
    },
  },
};

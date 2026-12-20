import mongoose from 'mongoose';
import { softDeleteFields, kmsSchemaOptions } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsAttachmentSchema = new Schema(
  {
    documentId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsDocument',
      required: true,
      index: true,
    },
    fileName: {
      type: String,
      required: true,
      trim: true,
    },
    originalName: {
      type: String,
      required: true,
      trim: true,
    },
    mimeType: {
      type: String,
      required: true,
      trim: true,
    },
    sizeBytes: {
      type: Number,
      required: true,
      min: 1,
    },
    storageProvider: {
      type: String,
      enum: ['local', 'gridfs', 's3'],
      default: 'local',
    },
    storagePath: {
      type: String,
      required: true,
      trim: true,
    },
    checksum: {
      type: String,
      required: true,
      trim: true,
    },
    uploadedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    ...softDeleteFields,
  },
  kmsSchemaOptions
);

kmsAttachmentSchema.index({ documentId: 1, isDeleted: 1, createdAt: -1 });
kmsAttachmentSchema.index({ checksum: 1 });

export const KmsAttachment = mongoose.model('KmsAttachment', kmsAttachmentSchema);
export default KmsAttachment;

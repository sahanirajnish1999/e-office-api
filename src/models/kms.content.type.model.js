import mongoose from 'mongoose';
import { kmsSchemaOptions } from './kms.schemas.js';

export const KMS_STRUCTURAL_TYPES = ['File', 'NonFile', 'Folderish'];
export const KMS_WORKFLOW_NAMES = ['kms_workflow', 'Folder Workflow', 'Notices_Workflow'];

const kmsContentTypeSchema = new mongoose.Schema(
  {
    contentCode: {
      type: String,
      required: [true, 'contentCode is required'],
      unique: true,
      trim: true,
    },
    name: {
      type: String,
      required: [true, 'name is required'],
      trim: true,
    },
    structuralType: {
      type: String,
      enum: KMS_STRUCTURAL_TYPES,
      required: [true, 'structuralType is required'],
    },
    workflowName: {
      type: String,
      enum: KMS_WORKFLOW_NAMES,
      required: [true, 'workflowName is required'],
      default: 'kms_workflow',
    },
    allowedExtensions: [
      {
        type: String,
        trim: true,
        lowercase: true,
      },
    ],
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  kmsSchemaOptions
);

kmsContentTypeSchema.index({ isActive: 1, name: 1 });

export const KmsContentType = mongoose.model('KmsContentType', kmsContentTypeSchema);
export default KmsContentType;

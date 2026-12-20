import mongoose from 'mongoose';
import { KMS_DOCUMENT_STATUSES } from './kms.schemas.js';

const { Schema } = mongoose;

export const KMS_WORKFLOW_ACTIONS = [
  'SUBMIT',
  'APPROVE',
  'REJECT',
  'PUBLISH',
  'RETRACT',
  'REVERT_TO_PRIVATE',
  'ARCHIVE',
  'NOTICE_BOARD_TOGGLE',
];

const kmsWorkflowLogSchema = new Schema(
  {
    documentId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsDocument',
      required: true,
      index: true,
    },
    fromStatus: {
      type: String,
      enum: KMS_DOCUMENT_STATUSES,
      required: true,
    },
    toStatus: {
      type: String,
      enum: KMS_DOCUMENT_STATUSES,
      required: true,
    },
    action: {
      type: String,
      enum: KMS_WORKFLOW_ACTIONS,
      required: true,
    },
    actorId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    reviewerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    isVisibleInNoticeBoard: {
      type: Boolean,
      default: false,
    },
    metadata: {
      type: Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

kmsWorkflowLogSchema.index({ documentId: 1, createdAt: -1 });

export const KmsWorkflowLog = mongoose.model('KmsWorkflowLog', kmsWorkflowLogSchema);
export default KmsWorkflowLog;

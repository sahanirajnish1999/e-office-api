import mongoose from 'mongoose';
import { VALID_PRIORITIES, VALID_FORWARD_ACTIONS, VALID_ACCESS_CONTROLS } from '../../config/enums.js';

const documentForwardSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: true,
      index: true,
    },
    fromDepartmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
      index: true,
    },
    targetDepartmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
      index: true,
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    forwardedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    forwardedAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    priority: {
      type: String,
      enum: VALID_PRIORITIES,
      default: 'routine',
    },
    action: {
      type: String,
      enum: ['', ...VALID_FORWARD_ACTIONS],
      default: '',
      index: true,
    },
    dueDate: {
      type: Date,
      default: null,
    },
    notifyThrough: {
      email: { type: Boolean, default: false },
      sms: { type: Boolean, default: false },
    },
    intimateTo: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    accessControl: {
      type: String,
      enum: VALID_ACCESS_CONTROLS,
      default: 'general',
    },
    remarks: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['draft', 'sent', 'resend', 'receive', 'recalled'],
      default: 'sent',
      index: true,
    },
    sentAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    resendCount: {
      type: Number,
      default: 0,
    },
    lastResentAt: {
      type: Date,
      default: null,
    },
    resendRemarks: {
      type: String,
      default: '',
      trim: true,
    },
    recalledAt: {
      type: Date,
      default: null,
      index: true,
    },
    recalledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    recallReason: {
      type: String,
      default: '',
      trim: true,
    },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    receivedTime: {
      type: Date,
      default: null,
      index: true,
    },
    receiveRemarks: {
      type: String,
      default: '',
      trim: true,
    },
    isPhysicalFileReceived: {
      type: Boolean,
      default: false,
      index: true,
    },
    physicalFileReceivedTime: {
      type: Date,
      default: null,
      index: true,
    },
    allowedUsers: [
      {
        userId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User',
        },
        permissions: {
          type: Object,
          default: () => ({
            canView: true,
            canRemark: true,
            canSuggestChange: true,
            canDownload: true,
          }),
        },
      },
    ],
    isDeletedForDept: {
      type: Boolean,
      default: false,
      index: true,
    },
    isCompleted: {
      type: Boolean,
      default: false,
      index: true,
    },
    reviewStatus: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
    reviewRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    deletedAt: {
      type: Date,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
  }
);

// High-speed compound indexes for instant retrieval of forwarded files
documentForwardSchema.index({ targetUserId: 1, isDeletedForDept: 1, forwardedAt: -1 });
documentForwardSchema.index({ targetDepartmentId: 1, isDeletedForDept: 1, forwardedAt: -1 });
documentForwardSchema.index({ documentId: 1, targetDepartmentId: 1, isDeletedForDept: 1 });
documentForwardSchema.index({ documentId: 1, targetUserId: 1, isDeletedForDept: 1 });
documentForwardSchema.index({ targetUserId: 1, status: 1, isDeletedForDept: 1 });
documentForwardSchema.index({ targetDepartmentId: 1, status: 1, isDeletedForDept: 1 });
documentForwardSchema.index({ documentId: 1, status: 1, isDeletedForDept: 1 });

export const DocumentForward = mongoose.model('DocumentForward', documentForwardSchema);
export default DocumentForward;

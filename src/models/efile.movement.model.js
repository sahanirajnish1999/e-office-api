import mongoose from 'mongoose';
import { VALID_PRIORITIES, VALID_FORWARD_ACTIONS } from '../utils/document.util.js';

const efileMovementSchema = new mongoose.Schema(
  {
    efileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EFile',
      required: [true, 'efileId is required'],
      index: true,
    },
    fromUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    fromDepartmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
    },
    toUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Recipient user (toUserId) is required'],
      index: true,
    },
    toDepartmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
      index: true,
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
      maxlength: [1000, 'Remarks cannot exceed 1000 characters'],
    },
    dueDate: {
      type: Date,
      default: null,
    },
    action: {
      type: String,
      enum: ['', ...VALID_FORWARD_ACTIONS],
      default: '',
      index: true,
    },
    priority: {
      type: String,
      enum: ['', ...VALID_PRIORITIES],
      default: '',
      index: true,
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
    status: {
      type: String,
      enum: ['sent', 'received', 'recalled'],
      default: 'sent',
      index: true,
    },
    sentAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    receivedAt: {
      type: Date,
      default: null,
    },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    recalledAt: {
      type: Date,
      default: null,
    },
    recalledBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    recallRemarks: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform: (doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

efileMovementSchema.index({ efileId: 1, sentAt: -1 });
efileMovementSchema.index({ toUserId: 1, status: 1, sentAt: -1 });
efileMovementSchema.index({ fromUserId: 1, status: 1, sentAt: -1 });

export const EFileMovement = mongoose.model('EFileMovement', efileMovementSchema);
export default EFileMovement;

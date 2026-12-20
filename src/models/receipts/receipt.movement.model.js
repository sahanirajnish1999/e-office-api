import mongoose from 'mongoose';

const receiptMovementSchema = new mongoose.Schema(
  {
    receiptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Receipt',
      required: [true, 'receiptId is required'],
      index: true,
    },
    fromUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'fromUserId is required'],
      index: true,
    },
    toUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'toUserId is required'],
      index: true,
    },
    ccUsers: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    notifyThrough: {
      email: { type: Boolean, default: false },
      sms: { type: Boolean, default: false },
    },
    dueDate: {
      type: Date,
      default: null,
    },
    action: {
      type: String,
      trim: true,
      default: '',
    },
    priority: {
      type: String,
      trim: true,
      default: '',
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
      maxlength: [1000, 'Remarks cannot exceed 1000 characters'],
    },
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
    recalledAt: {
      type: Date,
      default: null,
    },
  },
  {
    id: false,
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

receiptMovementSchema.index({ receiptId: 1, sentAt: -1 });
receiptMovementSchema.index({ receiptId: 1, ccUsers: 1 });
receiptMovementSchema.index({ receiptId: 1, toUserId: 1, status: 1 });
receiptMovementSchema.index({ receiptId: 1, fromUserId: 1 });
receiptMovementSchema.index({ fromUserId: 1, status: 1, sentAt: -1 });
receiptMovementSchema.index({ toUserId: 1, status: 1, sentAt: -1 });
receiptMovementSchema.index({ ccUsers: 1, sentAt: -1 });

export const ReceiptMovement = mongoose.model('ReceiptMovement', receiptMovementSchema);
export default ReceiptMovement;

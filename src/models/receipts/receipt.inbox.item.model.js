import mongoose from 'mongoose';

const receiptInboxItemSchema = new mongoose.Schema(
  {
    receiptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Receipt',
      required: [true, 'receiptId is required'],
      index: true,
    },
    movementId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ReceiptMovement',
      default: null,
      index: true,
    },
    recipientUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'recipientUserId is required'],
      index: true,
    },
    senderUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'senderUserId is required'],
    },
    deliveryType: {
      type: String,
      enum: ['TO', 'CC'],
      required: [true, 'deliveryType is required'],
      uppercase: true,
      trim: true,
    },
    isRead: {
      type: Boolean,
      default: false,
    },
    readAt: {
      type: Date,
      default: null,
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
    archivedAt: {
      type: Date,
      default: null,
    },
    isRecalled: {
      type: Boolean,
      default: false,
    },
    recalledAt: {
      type: Date,
      default: null,
    },
    deliveredAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    collection: 'receipt_inbox',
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

receiptInboxItemSchema.index({
  recipientUserId: 1,
  isRecalled: 1,
  isArchived: 1,
  deliveredAt: -1,
  _id: -1,
});
receiptInboxItemSchema.index({ recipientUserId: 1, receiptId: 1, deliveredAt: -1 });
receiptInboxItemSchema.index({ movementId: 1, recipientUserId: 1 });

export const ReceiptInboxItem = mongoose.model('ReceiptInboxItem', receiptInboxItemSchema);
export default ReceiptInboxItem;

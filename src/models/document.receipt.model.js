import mongoose from 'mongoose';

const documentReceiptSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: [true, 'documentId is required'],
      index: true,
    },
    receiptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Receipt',
      default: null,
      index: true,
    },
    receiptNumber: {
      type: String,
      required: [true, 'Receipt number is required'],
      trim: true,
      uppercase: true,
      index: true,
    },
    remark: {
      type: String,
      required: [true, 'Remark is required'],
      trim: true,
      maxlength: [1000, 'Remark cannot exceed 1000 characters'],
    },
    markedAs: {
      type: String,
      trim: true,
      default: '',
    },
    attachedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    attachedOn: {
      type: Date,
      default: Date.now,
      index: true,
    },
    status: {
      type: String,
      enum: ['attached', 'detached'],
      default: 'attached',
      index: true,
    },
    detachedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    detachedAt: {
      type: Date,
      default: null,
    },
    detachRemark: {
      type: String,
      trim: true,
      default: '',
      maxlength: [1000, 'Detach remark cannot exceed 1000 characters'],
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

documentReceiptSchema.index(
  { documentId: 1, receiptNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'attached' },
  }
);
documentReceiptSchema.index({ documentId: 1, status: 1, attachedOn: -1 });

export const DocumentReceipt = mongoose.model('DocumentReceipt', documentReceiptSchema);
export default DocumentReceipt;

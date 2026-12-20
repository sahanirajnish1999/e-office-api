import mongoose from 'mongoose';

const receiptFileSchema = new mongoose.Schema(
  {
    receiptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Receipt',
      required: [true, 'receiptId is required'],
      index: true,
    },
    uploadUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'uploadUserId is required'],
      index: true,
    },
    fileName: {
      type: String,
      trim: true,
      default: '',
    },
    fileUrl: {
      type: String,
      trim: true,
      default: '',
    },
    originalName: {
      type: String,
      trim: true,
      default: '',
    },
    mimeType: {
      type: String,
      trim: true,
      default: '',
    },
    fileSize: {
      type: Number,
      default: 0,
    },
    pageNumber: {
      type: Number,
      default: 1,
      min: 1,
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

receiptFileSchema.index({ receiptId: 1, createdAt: -1 });

export const ReceiptFile = mongoose.model('ReceiptFile', receiptFileSchema);
export default ReceiptFile;

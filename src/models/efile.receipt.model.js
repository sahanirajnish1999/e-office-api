import mongoose from 'mongoose';

const efileReceiptSchema = new mongoose.Schema(
  {
    efileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EFile',
      required: [true, 'efileId is required'],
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
    compNo: {
      type: String,
      trim: true,
      default: '',
    },
    nature: {
      type: String,
      trim: true,
      default: '',
    },
    subject: {
      type: String,
      trim: true,
      default: '',
    },
    markedAs: {
      type: String,
      trim: true,
      default: '',
    },
    remarks: {
      type: String,
      required: [true, 'Remarks are required'],
      trim: true,
      maxlength: [1000, 'Remarks cannot exceed 1000 characters'],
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
    detachRemarks: {
      type: String,
      trim: true,
      default: '',
      maxlength: [1000, 'Detach remarks cannot exceed 1000 characters'],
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

efileReceiptSchema.index(
  { efileId: 1, receiptNumber: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'attached' },
  }
);
efileReceiptSchema.index({ efileId: 1, status: 1, attachedOn: -1 });

export const EFileReceipt = mongoose.model('EFileReceipt', efileReceiptSchema);
export default EFileReceipt;

import mongoose from 'mongoose';

const documentSignatureHistorySchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: [true, 'documentId is required'],
      index: true,
    },
    signatureId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DocumentSignature',
      required: [true, 'signatureId is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      index: true,
    },
    pageNumber: {
      type: Number,
      required: [true, 'pageNumber is required'],
      min: [1, 'pageNumber must be at least 1'],
    },
    position: {
      x: { type: Number, default: null },
      y: { type: Number, default: null },
      width: { type: Number, default: null },
      height: { type: Number, default: null },
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
  },
  {
    id: false,
    timestamps: true,
  }
);

documentSignatureHistorySchema.index({ documentId: 1, createdAt: -1 });
documentSignatureHistorySchema.index(
  { documentId: 1, signatureId: 1, pageNumber: 1 },
  { unique: true }
);

documentSignatureHistorySchema.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret._id;
    return ret;
  },
});

export const DocumentSignatureHistory = mongoose.model(
  'DocumentSignatureHistory',
  documentSignatureHistorySchema
);
export default DocumentSignatureHistory;

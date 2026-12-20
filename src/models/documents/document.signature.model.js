import mongoose from 'mongoose';
import { REVIEW_STATUSES_SHORT } from '../../config/enums.js';

const documentSignatureSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: [true, 'documentId is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      index: true,
    },
    ipAddress: {
      type: String,
      default: '',
    },
    device: {
      type: String,
      default: '',
    },
    signedAt: {
      type: Date,
      default: null,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: REVIEW_STATUSES_SHORT,
      default: 'pending',
      index: true,
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    approvedAt: {
      type: Date,
      default: null,
    },
    rejectionReason: {
      type: String,
      default: '',
      trim: true,
    },
    signatureImageUrl: {
      type: String,
      default: '',
      trim: true,
    },
    otp: {
      type: String,
    },
    otpExpiresAt: {
      type: Date,
    },
  },
  {
    id: false,
    timestamps: true,
  }
);

documentSignatureSchema.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret._id;
    delete ret.otp;
    delete ret.otpExpiresAt;
    return ret;
  },
});

export const DocumentSignature = mongoose.model('DocumentSignature', documentSignatureSchema);
export default DocumentSignature;

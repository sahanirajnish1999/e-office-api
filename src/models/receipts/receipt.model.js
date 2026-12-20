import mongoose from 'mongoose';
import { VALID_NATURES } from '../../config/enums.js';

const receiptSchema = new mongoose.Schema(
  {
    receiptNumber: {
      type: String,
      required: [true, 'Receipt number is required'],
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    compNo: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    nature: {
      type: String,
      enum: VALID_NATURES,
      default: 'electronic',
      lowercase: true,
      trim: true,
      index: true,
    },

    // Diary Details
    diaryDate: {
      type: Date,
      default: Date.now,
      index: true,
    },
    receivedDate: {
      type: Date,
      default: Date.now,
    },
    letterDate: {
      type: Date,
      default: null,
    },
    number: {
      type: String,
      trim: true,
      default: '',
    },
    modeNumber: {
      type: String,
      trim: true,
      default: '',
    },
    formsOfCommunication: [
      {
        type: String,
        trim: true,
      },
    ],
    language: {
      type: String,
      trim: true,
      default: 'English',
    },
    deliveryMode: {
      type: String,
      trim: true,
      default: '',
    },
    senderType: {
      type: String,
      trim: true,
      default: '',
    },
    vip: {
      type: String,
      trim: true,
      default: '',
    },

    // Category & Subject
    mainCategory: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    subCategory: {
      type: String,
      trim: true,
      default: '',
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
    },
    remarks: {
      type: String,
      trim: true,
      default: '',
    },

    // Ownership & Hierarchy
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
      index: true,
    },
    ministryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ministry',
      default: null,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    currentHolderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },

    // Attachment to File (Table of Correspondences)
    attachedToFileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      default: null,
      index: true,
    },
    attachedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    attachedOn: {
      type: Date,
      default: null,
    },
    attachmentRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    markedAs: {
      type: String,
      trim: true,
      default: '',
    },

    status: {
      type: String,
      enum: ['created', 'inbox', 'sent', 'attached', 'closed'],
      default: 'created',
      index: true,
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

receiptSchema.virtual('contactDetails', {
  ref: 'DocumentContact',
  localField: '_id',
  foreignField: 'receiptId',
  justOne: true,
});

receiptSchema.virtual('file', {
  ref: 'ReceiptFile',
  localField: '_id',
  foreignField: 'receiptId',
  justOne: true,
});

receiptSchema.virtual('movements', {
  ref: 'ReceiptMovement',
  localField: '_id',
  foreignField: 'receiptId',
});

receiptSchema.index(
  { receiptNumber: 'text', compNo: 'text', subject: 'text', number: 'text' },
  { language_override: 'textLanguageOverride' }
);
receiptSchema.index({ departmentId: 1, status: 1, diaryDate: -1 });
receiptSchema.index({ attachedToFileId: 1, attachedOn: -1 });

export const Receipt = mongoose.model('Receipt', receiptSchema);
export default Receipt;

import mongoose from 'mongoose';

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
      enum: ['electronic', 'physical'],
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

    // Uploaded Receipt PDF/Document File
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

    // Receipt Forwarding Details
    forwardedToUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    forwardedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    forwardedAt: {
      type: Date,
      default: null,
    },
    forwardRemarks: {
      type: String,
      trim: true,
      default: '',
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
      enum: ['inbox', 'sent', 'attached', 'closed'],
      default: 'inbox',
      index: true,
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

receiptSchema.virtual('contactDetails', {
  ref: 'DocumentContact',
  localField: '_id',
  foreignField: 'receiptId',
  justOne: true,
});

receiptSchema.index({ receiptNumber: 'text', compNo: 'text', subject: 'text', number: 'text' });
receiptSchema.index({ departmentId: 1, status: 1, diaryDate: -1 });
receiptSchema.index({ attachedToFileId: 1, attachedOn: -1 });

export const Receipt = mongoose.model('Receipt', receiptSchema);
export default Receipt;

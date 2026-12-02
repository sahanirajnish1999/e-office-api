import mongoose from 'mongoose';

const efileSchema = new mongoose.Schema(
  {
    fileNumber: {
      type: String,
      required: [true, 'File number is required'],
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
    fileType: {
      type: String,
      enum: ['non_sfs', 'sfs'],
      default: 'non_sfs',
      lowercase: true,
      trim: true,
    },

    // Subject section (Images 2 & 3)
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
    },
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

    // Other Details section (Image 3)
    remarks: {
      type: String,
      trim: true,
      default: '',
    },
    previousReferences: [
      {
        type: String,
        trim: true,
      },
    ],
    laterReferences: [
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

    // Ownership & Custody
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
    status: {
      type: String,
      enum: ['active', 'closed', 'archived'],
      default: 'active',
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

efileSchema.index({ fileNumber: 'text', compNo: 'text', description: 'text' });
efileSchema.index({ departmentId: 1, status: 1, createdAt: -1 });
efileSchema.index({ currentHolderId: 1, status: 1, updatedAt: -1 });

export const EFile = mongoose.model('EFile', efileSchema);
export default EFile;

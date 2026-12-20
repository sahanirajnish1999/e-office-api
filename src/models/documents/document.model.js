import mongoose from 'mongoose';
import { VALID_NATURES, VALID_PRIORITIES, VALID_ACCESS_CONTROLS } from '../../config/enums.js';

const documentSchema = new mongoose.Schema(
  {
    // 1. Core Identification & Metadata
    fileNumber: {
      type: String,
      required: [true, 'File number is required'],
      unique: true,
      trim: true,
      uppercase: true,
      index: true,
    },
    documentKind: { type: String, enum: ['main', 'part', 'volume'], default: 'main' },
    parentDocumentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', default: null, index: true },
    partNumber: { type: Number, default: null, min: 1 },
    volumeNumber: { type: Number, min: 1 },
    compNo: {
      type: String,
      trim: true,
      default: '',
    },
    nature: {
      type: String,
      enum: VALID_NATURES,
      default: 'electronic',
      lowercase: true,
      trim: true,
      index: true,
    },
    fileType: {
      type: String,
      enum: ['non_sfs', 'sfs'],
      default: 'non_sfs',
    },
    title: {
      type: String,
      required: [true, 'Document title is required'],
      trim: true,
    },
    subject: {
      type: String,
      required: [true, 'Subject/purpose of the file is required'],
      trim: true,
    },
    priority: {
      type: String,
      enum: VALID_PRIORITIES,
      default: 'routine',
      index: true,
    },
    openingRemarks: {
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
    accessControl: {
      type: String,
      enum: VALID_ACCESS_CONTROLS,
      default: 'general',
      index: true,
    },
    registrationDate: {
      type: Date,
      required: [true, 'Registration date must be manually chosen'],
      index: true,
    },
    highlights: [
      {
        type: String,
        trim: true,
      },
    ],

    // 1.5 Classification & Language Metadata (e-Office File Create)
    language: {
      type: String,
      trim: true,
      default: '',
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

    // 2. Document Page Count (Total sum of all attached DocumentFile page numbers)
    pageNumber: {
      type: Number,
      default: 0,
      min: [0, 'Total page count cannot be negative'],
    },

    // 3. Header, Letterhead & Logo Customization
    logoFileName: {
      type: String,
      default: '',
      trim: true,
    },
    logoUrl: {
      type: String,
      default: '',
      trim: true,
    },
    logoOriginalName: {
      type: String,
      default: '',
      trim: true,
    },
    topHeadline: {
      type: String,
      default: '',
      trim: true,
    },
    topSubHeadline: {
      type: String,
      default: '',
      trim: true,
    },
    topOtherDetails: {
      type: String,
      default: '',
      trim: true,
    },
    footerDetails: {
      type: String,
      default: '',
      trim: true,
    },

    // 4. Primary Department Ownership
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      required: true,
      index: true,
    },

    // 5. Ownership, Custody, Deletion & Visibility Controls
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    currentHolderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'approved', 'rejected', 'withdrawn', 'archived'],
      default: 'active',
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
    approvalRemarks: {
      type: String,
      trim: true,
      default: '',
    },

    // Origin Department Deletion (Hidden for primary department, visible to Super Admin)
    isDeletedForOriginDept: { type: Boolean, default: false },
    originDeptDeletedAt: Date,
    originDeptDeletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },

    // Retention & Preservation (Archival Tracking)
    preservedDate: {
      type: Date,
      default: null,
      index: true,
    },
    preservedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    preservationNotes: {
      type: String,
      trim: true,
      default: '',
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

// Virtual aliases for compatibility and convenience
documentSchema.virtual('fileTitle').get(function () {
  return this.title;
});
documentSchema.virtual('fileSubject').get(function () {
  return this.subject;
});
documentSchema.virtual('filePriority').get(function () {
  return this.priority;
});
documentSchema.virtual('fileDate').get(function () {
  return this.registrationDate;
});
documentSchema.virtual('targetAudience').get(function () {
  return this.accessControl;
});
documentSchema.virtual('contactDetails', {
  ref: 'DocumentContact',
  localField: '_id',
  foreignField: 'documentId',
  justOne: true,
});

documentSchema.index(
  { parentDocumentId: 1, partNumber: 1 },
  { unique: true, partialFilterExpression: { documentKind: 'part' } }
);

documentSchema.index(
  { parentDocumentId: 1, volumeNumber: 1 },
  { unique: true, partialFilterExpression: { documentKind: 'volume' } }
);

// Indexes for fast searching and multi-attribute filtering
documentSchema.index(
  { fileNumber: 'text', title: 'text', subject: 'text' },
  { language_override: 'textLanguageOverride' }
);
documentSchema.index({ departmentId: 1, priority: 1, accessControl: 1, registrationDate: -1 });
documentSchema.index(
  { compNo: 1 },
  {
    unique: true,
    partialFilterExpression: { compNo: { $type: 'string', $gt: '' } },
  }
);

export const Document = mongoose.model('Document', documentSchema);
export default Document;

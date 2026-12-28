import mongoose from 'mongoose';

export const VALID_FILE_CATEGORIES = ['A', 'B', 'C'];

const correspondenceRowSchema = new mongoose.Schema(
  {
    serialNumber: {
      type: Number,
      required: [true, 'serialNumber is required'],
      min: [1, 'serialNumber must be at least 1'],
    },
    office: {
      type: String,
      trim: true,
      default: '',
    },
    letterRefAndDate: {
      type: String,
      trim: true,
      default: '',
    },
  },
  { _id: false }
);

const documentFormSchema = new mongoose.Schema(
  {
    // Attachment to Document & Page Position
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: [true, 'documentId is required'],
      index: true,
    },
    pageNumber: {
      type: Number,
      required: [true, 'pageNumber is required'],
      min: [1, 'pageNumber must be at least 1'],
      default: 1,
    },

    // Header (optional overrides; defaults match the form template)
    headerTitle: {
      type: String,
      trim: true,
      default: 'बिहार सरकार',
    },
    headerSubtitle: {
      type: String,
      trim: true,
      default: 'समाहरणालय, शेखपुरा',
    },
    branchName: {
      type: String,
      trim: true,
      default: 'जिला गोपनीय शाखा',
    },

    // Core Fields
    collectionNumber: {
      type: String,
      trim: true,
      default: '',
    },
    year: {
      type: Number,
      min: [1900, 'year must be at least 1900'],
      max: [2100, 'year cannot exceed 2100'],
      default: null,
    },
    fileNumber: {
      type: String,
      trim: true,
      default: '',
    },
    computerCode: {
      type: String,
      trim: true,
      maxlength: [8, 'computerCode cannot exceed 8 characters'],
      default: '',
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
    },
    subjectDetails: {
      type: String,
      trim: true,
      default: '',
    },

    // Middle Row
    fileOpeningDate: {
      type: Date,
      default: null,
    },
    headAssistantSignature: {
      type: String,
      trim: true,
      default: '',
    },
    officerInChargeSignature: {
      type: String,
      trim: true,
      default: '',
    },
    fileCategory: {
      type: String,
      enum: {
        values: VALID_FILE_CATEGORIES,
        message: 'fileCategory must be one of A, B, or C',
      },
      required: [true, 'fileCategory is required'],
    },

    // Bottom Split Table
    receivedEntries: {
      type: [correspondenceRowSchema],
      default: [],
    },
    issuedEntries: {
      type: [correspondenceRowSchema],
      default: [],
    },

    // Lock Control (one-way lock to prevent further edit or delete)
    isLocked: {
      type: Boolean,
      default: false,
      index: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
    lockedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },

    // Audit
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'createdBy is required'],
      index: true,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    id: false,
    timestamps: true,
    versionKey: false,
    toJSON: {
      virtuals: true,
      transform: (doc, ret) => {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      },
    },
    toObject: { virtuals: true },
  }
);

documentFormSchema.index({ documentId: 1, pageNumber: 1, createdAt: 1 });

export const DocumentForm = mongoose.model('DocumentForm', documentFormSchema);
export default DocumentForm;

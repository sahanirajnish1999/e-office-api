import mongoose from 'mongoose';

const requestedSignerSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    remarks: {
      type: String,
      default: '',
      trim: true,
      maxlength: [500, 'remarks cannot exceed 500 characters'],
    },
    addedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'addedBy is required'],
    },
  },
  { _id: false }
);

const documentNoteSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: [true, 'documentId is required'],
      index: true,
    },
    notePage: {
      type: Number,
      default: 1,
      min: [1, 'notePage must be at least 1'],
    },
    title: {
      type: String,
      required: [true, 'Title is required'],
      trim: true,
      maxlength: [200, 'Title cannot exceed 200 characters'],
    },
    description: {
      type: String,
      required: [true, 'Description is required'],
      trim: true,
    },
    requestedSigners: [requestedSignerSchema],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'createdBy is required'],
      index: true,
    },
    isLocked: {
      type: Boolean,
      default: false,
      index: true,
    },
    lockedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

documentNoteSchema.index({ documentId: 1, notePage: 1, createdAt: 1 });

export const DocumentNote = mongoose.model('DocumentNote', documentNoteSchema);
export default DocumentNote;

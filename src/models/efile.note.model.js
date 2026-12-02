import mongoose from 'mongoose';

const efileNoteSchema = new mongoose.Schema(
  {
    efileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EFile',
      required: [true, 'efileId is required'],
      index: true,
    },
    noteType: {
      type: String,
      enum: ['green', 'yellow'],
      default: 'green',
      lowercase: true,
      trim: true,
      index: true,
    },
    content: {
      type: String,
      required: [true, 'Note content is required'],
      trim: true,
    },
    attachmentUrl: {
      type: String,
      trim: true,
      default: '',
    },
    attachmentName: {
      type: String,
      trim: true,
      default: '',
    },
    attachmentOriginalName: {
      type: String,
      trim: true,
      default: '',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    authorName: {
      type: String,
      trim: true,
      default: '',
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
    lastSavedAt: {
      type: Date,
      default: Date.now,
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

efileNoteSchema.index({ efileId: 1, noteType: 1, createdAt: -1 });

export const EFileNote = mongoose.model('EFileNote', efileNoteSchema);
export default EFileNote;

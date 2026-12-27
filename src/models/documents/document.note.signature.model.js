import mongoose from 'mongoose';

const documentNoteSignatureSchema = new mongoose.Schema(
  {
    noteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DocumentNote',
      required: [true, 'noteId is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      index: true,
    },
    // Masked authenticated API URL returned to clients (never exposes disk path)
    signImage: {
      type: String,
      required: [true, 'signImage is required'],
      trim: true,
    },
    // Internal server file path for streaming via the authenticated image endpoint
    signImagePath: {
      type: String,
      default: '',
      select: false,
    },
    requestBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    signedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.signImagePath;
        return ret;
      },
    },
  }
);

documentNoteSignatureSchema.index({ noteId: 1, userId: 1 }, { unique: true });

export const DocumentNoteSignature = mongoose.model(
  'DocumentNoteSignature',
  documentNoteSignatureSchema
);
export default DocumentNoteSignature;

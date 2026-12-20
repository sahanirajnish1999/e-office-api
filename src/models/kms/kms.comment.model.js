import mongoose from 'mongoose';
import { kmsSchemaOptions, softDeleteFields } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsCommentSchema = new Schema(
  {
    documentId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsDocument',
      required: true,
      index: true,
    },
    authorId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    parentCommentId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsComment',
      default: null,
    },
    body: {
      type: String,
      required: [true, 'Comment body is required'],
      trim: true,
      maxlength: [2000, 'Comment cannot exceed 2000 characters'],
    },
    isEdited: { type: Boolean, default: false },
    ...softDeleteFields,
  },
  kmsSchemaOptions
);

kmsCommentSchema.index({ documentId: 1, isDeleted: 1, createdAt: 1 });

export const KmsComment = mongoose.model('KmsComment', kmsCommentSchema);
export default KmsComment;

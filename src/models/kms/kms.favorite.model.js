import mongoose from 'mongoose';
import { kmsSchemaOptions } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsFavoriteSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    targetType: {
      type: String,
      enum: ['Document', 'Folder'],
      required: true,
    },
    targetId: {
      type: Schema.Types.ObjectId,
      required: true,
    },
  },
  kmsSchemaOptions
);

kmsFavoriteSchema.index({ userId: 1, targetType: 1, targetId: 1 }, { unique: true });

export const KmsFavorite = mongoose.model('KmsFavorite', kmsFavoriteSchema);
export default KmsFavorite;

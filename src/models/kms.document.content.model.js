import mongoose from 'mongoose';
import { kmsSchemaOptions } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsDocumentContentSchema = new Schema(
  {
    documentId: {
      type: Schema.Types.ObjectId,
      ref: 'KmsDocument',
      required: true,
      unique: true,
    },
    onlineContent: {
      type: String,
      default: '',
    },
    relevantDocuments: [
      {
        type: Schema.Types.ObjectId,
        ref: 'KmsDocument',
      },
    ],
  },
  kmsSchemaOptions
);

kmsDocumentContentSchema.index(
  { onlineContent: 'text' },
  { language_override: 'textLanguageOverride' }
);
kmsDocumentContentSchema.index({ relevantDocuments: 1 });

export const KmsDocumentContent = mongoose.model('KmsDocumentContent', kmsDocumentContentSchema);
export default KmsDocumentContent;

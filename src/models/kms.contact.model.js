import mongoose from 'mongoose';
import { kmsSchemaOptions } from './kms.schemas.js';

const { Schema } = mongoose;

const kmsContactSchema = new Schema(
  {
    ownerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    contactUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    name: {
      type: String,
      trim: true,
      default: '',
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
    },
    phone: {
      type: String,
      trim: true,
      default: '',
    },
    designation: {
      type: String,
      trim: true,
      default: '',
    },
    departmentName: {
      type: String,
      trim: true,
      default: '',
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
  },
  kmsSchemaOptions
);

// Prevent duplicate internal User contacts per owner
kmsContactSchema.index(
  { ownerId: 1, contactUserId: 1 },
  { unique: true, partialFilterExpression: { contactUserId: { $type: 'objectId' } } }
);
kmsContactSchema.index({ ownerId: 1, name: 1, email: 1 });

export const KmsContact = mongoose.model('KmsContact', kmsContactSchema);
export default KmsContact;

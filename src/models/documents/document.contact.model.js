import mongoose from 'mongoose';
import { isValidEmail, normalizeEmail, isValidPhone, normalizePhone } from '../../utils/shared/validator.util.js';

const documentContactSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      default: null,
    },
    receiptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Receipt',
      default: null,
    },
    name: {
      type: String,
      trim: true,
      default: '',
    },
    designation: {
      type: String,
      trim: true,
      default: '',
    },
    designationOrName: {
      type: String,
      trim: true,
      default: '',
    },
    organization: {
      type: String,
      trim: true,
      default: '',
    },
    mobile: {
      type: String,
      trim: true,
      default: '',
      set: (v) => (v ? normalizePhone(v) : ''),
      validate: {
        validator: function (v) {
          if (!v) return true;
          return isValidPhone(v);
        },
        message: 'Please provide a valid 10-digit mobile number or E.164 format (e.g. +919876543210)',
      },
    },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      default: '',
      set: (v) => (v ? normalizeEmail(v) : ''),
      validate: {
        validator: function (v) {
          if (!v) return true;
          return isValidEmail(v);
        },
        message: 'Please provide a valid contact email address',
      },
    },
    address: {
      type: String,
      trim: true,
      default: '',
    },
    country: {
      type: String,
      trim: true,
      default: '',
    },
    state: {
      type: String,
      trim: true,
      default: '',
    },
    city: {
      type: String,
      trim: true,
      default: '',
    },
    pincode: {
      type: String,
      trim: true,
      default: '',
    },
    landline: {
      type: String,
      trim: true,
      default: '',
    },
    fax: {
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

documentContactSchema.index(
  { documentId: 1 },
  { unique: true, partialFilterExpression: { documentId: { $type: 'objectId' } } }
);
documentContactSchema.index(
  { receiptId: 1 },
  { unique: true, partialFilterExpression: { receiptId: { $type: 'objectId' } } }
);

export const DocumentContact = mongoose.model('DocumentContact', documentContactSchema);
export default DocumentContact;

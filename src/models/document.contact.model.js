import mongoose from 'mongoose';
import { isValidEmail, normalizeEmail, isValidPhone, normalizePhone } from '../utils/validator.util.js';

const documentContactSchema = new mongoose.Schema(
  {
    documentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Document',
      required: [true, 'documentId is required'],
      unique: true,
      index: true,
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

export const DocumentContact = mongoose.model('DocumentContact', documentContactSchema);
export default DocumentContact;

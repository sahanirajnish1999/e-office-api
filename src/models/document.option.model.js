import mongoose from 'mongoose';

export const toKebabCase = (str = '') =>
  String(str)
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');

export const DOCUMENT_OPTION_TYPES = [
  'forms_of_communication',
  'language',
  'delivery_mode',
  'mode',
  'sender_type',
  'vip',
  'main_category',
  'sub_category',
];

const documentOptionSchema = new mongoose.Schema(
  {
    optionType: {
      type: String,
      enum: DOCUMENT_OPTION_TYPES,
      required: [true, 'optionType is required'],
      index: true,
    },
    label: {
      type: String,
      required: [true, 'Option label is required'],
      trim: true,
    },
    value: {
      type: String,
      required: [true, 'Option value is required'],
      lowercase: true,
      trim: true,
      set: (v) => toKebabCase(v),
    },
    parentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DocumentOption',
      default: null,
      index: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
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

documentOptionSchema.index(
  { optionType: 1, value: 1, parentId: 1 },
  { unique: true }
);
documentOptionSchema.index({ optionType: 1, isActive: 1, sortOrder: 1, label: 1 });

export const DocumentOption = mongoose.model('DocumentOption', documentOptionSchema);
export default DocumentOption;

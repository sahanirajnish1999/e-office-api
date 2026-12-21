import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  acknowledgementId: {
    type: mongoose.Schema.Types.ObjectId, ref: 'ReceiptAcknowledgement', required: true, index: true,
  },
  type: { type: String, enum: ['public', 'internal', 'external'], required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  name: { type: String, required: true, trim: true, maxlength: 200 },
  addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  designation: { type: String, trim: true, maxlength: 200, default: '' },
  address: { type: String, trim: true, maxlength: 1000, default: '' },
  organization: { type: String, trim: true, maxlength: 300, default: '' },
  ministryDepartment: { type: String, trim: true, maxlength: 300, default: '' },
  country: { type: String, trim: true, maxlength: 100, default: '' },
  state: { type: String, trim: true, maxlength: 100, default: '' },
  city: { type: String, trim: true, maxlength: 100, default: '' },
  pincode: { type: String, trim: true, maxlength: 30, default: '' },
  landline: { type: String, trim: true, maxlength: 50, default: '' },
  fax: { type: String, trim: true, maxlength: 50, default: '' },
  email: { type: String, trim: true, lowercase: true, default: '' },
  mobile: { type: String, trim: true, default: '' },
  dispatchMode: { type: String, enum: ['self', 'cru', 'eoffice'], required: true },
  deliveryModes: [{ type: String, enum: ['postal', 'email', 'sms', 'eoffice'] }],
  dispatchNumber: { type: String, default: '' },
  emailSubject: { type: String, maxlength: 300, default: '' },
  emailMessage: { type: String, maxlength: 100000, default: '' },
  dispatchedAt: { type: Date, default: null },
  status: { type: String, enum: ['pending', 'processing', 'sent', 'failed'], default: 'pending' },
  error: { type: String, default: '' },
}, { timestamps: true });

schema.index({ addedBy: 1, type: 1, status: 1, createdAt: -1 });

export const ReceiptAcknowledgementRecipient = mongoose.model('ReceiptAcknowledgementRecipient', schema);
export default ReceiptAcknowledgementRecipient;

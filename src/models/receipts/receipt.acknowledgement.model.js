import mongoose from 'mongoose';

const hideStoragePaths = (_doc, ret) => {
  if (ret.attachment) {
    if (ret.attachment.filePath && !ret.attachment.fileUrl) {
      ret.attachment.fileUrl = '/api/receipts/acknowledgements/' + ret._id + '/file/stream';
    }
    delete ret.attachment.filePath;
  }
  if (ret.signature) {
    if (ret.signature.filePath && !ret.signature.fileUrl) {
      ret.signature.fileUrl = '/api/receipts/acknowledgements/' + ret._id + '/file/stream';
    }
    delete ret.signature.filePath;
  }
  return ret;
};

const schema = new mongoose.Schema({
  receiptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Receipt', required: true, unique: true },
  acknowledgementNumber: { type: String, required: true, unique: true },
  subject: { type: String, required: true, trim: true, maxlength: 300 },
  content: { type: String, required: true, trim: true, maxlength: 100000 },
  attachment: {
    filePath: { type: String, default: '' },
    fileUrl: { type: String, default: '' },
    originalName: { type: String, default: '' },
    size: { type: Number, default: 0 },
  },
  status: { type: String, enum: ['created', 'signed', 'dispatching', 'sent'], default: 'created', index: true },
  signature: {
    mode: { type: String, enum: ['ink'], default: null },
    fileUrl: { type: String, default: '' },
    filePath: { type: String, default: '' },
    signedAt: { type: Date, default: null },
    signedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
}, { timestamps: true, toJSON: { transform: hideStoragePaths }, toObject: { transform: hideStoragePaths } });

export const ReceiptAcknowledgement = mongoose.model('ReceiptAcknowledgement', schema);
export default ReceiptAcknowledgement;

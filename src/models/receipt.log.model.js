import mongoose from 'mongoose';

const receiptLogSchema = new mongoose.Schema({
  receiptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Receipt', required: true, index: true },
  receiptNumber: { type: String, trim: true, default: '' },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  userName: { type: String, required: true },
  userRole: { type: String, required: true },
  departmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Department', default: null },
  departmentName: { type: String, trim: true, default: '' },
  action: { type: String, required: true },
  details: { type: String, default: '' },
  ipAddress: { type: String, default: '127.0.0.1' },
  timestamp: { type: Date, default: Date.now },
}, {
  toJSON: {
    transform: (doc, ret) => {
      ret.id = ret._id.toString();
      delete ret._id;
      delete ret.__v;
      return ret;
    },
  },
});

receiptLogSchema.index({ receiptId: 1, timestamp: -1 });
receiptLogSchema.index({ departmentId: 1, timestamp: -1 });
receiptLogSchema.index({ userId: 1, timestamp: -1 });
export const ReceiptLog = mongoose.model('ReceiptLog', receiptLogSchema);
export default ReceiptLog;

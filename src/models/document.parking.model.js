import mongoose from 'mongoose';

const parkingSchema = new mongoose.Schema(
  {
    documentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    parkedAt: { type: Date, default: Date.now, required: true },
    parkingDueDate: { type: Date, required: true },
    remarks: { type: String, required: true, trim: true },
    status: { type: String, enum: ['parked', 'unparked'], default: 'parked', required: true },
    unparkedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

parkingSchema.index(
  { documentId: 1, userId: 1 },
  { unique: true, partialFilterExpression: { status: 'parked' } }
);
parkingSchema.index({ userId: 1, status: 1, parkingDueDate: 1 });

export default mongoose.model('DocumentParking', parkingSchema);

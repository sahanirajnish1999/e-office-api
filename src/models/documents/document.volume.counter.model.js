import mongoose from 'mongoose';

const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: 'Document' },
  sequence: { type: Number, required: true, default: 0 },
}, { versionKey: false });

export const DocumentVolumeCounter = mongoose.model('DocumentVolumeCounter', schema);

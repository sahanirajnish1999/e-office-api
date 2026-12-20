import mongoose from 'mongoose';

// Separate counters leave legacy parent documents untouched.
const schema = new mongoose.Schema({
  _id: { type: mongoose.Schema.Types.ObjectId, ref: 'Document' },
  sequence: { type: Number, required: true, default: 0 },
}, { versionKey: false });

export const DocumentPartCounter = mongoose.model('DocumentPartCounter', schema);

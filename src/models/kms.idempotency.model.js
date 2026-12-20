import mongoose from 'mongoose';

const kmsIdempotencyKeySchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      trim: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    method: {
      type: String,
      required: true,
      uppercase: true,
      trim: true,
    },
    path: {
      type: String,
      required: true,
      trim: true,
    },
    requestHash: {
      type: String,
      required: true,
    },
    responseStatus: {
      type: Number,
      required: true,
    },
    responseBody: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

kmsIdempotencyKeySchema.index(
  { key: 1, userId: 1, method: 1, path: 1 },
  { unique: true }
);
kmsIdempotencyKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const KmsIdempotencyKey = mongoose.model('KmsIdempotencyKey', kmsIdempotencyKeySchema);
export default KmsIdempotencyKey;

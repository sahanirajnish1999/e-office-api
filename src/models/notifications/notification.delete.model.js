import mongoose from 'mongoose';

const notificationDeleteSchema = new mongoose.Schema(
  {
    notificationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Notification',
      required: [true, 'notificationId is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      index: true,
    },
    deletedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Compound unique index: guarantees a user can only record a delete marker once per notification
notificationDeleteSchema.index({ notificationId: 1, userId: 1 }, { unique: true });
notificationDeleteSchema.index({ userId: 1, notificationId: 1 });

export const NotificationDelete = mongoose.model('NotificationDelete', notificationDeleteSchema);
export default NotificationDelete;

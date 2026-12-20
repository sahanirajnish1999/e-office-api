import mongoose from 'mongoose';

export const BREAK_TYPES = ['busy', 'meeting', 'tea_break', 'lunch_break', 'others'];
export const BREAK_COMPLETION_TYPES = [
  'active',
  'resumed_early',
  'completed_on_time',
  'overtime_resumed',
];

const userTimelineSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    departmentId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Department',
      default: null,
    },
    ministryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Ministry',
      default: null,
    },
    breakType: {
      type: String,
      enum: BREAK_TYPES,
      required: true,
      index: true,
    },
    remarks: {
      type: String,
      trim: true,
      maxlength: 500,
      default: '',
    },
    estimatedMinutes: {
      type: Number,
      required: true,
      min: 1,
      max: 480,
    },
    startedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    expectedEndAt: {
      type: Date,
      required: true,
    },
    endedAt: {
      type: Date,
      default: null,
    },
    // Single accurate duration field stored per timeline session
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    completionType: {
      type: String,
      enum: BREAK_COMPLETION_TYPES,
      default: 'active',
    },
    ipAddress: {
      type: String,
      trim: true,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

userTimelineSchema.index({ userId: 1, endedAt: 1 });
userTimelineSchema.index({ userId: 1, startedAt: -1 });
userTimelineSchema.index({ departmentId: 1, startedAt: -1 });

export const UserTimeline = mongoose.model('UserTimeline', userTimelineSchema);
export default UserTimeline;

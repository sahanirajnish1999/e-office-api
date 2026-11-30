import mongoose from 'mongoose';
import { BREAK_TYPES } from './user.timeline.model.js';

export const USER_CURRENT_STATUSES = ['available', ...BREAK_TYPES];
export const SUMMARY_PERIOD_TYPES = ['daily', 'lifetime'];

const categoryStatSchema = new mongoose.Schema(
  {
    count: { type: Number, default: 0, min: 0 },
    durationSeconds: { type: Number, default: 0, min: 0 },
    durationMinutes: { type: Number, default: 0, min: 0 },
  },
  { _id: false }
);

const userTimelineSummarySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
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
    periodType: {
      type: String,
      enum: SUMMARY_PERIOD_TYPES,
      required: true,
    },
    periodKey: {
      type: String,
      required: true,
      trim: true,
    },
    currentStatus: {
      type: String,
      enum: USER_CURRENT_STATUSES,
      default: 'available',
    },
    activeTimelineId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UserTimeline',
      default: null,
    },
    totalBreaksCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalDurationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    totalDurationMinutes: {
      type: Number,
      default: 0,
      min: 0,
    },
    categoryStats: {
      busy: { type: categoryStatSchema, default: () => ({}) },
      meeting: { type: categoryStatSchema, default: () => ({}) },
      tea_break: { type: categoryStatSchema, default: () => ({}) },
      lunch_break: { type: categoryStatSchema, default: () => ({}) },
      others: { type: categoryStatSchema, default: () => ({}) },
    },
  },
  {
    timestamps: true,
  }
);

userTimelineSummarySchema.index({ userId: 1, periodType: 1, periodKey: 1 }, { unique: true });
userTimelineSummarySchema.index({ departmentId: 1, periodType: 1, periodKey: 1 });
userTimelineSummarySchema.index({ ministryId: 1, periodType: 1, periodKey: 1 });

export const UserTimelineSummary = mongoose.model(
  'UserTimelineSummary',
  userTimelineSummarySchema
);
export default UserTimelineSummary;

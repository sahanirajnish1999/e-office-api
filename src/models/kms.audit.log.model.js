import mongoose from 'mongoose';

export const KMS_AUDIT_ACTIONS = [
  'Login',
  'Logout',
  'LoginFailed',
  'TokenRefresh',
  'PreferencesUpdate',
  'ContentTypeChange',
  'FolderChange',
  'DocumentView',
  'DocumentPreview',
  'DocumentDownload',
  'DocumentCreate',
  'DocumentUpdate',
  'DocumentRestore',
  'DocumentDelete',
  'DocumentPermanentDelete',
  'PermissionChange',
  'WorkflowTransition',
];

const kmsAuditLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    action: {
      type: String,
      required: true,
      trim: true,
    },
    entityType: {
      type: String,
      trim: true,
      default: '',
    },
    entityId: {
      type: mongoose.Schema.Types.ObjectId,
      default: null,
    },
    ipAddress: {
      type: String,
      trim: true,
      default: '',
    },
    userAgent: {
      type: String,
      trim: true,
      default: '',
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  {
    versionKey: false,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
  }
);

kmsAuditLogSchema.index({ timestamp: -1 });
kmsAuditLogSchema.index({ entityType: 1, entityId: 1, timestamp: -1 });
kmsAuditLogSchema.index({ userId: 1, action: 1, timestamp: -1 });

export const KmsAuditLog = mongoose.model('KmsAuditLog', kmsAuditLogSchema);
export default KmsAuditLog;

import { KmsContentType } from '../../models/kms/kms.content.type.model.js';
import { KMS_ALLOWED_EXTENSIONS } from '../../middlewares/kms/kms.upload.middleware.js';

export const DEFAULT_KMS_CONTENT_TYPES = [
  {
    contentCode: 'Document',
    name: 'Document',
    structuralType: 'File',
    workflowName: 'kms_workflow',
    allowedExtensions: KMS_ALLOWED_EXTENSIONS,
    isActive: true,
  },
  {
    contentCode: 'OnlineDocument',
    name: 'Online Document',
    structuralType: 'NonFile',
    workflowName: 'kms_workflow',
    allowedExtensions: ['.pdf'],
    isActive: true,
  },
  {
    contentCode: 'Link',
    name: 'Link',
    structuralType: 'NonFile',
    workflowName: 'kms_workflow',
    allowedExtensions: [],
    isActive: true,
  },
  {
    contentCode: 'Notice',
    name: 'Notice',
    structuralType: 'File',
    workflowName: 'Notices_Workflow',
    allowedExtensions: KMS_ALLOWED_EXTENSIONS,
    isActive: true,
  },
  {
    contentCode: 'Folder',
    name: 'Folder',
    structuralType: 'Folderish',
    workflowName: 'Folder Workflow',
    allowedExtensions: [],
    isActive: true,
  },
];

/**
 * Idempotently seeds default KMS Content Types when collection is empty.
 */
export const ensureDefaultKmsContentTypes = async () => {
  const existingCount = await KmsContentType.countDocuments();
  if (existingCount > 0) return;

  await KmsContentType.insertMany(DEFAULT_KMS_CONTENT_TYPES, { ordered: false }).catch(() => {});
};

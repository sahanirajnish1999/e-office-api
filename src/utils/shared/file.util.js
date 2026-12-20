import fs from 'node:fs';
import path from 'node:path';
import { appConfig } from '../../config/app.config.js';

const MIME_EXTENSION_MAP = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/x-icon': 'ico',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

const resolveBaseUploadDir = () => {
  const baseUploadDir = process.env.UPLOAD_PATH || appConfig.uploadDir || 'uploads';
  return path.isAbsolute(baseUploadDir)
    ? baseUploadDir
    : path.join(process.cwd(), baseUploadDir);
};

export const saveBase64File = (
  base64String,
  folderName = 'files',
  originalFileName = null
) => {
  if (typeof base64String !== 'string') {
    throw new Error(
      "Invalid base64 string format. It must start with 'data:[mime-type];base64,'"
    );
  }

  const cleanBase64 = base64String.replace(/\s+/g, '');
  const matches = cleanBase64.match(
    /^data:([a-zA-Z0-9-]+\/[a-zA-Z0-9.+_-]+);base64,(.+)$/
  );

  if (!matches || matches.length !== 3) {
    throw new Error(
      "Invalid base64 string format. It must start with 'data:[mime-type];base64,'"
    );
  }

  const mimeType = matches[1].toLowerCase();
  const base64Data = matches[2];

  let extension = '';
  if (originalFileName && originalFileName.includes('.')) {
    extension = originalFileName.split('.').pop()?.toLowerCase() || '';
  }
  if (!extension) {
    extension = MIME_EXTENSION_MAP[mimeType] || mimeType.split('/')[1] || 'bin';
    if (extension.includes('+')) extension = extension.split('+')[0];
  }

  const buffer = Buffer.from(base64Data, 'base64');

  const uploadDir = path.join(resolveBaseUploadDir(), folderName);
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }

  let baseName = 'file';
  if (originalFileName) {
    const rawName = path.parse(originalFileName).name;
    baseName = rawName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'file';
  }

  const fileName = `${baseName}-${Date.now()}-${Math.round(Math.random() * 1e4)}.${extension}`;
  const filePath = path.join(uploadDir, fileName);
  fs.writeFileSync(filePath, buffer);

  return path.join('/uploads', folderName, fileName).replace(/\\/g, '/');
};

export const saveBase64Image = (
  base64String,
  folderName = 'misc',
  customFileName = null
) => {
  return saveBase64File(base64String, folderName, customFileName);
};

export const deleteImage = (imageUrl) => {
  if (!imageUrl || typeof imageUrl !== 'string' || /^https?:\/\//i.test(imageUrl)) {
    return;
  }
  try {
    const normalized = imageUrl.replace(/\\/g, '/');
    const relativePath = normalized.startsWith('/') ? normalized.slice(1) : normalized;
    const baseUploadDir = resolveBaseUploadDir();
    const subPath = relativePath.startsWith('uploads/')
      ? relativePath.slice('uploads/'.length)
      : relativePath;

    const filePath = path.resolve(baseUploadDir, subPath);
    const resolvedBase = path.resolve(baseUploadDir);
    if (!filePath.startsWith(`${resolvedBase}${path.sep}`)) {
      return;
    }

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.error('Error deleting image:', err.message);
  }
};

/**
 * Moves an uploaded file from the root uploads directory into an organized document folder:
 * uploads/uploaded-files/<documentId>/<subfolder>/<filename>
 *
 * @param {string} tempFilePath - Original file path on disk (from multer)
 * @param {string|import('mongoose').Types.ObjectId} documentId - Document ID
 * @param {'files'|'logo'|'replica'} subfolder - Target subfolder
 * @returns {{ destPath: string, filename: string, fileUrl: string } | null}
 */
export const moveToDocumentFolder = (tempFilePath, documentId, subfolder) => {
  if (!tempFilePath || !fs.existsSync(tempFilePath)) {
    return null;
  }

  const baseUploadDir = path.resolve(process.cwd(), appConfig.uploadDir || 'uploads');
  const targetDir = path.join(baseUploadDir, 'uploaded-files', documentId.toString(), subfolder);

  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const filename = path.basename(tempFilePath);
  const destPath = path.join(targetDir, filename);

  fs.renameSync(tempFilePath, destPath);

  const fileUrl = `/uploads/uploaded-files/${documentId.toString()}/${subfolder}/${filename}`;

  return {
    destPath,
    filename,
    fileUrl,
  };
};

/**
 * Permanently removes the entire document folder:
 * uploads/uploaded-files/<documentId>/
 *
 * @param {string|import('mongoose').Types.ObjectId} documentId
 */
export const removeDocumentFolder = (documentId) => {
  if (!documentId) return;
  const baseUploadDir = path.resolve(process.cwd(), appConfig.uploadDir || 'uploads');
  const docFolder = path.join(baseUploadDir, 'uploaded-files', documentId.toString());

  if (fs.existsSync(docFolder)) {
    try {
      fs.rmSync(docFolder, { recursive: true, force: true });
    } catch (err) {
      console.warn(`Warning deleting document folder ${documentId}:`, err.message);
    }
  }
};

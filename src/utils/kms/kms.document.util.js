import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { appConfig } from '../../config/app.config.js';

const resolveKmsUploadBase = () =>
  path.resolve(process.cwd(), appConfig.uploadDir || 'uploads', 'kms');

export const normalizeStringList = (raw) => {
  if (!raw) return [];
  let items = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        items = Array.isArray(parsed) ? parsed : [trimmed];
      } catch {
        items = trimmed.split(',');
      }
    } else if (trimmed.includes(',')) {
      items = trimmed.split(',');
    } else {
      items = [trimmed];
    }
  }
  return [...new Set(items.map((v) => String(v || '').trim()).filter(Boolean))];
};

export const normalizeObjectIdList = (raw, excludeId = null) => {
  const list = normalizeStringList(raw);
  const excludeStr = excludeId ? excludeId.toString() : null;
  const valid = [];
  const seen = new Set();

  for (const item of list) {
    if (!mongoose.Types.ObjectId.isValid(item)) continue;
    if (excludeStr && item === excludeStr) continue;
    if (!seen.has(item)) {
      seen.add(item);
      valid.push(new mongoose.Types.ObjectId(item));
    }
  }
  return valid;
};

export const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isValidHttpUrl = (raw) => {
  if (!raw || typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
};

export const sanitizeOnlineHtml = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/javascript:/gi, '')
    .trim();
};

export const resolvePreviewTypeFromFile = (originalName = '', mimeType = '') => {
  const ext = path.extname(originalName).toLowerCase();
  const mime = String(mimeType).toLowerCase();
  if (ext === '.pdf' || mime === 'application/pdf') return 'pdf';
  if (['.jpeg', '.gif'].includes(ext) || mime.startsWith('image/')) return 'image';
  if (ext === '.txt' || mime === 'text/plain') return 'text';
  return 'none';
};

export const derivePreviewMeta = ({ docId, type, externalUrl = '', attachment = null }) => {
  const idStr = docId.toString();
  if (type === 'Link') {
    return {
      fileName: '',
      downloadUrl: '',
      previewUrl: externalUrl || '',
      previewType: 'link',
      mimeType: 'text/uri-list',
    };
  }

  if (attachment) {
    return {
      fileName: attachment.originalName || attachment.fileName || '',
      downloadUrl: `/api/kms/documents/${idStr}/file?download=true`,
      previewUrl: `/api/kms/documents/${idStr}/file`,
      previewType: resolvePreviewTypeFromFile(attachment.originalName, attachment.mimeType),
      mimeType: attachment.mimeType || '',
    };
  }

  if (type === 'OnlineDocument') {
    return {
      fileName: '',
      downloadUrl: '',
      previewUrl: '',
      previewType: 'html',
      mimeType: 'text/html',
    };
  }

  return {
    fileName: '',
    downloadUrl: '',
    previewUrl: '',
    previewType: 'none',
    mimeType: '',
  };
};

export const moveKmsFileToDocFolder = (tempFilePath, documentId) => {
  if (!tempFilePath || !fs.existsSync(tempFilePath)) return null;
  const targetDir = path.join(resolveKmsUploadBase(), documentId.toString());
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const fileName = path.basename(tempFilePath);
  const destPath = path.join(targetDir, fileName);
  if (fs.existsSync(destPath)) {
    const error = new Error('An attachment with this stored file name already exists');
    error.code = 'EEXIST';
    throw error;
  }
  fs.renameSync(tempFilePath, destPath);
  return { fileName, destPath };
};

export const removeKmsDocFolder = (documentId) => {
  const docDir = path.join(resolveKmsUploadBase(), documentId.toString());
  if (fs.existsSync(docDir)) {
    fs.rmSync(docDir, { recursive: true, force: true });
  }
};

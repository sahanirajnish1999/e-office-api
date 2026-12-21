import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { appConfig } from '../../config/app.config.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const escapeXml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const getInitials = (name) => {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'ES';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

const formatStampDate = (date) => {
  const d = date instanceof Date ? date : new Date(date || Date.now());
  const day = String(d.getDate()).padStart(2, '0');
  const month = MONTHS[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
};

/**
 * Generates an e-signed digital signature stamp PNG for a verified DocumentSignature.
 *
 * @returns {Promise<string>} Public URL path under /uploads/...
 */
export const generateSignatureStampPng = async ({
  documentId,
  signatureId,
  signerName = 'Authorized Signatory',
  designation = '',
  employeeId = '',
  ministryName = '',
  signatoryLabel = 'Executive Signatory',
  signedAt = new Date(),
  outputDirectory = null,
}) => {
  const safeName = escapeXml(signerName || 'Authorized Signatory');
  const initials = escapeXml(getInitials(signerName));
  const stampDate = escapeXml(formatStampDate(signedAt));
  const year = (signedAt instanceof Date ? signedAt : new Date(signedAt)).getFullYear();

  const designationLine = [designation, employeeId].filter(Boolean).join(' · ') || 'Authorized Officer';
  const organizationLine = [ministryName, signatoryLabel].filter(Boolean).join(' · ') || signatoryLabel;
  const authCode = employeeId ? `${employeeId}-SIGN-${year}` : `${signatureId}-SIGN-${year}`;

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="920" height="270" viewBox="0 0 920 270">
  <rect x="6" y="6" width="908" height="258" rx="22" ry="22" fill="#FFFFFF" stroke="#2E9A68" stroke-width="4" />

  <!-- Subtle right-side emblem watermark -->
  <g transform="translate(760, 42)" fill="none" stroke="#E8ECEA" stroke-width="2.5">
    <ellipse cx="48" cy="34" rx="20" ry="22" />
    <ellipse cx="22" cy="48" rx="14" ry="18" />
    <ellipse cx="74" cy="48" rx="14" ry="18" />
    <rect x="16" y="74" width="64" height="26" rx="4" />
    <circle cx="48" cy="118" r="14" />
    <path d="M12 138 H84" stroke-width="3" />
    <text x="48" y="158" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#E4E9E6" stroke="none">सत्यमेव जयते</text>
  </g>

  <!-- Left dashed circular stamp -->
  <circle cx="118" cy="135" r="76" fill="#FFFFFF" stroke="#2E9A68" stroke-width="4" stroke-dasharray="6 5" />
  <text x="118" y="102" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="16" font-weight="600" fill="#1F6F4E" letter-spacing="1">E-SIGNED</text>
  <text x="118" y="142" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="32" font-weight="700" fill="#1A5E42">${initials}</text>
  <text x="118" y="170" text-anchor="middle" font-family="Menlo, Monaco, Consolas, monospace" font-size="14" fill="#236E4E">${stampDate}</text>

  <!-- Signer details -->
  <text x="234" y="88" font-family="Georgia, 'Times New Roman', serif" font-size="34" font-style="italic" font-weight="700" fill="#1B6647">${safeName}</text>
  <text x="234" y="136" font-family="Helvetica, Arial, sans-serif" font-size="23" font-weight="500" fill="#1F6B4B">${escapeXml(designationLine)}</text>
  <text x="234" y="176" font-family="Menlo, Monaco, Consolas, monospace" font-size="19" fill="#2E7D5B">${escapeXml(organizationLine)}</text>
  <text x="234" y="216" font-family="Menlo, Monaco, Consolas, monospace" font-size="19" fill="#2E7D5B">Authentication ID: ${escapeXml(authCode)}</text>
</svg>`.trim();

  const baseUploadDir = path.resolve(process.cwd(), appConfig.uploadDir || 'uploads');
  const targetDir = outputDirectory || path.join(baseUploadDir, 'uploaded-files', documentId.toString(), 'signatures');
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  const filename = `${signatureId.toString()}.png`;
  const destPath = path.join(targetDir, filename);

  await sharp(Buffer.from(svg)).png().toFile(destPath);

  if (outputDirectory) return destPath;

  return `/uploads/uploaded-files/${documentId.toString()}/signatures/${filename}`;
};

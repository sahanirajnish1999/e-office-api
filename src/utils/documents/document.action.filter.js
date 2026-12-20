import { escapeRegex } from '../kms/kms.document.util.js';

// Preserve case-insensitive partial matching for each action.
export const buildDocumentActionFilter = (action) => {
  if (typeof action !== 'string' && !Array.isArray(action)) return null;
  const values = (Array.isArray(action) ? action.join(',') : action).split(',');
  const patterns = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed) patterns.push(new RegExp(escapeRegex(trimmed), 'i'));
  }
  if (!patterns.length) return null;
  return patterns.length === 1 ? patterns[0] : { $in: patterns };
};

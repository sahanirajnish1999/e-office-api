import mongoose from 'mongoose';
import { escapeRegex } from './kms.document.util.js';

/**
 * Extracts caller user ID string/ObjectId consistently from req.user.
 */
export const getRequestUserId = (user) => user?.id || user?._id || null;

/**
 * Strictly parses a 24-hex ObjectId string or ObjectId instance; returns null otherwise.
 */
export const parseObjectId = (value) => {
  if (!value) return null;
  if (value instanceof mongoose.Types.ObjectId) return value;
  const trimmed = String(value).trim();
  if (!trimmed || !/^[0-9a-fA-F]{24}$/.test(trimmed) || !mongoose.Types.ObjectId.isValid(trimmed)) {
    return null;
  }
  return new mongoose.Types.ObjectId(trimmed);
};

/**
 * Casts valid ObjectId inputs to ObjectId and returns raw value otherwise (safe for auth/mock user IDs).
 */
export const toObjectId = (value) => parseObjectId(value) || value;

/**
 * Builds an escaped case-insensitive RegExp from non-empty user input, or null.
 */
export const buildRegexFilter = (value, { exact = false } = {}) => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return null;
  const escaped = escapeRegex(trimmed);
  return new RegExp(exact ? `^${escaped}$` : escaped, 'i');
};

/**
 * Assigns case-insensitive regex filters onto targetFilter for each non-empty [field, value, exact] entry.
 */
export const applyRegexFilters = (targetFilter, entries = []) => {
  for (const [field, value, exact = false] of entries) {
    const regex = buildRegexFilter(value, { exact });
    if (regex) targetFilter[field] = regex;
  }
  return targetFilter;
};

/**
 * Builds an $or text-search match clause across multiple schema fields plus optional extra clauses.
 */
export const buildTextSearchOrClause = (searchText, fields = [], extraClauses = []) => {
  const regex = buildRegexFilter(searchText);
  if (!regex) return null;
  const orClauses = fields.map((field) => ({ [field]: regex }));
  if (extraClauses.length > 0) {
    orClauses.push(...extraClauses);
  }
  return orClauses.length > 0 ? { $or: orClauses } : null;
};

/**
 * Parses optional from/to ISO date inputs into a MongoDB { $gte, $lte } range filter, or null.
 */
export const parseDateRange = (fromValue, toValue) => {
  const range = {};
  if (fromValue) {
    const fromDate = new Date(fromValue);
    if (!Number.isNaN(fromDate.getTime())) range.$gte = fromDate;
  }
  if (toValue) {
    const toDate = new Date(toValue);
    if (!Number.isNaN(toDate.getTime())) range.$lte = toDate;
  }
  return Object.keys(range).length > 0 ? range : null;
};

/**
 * Safely merges non-empty MongoDB $match objects with $and only when needed.
 */
export const combineMatchClauses = (...clauses) => {
  const valid = clauses.filter((clause) => clause && Object.keys(clause).length > 0);
  if (valid.length === 0) return {};
  if (valid.length === 1) return valid[0];
  return { $and: valid };
};

/**
 * Builds a validated MongoDB $sort stage with an allowlist and deterministic _id tie-breaker.
 */
export const buildKmsSortStage = (
  query = {},
  {
    allowedFields = ['updatedAt'],
    defaultField = 'updatedAt',
    defaultOrder = 'desc',
    tieBreaker = '_id',
  } = {}
) => {
  const rawField = String(query?.sortBy || '').trim();
  const safeField = allowedFields.includes(rawField) ? rawField : defaultField;
  const rawOrder = String(query?.sortOrder || defaultOrder).trim().toLowerCase();
  const sortDirection = rawOrder === 'asc' ? 1 : -1;

  const sortSpec = { [safeField]: sortDirection };
  if (tieBreaker && tieBreaker !== safeField) {
    sortSpec[tieBreaker] = -1;
  }
  return { $sort: sortSpec };
};

/**
 * Builds a projected $lookup stage for single-reference population in aggregation pipelines.
 */
export const buildSingleLookupStage = ({ from, localField, as, project }) => ({
  $lookup: {
    from,
    localField,
    foreignField: '_id',
    pipeline: [{ $project: project }],
    as,
  },
});

/**
 * Builds standard $facet pagination stage ($skip/$limit + item stages + $count).
 */
export const buildFacetPaginationStage = ({
  skip = 0,
  limit = 20,
  itemStages = [],
  countKey = 'totalCount',
  countField = 'count',
} = {}) => ({
  $facet: {
    items: [{ $skip: skip }, { $limit: limit }, ...itemStages],
    [countKey]: [{ $count: countField }],
  },
});

/**
 * Extracts { items, total } from standard KMS $facet aggregation results.
 */
export const extractPaginatedFacetResult = (
  aggResult,
  { itemsKey = 'items', countKey = 'totalCount' } = {}
) => {
  const root = Array.isArray(aggResult) ? aggResult[0] : aggResult;
  const items = root?.[itemsKey] || [];
  const countDoc = root?.[countKey]?.[0];
  const total = countDoc?.count ?? countDoc?.total ?? 0;
  return { items, total };
};

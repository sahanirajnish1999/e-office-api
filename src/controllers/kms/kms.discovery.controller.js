import { KmsDocument } from '../../models/kms/kms.document.model.js';
import { KmsDocumentContent } from '../../models/kms/kms.document.content.model.js';
import { KmsFolder } from '../../models/kms/kms.folder.model.js';
import {
  getKmsPagination,
  sendKmsSuccess,
  sendKmsPaginated,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import { normalizeStringList } from '../../utils/kms/kms.document.util.js';
import {
  getRequestUserId,
  parseObjectId,
  buildRegexFilter,
  applyRegexFilters,
  buildTextSearchOrClause,
  parseDateRange,
  combineMatchClauses,
  buildKmsSortStage,
  buildSingleLookupStage,
  buildFacetPaginationStage,
  extractPaginatedFacetResult,
} from '../../utils/kms/kms.query.util.js';
import {
  isKmsAdmin,
  resolveUserShareTargets,
  buildDocumentAclMatch,
  buildFolderAclMatch,
} from '../../services/kms/kms.acl.service.js';

const ONLINE_DOCUMENT_RAW_TYPES = ['OnlineDocument', 'online-document', 'Online Document', 'online'];
const LINK_RAW_TYPES = ['Link', 'link'];
const ALLOWED_SEARCH_SCOPES = new Set(['all', 'document', 'folder', 'online', 'online-document', 'link']);
const ALLOWED_SEARCH_SORT_FIELDS = ['updatedAt', 'title', 'status', 'type'];
const ALLOWED_FACET_MODES = new Set(['all', 'type', 'organisation', 'audience', 'language', 'time']);

const SCOPE_TO_DOCUMENT_TYPE_FILTER = {
  link: { type: { $in: LINK_RAW_TYPES } },
  online: { type: { $in: ONLINE_DOCUMENT_RAW_TYPES } },
  'online-document': { type: { $in: ONLINE_DOCUMENT_RAW_TYPES } },
  document: { type: { $nin: [...ONLINE_DOCUMENT_RAW_TYPES, ...LINK_RAW_TYPES] } },
};

const VALUE_FACET_CONFIG = {
  types: { byKey: 'type', field: 'type' },
  organisations: { byKey: 'organisation', field: 'organisation', nonEmpty: true },
  audiences: { byKey: 'audience', field: 'audience', unwind: true },
  languages: { byKey: 'language', field: 'language', nonEmpty: true },
};

const resolveDocumentTypeFilterClause = (rawType) => {
  const cleanType = String(rawType || '').trim();
  if (!cleanType) return null;

  const lowerType = cleanType.toLowerCase();
  if (lowerType === 'link') return { type: { $in: LINK_RAW_TYPES } };
  if (['online-document', 'onlinedocument', 'online document', 'online'].includes(lowerType)) {
    return { type: { $in: ONLINE_DOCUMENT_RAW_TYPES } };
  }
  if (lowerType === 'document') {
    return { type: { $nin: [...ONLINE_DOCUMENT_RAW_TYPES, ...LINK_RAW_TYPES] } };
  }
  return { type: cleanType };
};

const buildDocumentSearchProjectStage = () => ({
  $project: {
    _id: 1,
    title: '$title',
    status: '$status',
    type: {
      $switch: {
        branches: [
          {
            case: { $eq: [{ $toLower: { $ifNull: ['$type', ''] } }, 'link'] },
            then: 'link',
          },
          {
            case: {
              $in: [
                { $toLower: { $ifNull: ['$type', ''] } },
                ['onlinedocument', 'online-document', 'online document', 'online'],
              ],
            },
            then: 'online-document',
          },
        ],
        default: 'document',
      },
    },
    collectionRefId: '$collectionId',
    createdById: '$createdBy',
    updatedAt: '$updatedAt',
  },
});

const buildFolderSearchProjectStage = () => ({
  $project: {
    _id: 1,
    title: '$name',
    status: '$status',
    type: { $literal: 'folder' },
    collectionRefId: '$parentFolderId',
    createdById: '$createdBy',
    updatedAt: '$updatedAt',
  },
});

const buildSearchPaginationFacetStage = ({ skip, limit, folderCollectionName }) =>
  buildFacetPaginationStage({
    skip,
    limit,
    itemStages: [
      buildSingleLookupStage({
        from: folderCollectionName,
        localField: 'collectionRefId',
        as: 'collectionDoc',
        project: { _id: 1, name: 1, repositoryType: 1 },
      }),
      buildSingleLookupStage({
        from: 'users',
        localField: 'createdById',
        as: 'createdByDoc',
        project: { _id: 1, name: 1, email: 1 },
      }),
      {
        $project: {
          _id: 1,
          title: 1,
          status: 1,
          type: 1,
          collection: { $ifNull: [{ $arrayElemAt: ['$collectionDoc', 0] }, null] },
          createdBy: { $ifNull: [{ $arrayElemAt: ['$createdByDoc', 0] }, null] },
          updatedAt: 1,
        },
      },
    ],
  });

const buildValueFacetStages = ({ field, nonEmpty = false, unwind = false }) => [
  ...(nonEmpty ? [{ $match: { [field]: { $ne: '' } } }] : []),
  ...(unwind ? [{ $unwind: `$${field}` }] : []),
  { $group: { _id: `$${field}`, count: { $sum: 1 } } },
  { $project: { _id: 0, value: '$_id', count: 1 } },
  { $sort: { count: -1, value: 1 } },
];

/**
 * GET /api/kms/search
 * Unified Quick Search (?q=..., min 3 chars), folder-scoped search (?folderId=...), & 12-field Advance Search (Fig. 18).
 */
export const searchKms = async (req, res, next) => {
  try {
    if (req.query.mode === 'browse') {
      return await browseKmsFacets(req, res, next);
    }

    const {
      q,
      scope = 'all',
      folderId,
      includeSubfolders = 'true',
      sortBy = 'updatedAt',
      sortOrder = 'desc',
      title,
      description,
      type,
      category,
      language,
      audience,
      referenceNo,
      referenceNumber,
      keywords,
      organisation,
      createdFrom,
      createdTo,
      modifiedFrom,
      modifiedTo,
    } = req.query;

    if (!ALLOWED_SEARCH_SCOPES.has(scope)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'scope must be one of: all, document, folder, online, online-document, link',
      });
    }

    const cleanFolderId = folderId !== undefined ? String(folderId).trim() : '';
    const folderObjectId = cleanFolderId ? parseObjectId(cleanFolderId) : null;
    if (cleanFolderId && !folderObjectId) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid folderId format',
      });
    }

    const rawQ = String(q || '').trim();
    if (q !== undefined && rawQ.length > 0 && rawQ.length < 3) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Minimum three characters are required for search',
      });
    }

    const refValue = referenceNo || referenceNumber;
    const hasAdvancedFilter = Boolean(
      cleanFolderId ||
        title ||
        description ||
        type ||
        category ||
        language ||
        audience ||
        refValue ||
        keywords ||
        organisation ||
        createdFrom ||
        createdTo ||
        modifiedFrom ||
        modifiedTo
    );

    if (!rawQ && !hasAdvancedFilter) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Please enter/select at least one field',
      });
    }

    const { page, limit, skip } = getKmsPagination(req.query, 20, 100);
    const sortStage = buildKmsSortStage(
      { sortBy, sortOrder },
      { allowedFields: ALLOWED_SEARCH_SORT_FIELDS, defaultField: 'updatedAt', defaultOrder: 'desc' }
    );

    const rawType = String(type || '').trim();
    const categoryObjectId = category ? parseObjectId(category) : null;
    const isFolderTypeFilter = rawType.toLowerCase() === 'folder';
    const isCategorySubtype = Boolean(category && !categoryObjectId);
    const hasDocOnlyFilters = Boolean(
      language || audience || refValue || keywords || organisation || isCategorySubtype
    );

    const shouldSearchDocs = scope !== 'folder' && !isFolderTypeFilter;
    const shouldSearchFolders =
      (scope === 'all' || scope === 'folder') && (!rawType || isFolderTypeFilter) && !hasDocOnlyFilters;

    if (!shouldSearchDocs && !shouldSearchFolders) {
      return sendKmsPaginated(res, { page, limit });
    }

    const userId = getRequestUserId(req.user);
    const admin = isKmsAdmin(req.user);
    const qRegex = buildRegexFilter(rawQ);
    const recursiveFolderSearch = String(includeSubfolders).toLowerCase() !== 'false';

    const [shareTargets, contentHits, folderScopeDocs] = await Promise.all([
      admin ? Promise.resolve({ sharedDocIds: [], sharedFolderIds: [] }) : resolveUserShareTargets(userId),
      shouldSearchDocs && qRegex
        ? KmsDocumentContent.find({ onlineContent: qRegex }).select('documentId').limit(50).lean()
        : Promise.resolve([]),
      folderObjectId
        ? KmsFolder.find(
            recursiveFolderSearch
              ? { isDeleted: false, $or: [{ _id: folderObjectId }, { ancestors: folderObjectId }] }
              : { _id: folderObjectId, isDeleted: false }
          )
            .select('_id')
            .lean()
        : Promise.resolve(null),
    ]);

    let scopedFolderIds = null;
    if (folderObjectId) {
      const matchedTargetIds = Array.isArray(folderScopeDocs) ? folderScopeDocs.map((f) => f._id) : [];
      if (!matchedTargetIds.some((id) => String(id) === cleanFolderId)) {
        return sendKmsPaginated(res, { page, limit });
      }
      scopedFolderIds = recursiveFolderSearch ? matchedTargetIds : [folderObjectId];
    }

    const docAcl = buildDocumentAclMatch(req.user, shareTargets);
    const folderAcl = buildFolderAclMatch(req.user, shareTargets);
    const createdRange = parseDateRange(createdFrom, createdTo);
    const modifiedRange = parseDateRange(modifiedFrom, modifiedTo);
    const folderCollectionName = KmsFolder.collection?.name || 'kmsfolders';

    let finalDocMatch = null;
    if (shouldSearchDocs) {
      const docFilter = applyRegexFilters(
        { isDeleted: false },
        [
          ['title', title],
          ['description', description],
          ['language', language, true],
          ['organisation', organisation],
          ['referenceNo', refValue],
        ]
      );

      if (audience) {
        const audienceList = normalizeStringList(audience);
        if (audienceList.length > 0) docFilter.audience = { $in: audienceList };
      }
      if (keywords) {
        const keywordList = normalizeStringList(keywords).map((k) => k.toLowerCase());
        if (keywordList.length > 0) docFilter.keywords = { $in: keywordList };
      }
      if (createdRange) docFilter.createdAt = createdRange;
      if (modifiedRange) docFilter.updatedAt = modifiedRange;

      const docExtraClauses = [
        scopedFolderIds ? { collectionId: { $in: scopedFolderIds } } : null,
        SCOPE_TO_DOCUMENT_TYPE_FILTER[scope] || null,
        resolveDocumentTypeFilterClause(rawType),
        category
          ? categoryObjectId
            ? { collectionId: categoryObjectId }
            : { type: String(category).trim() }
          : null,
      ];

      const contentMatchDocIds = contentHits.map((c) => c.documentId);
      const docQueryClause = buildTextSearchOrClause(
        rawQ,
        ['title', 'description', 'referenceNo', 'keywords', 'author', 'organisation'],
        contentMatchDocIds.length > 0 ? [{ _id: { $in: contentMatchDocIds } }] : []
      );

      finalDocMatch = combineMatchClauses(docFilter, ...docExtraClauses, docQueryClause, docAcl);
    }

    let finalFolderMatch = null;
    if (shouldSearchFolders) {
      const folderFilter = applyRegexFilters(
        { isDeleted: false },
        [
          ['name', title],
          ['description', description],
        ]
      );
      if (createdRange) folderFilter.createdAt = createdRange;
      if (modifiedRange) folderFilter.updatedAt = modifiedRange;

      const folderExtraClauses = [
        folderObjectId
          ? recursiveFolderSearch
            ? { ancestors: folderObjectId }
            : { parentFolderId: folderObjectId }
          : null,
        categoryObjectId ? { parentFolderId: categoryObjectId } : null,
      ];

      const folderQueryClause = buildTextSearchOrClause(rawQ, ['name', 'description', 'path']);
      finalFolderMatch = combineMatchClauses(folderFilter, ...folderExtraClauses, folderQueryClause, folderAcl);
    }

    const paginationFacet = buildSearchPaginationFacetStage({
      skip,
      limit,
      folderCollectionName,
    });

    let aggResult;
    if (shouldSearchDocs && shouldSearchFolders) {
      aggResult = await KmsDocument.aggregate([
        { $match: finalDocMatch },
        buildDocumentSearchProjectStage(),
        {
          $unionWith: {
            coll: folderCollectionName,
            pipeline: [{ $match: finalFolderMatch }, buildFolderSearchProjectStage()],
          },
        },
        sortStage,
        paginationFacet,
      ]);
    } else if (shouldSearchDocs) {
      aggResult = await KmsDocument.aggregate([
        { $match: finalDocMatch },
        buildDocumentSearchProjectStage(),
        sortStage,
        paginationFacet,
      ]);
    } else {
      aggResult = await KmsFolder.aggregate([
        { $match: finalFolderMatch },
        buildFolderSearchProjectStage(),
        sortStage,
        paginationFacet,
      ]);
    }

    const { items, total } = extractPaginatedFacetResult(aggResult);
    return sendKmsPaginated(res, { items, total, page, limit });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /api/kms/search?mode=browse
 * Browse facets grouped by Document Type, Organisation, Audience, Language & Time in one aggregation pass.
 */
const browseKmsFacets = async (req, res, next) => {
  try {
    const { by = 'all', repositoryType } = req.query;
    if (!ALLOWED_FACET_MODES.has(by)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'by must be one of: all, type, organisation, audience, language, time',
      });
    }

    const userId = getRequestUserId(req.user);
    const admin = isKmsAdmin(req.user);
    const shareTargets = admin ? { sharedDocIds: [], sharedFolderIds: [] } : await resolveUserShareTargets(userId);
    const aclMatch = buildDocumentAclMatch(req.user, shareTargets);

    const baseFilter = { isDeleted: false };
    if (repositoryType && ['central', 'personal'].includes(repositoryType)) {
      baseFilter.repositoryType = repositoryType;
    }

    const facetStages = {};
    for (const [facetName, config] of Object.entries(VALUE_FACET_CONFIG)) {
      if (by === 'all' || by === config.byKey) {
        facetStages[facetName] = buildValueFacetStages(config);
      }
    }

    if (by === 'all' || by === 'time') {
      const now = Date.now();
      const d7 = new Date(now - 7 * 86400000);
      const d30 = new Date(now - 30 * 86400000);
      const d90 = new Date(now - 90 * 86400000);
      facetStages.timeBuckets = [
        {
          $group: {
            _id: {
              $switch: {
                branches: [
                  { case: { $gte: ['$updatedAt', d7] }, then: 'last_7_days' },
                  { case: { $gte: ['$updatedAt', d30] }, then: 'last_30_days' },
                  { case: { $gte: ['$updatedAt', d90] }, then: 'last_90_days' },
                ],
                default: 'older',
              },
            },
            count: { $sum: 1 },
          },
        },
        { $project: { _id: 0, bucket: '$_id', count: 1 } },
      ];
    }

    const [facets] = await KmsDocument.aggregate([
      { $match: combineMatchClauses(baseFilter, aclMatch) },
      { $facet: facetStages },
    ]);

    return sendKmsSuccess(res, { data: facets || {} });
  } catch (err) {
    return next(err);
  }
};

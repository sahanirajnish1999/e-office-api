import mongoose from 'mongoose';
import { User } from '../../models/users/user.model.js';
import { Department } from '../../models/organization/department.model.js';
import {
  KmsContentType,
  KMS_STRUCTURAL_TYPES,
  KMS_WORKFLOW_NAMES,
} from '../../models/kms/kms.content.type.model.js';
import { KMS_LANDING_PAGES } from '../../models/kms/kms.schemas.js';
import { ensureDefaultKmsContentTypes } from '../../utils/kms/kms.seed.util.js';
import {
  getKmsPagination,
  buildKmsMeta,
  sendKmsSuccess,
  sendKmsError,
} from '../../utils/kms/kms.response.util.js';
import { recordKmsAudit } from '../../services/kms/kms.audit.service.js';
import { isValidObjectId } from '../../utils/shared/validator.util.js';

const fetchUserKmsPreferences = async (userId) => {
  const user = await User.findById(userId).select('kmsPreferences').lean();
  return {
    language: user?.kmsPreferences?.language || 'english',
    landingPage: user?.kmsPreferences?.landingPage || 'Dashboard',
  };
};

const fetchDepartmentTree = async (ministryId) => {
  const filter = { isActive: { $ne: false } };
  if (ministryId && isValidObjectId(ministryId)) {
    filter.ministryId = new mongoose.Types.ObjectId(ministryId);
  }

  const departments = await Department.find(filter)
    .select('name code type parentDepartmentId ministryId headUserId isActive')
    .sort({ name: 1 })
    .lean();

  const byId = new Map();
  const roots = [];

  for (const dept of departments) {
    byId.set(dept._id.toString(), { ...dept, children: [] });
  }

  for (const dept of byId.values()) {
    const parentKey = dept.parentDepartmentId ? dept.parentDepartmentId.toString() : null;
    if (parentKey && byId.has(parentKey)) {
      byId.get(parentKey).children.push(dept);
    } else {
      roots.push(dept);
    }
  }

  return roots;
};

export const updateKmsPreferences = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;
    const { language, landingPage } = req.body || {};

    if (language === undefined && landingPage === undefined) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'Provide at least one preference field: language or landingPage',
      });
    }

    const updates = {};
    if (language !== undefined) {
      const cleanLang = String(language).trim().toLowerCase();
      if (!cleanLang) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'language cannot be empty',
          details: [{ field: 'language', issue: 'empty_value' }],
        });
      }
      updates['kmsPreferences.language'] = cleanLang;
    }

    if (landingPage !== undefined) {
      if (!KMS_LANDING_PAGES.includes(landingPage)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: `Invalid landingPage. Allowed: ${KMS_LANDING_PAGES.join(', ')}`,
          details: [{ field: 'landingPage', issue: 'invalid_enum' }],
        });
      }
      updates['kmsPreferences.landingPage'] = landingPage;
    }

    const updated = await User.findByIdAndUpdate(
      userId,
      { $set: updates },
      { new: true, runValidators: true }
    )
      .select('kmsPreferences')
      .lean();

    await recordKmsAudit({
      user: req.user,
      action: 'PreferencesUpdate',
      entityType: 'User',
      entityId: userId,
      metadata: updates,
      req,
    });

    return sendKmsSuccess(res, {
      message: 'KMS preferences updated successfully',
      data: {
        language: updated?.kmsPreferences?.language || 'english',
        landingPage: updated?.kmsPreferences?.landingPage || 'Dashboard',
      },
    });
  } catch (error) {
    return next(error);
  }
};

export const listKmsContentTypes = async (req, res, next) => {
  try {
    await ensureDefaultKmsContentTypes();

    const { page, limit, skip } = getKmsPagination(req.query, 50, 100);
    const match = {};
    if (req.query.isActive !== undefined) {
      match.isActive = String(req.query.isActive).toLowerCase() === 'true';
    }
    if (req.query.structuralType && KMS_STRUCTURAL_TYPES.includes(req.query.structuralType)) {
      match.structuralType = req.query.structuralType;
    }

    const includeSet = new Set(
      String(req.query.include || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    const includeAll = includeSet.has('all');
    const wantPrefs = includeAll || includeSet.has('preferences');
    const wantDepts = includeAll || includeSet.has('departments');

    const userId = req.user.id || req.user._id;
    const [aggRes, preferences, departmentTree] = await Promise.all([
      KmsContentType.aggregate([
        { $match: match },
        {
          $facet: {
            totalCount: [{ $count: 'total' }],
            items: [
              { $sort: { name: 1 } },
              { $skip: skip },
              { $limit: limit },
              { $project: { __v: 0 } },
            ],
          },
        },
      ]),
      wantPrefs ? fetchUserKmsPreferences(userId) : Promise.resolve(null),
      wantDepts ? fetchDepartmentTree(req.query.ministryId) : Promise.resolve(null),
    ]);

    const result = aggRes?.[0];
    const total = result?.totalCount?.[0]?.total || 0;
    const items = result?.items || [];

    if (wantPrefs || wantDepts) {
      const data = { contentTypes: items };
      if (wantPrefs) data.preferences = preferences;
      if (wantDepts) data.departmentTree = departmentTree;
      return sendKmsSuccess(res, {
        message: 'KMS configuration retrieved successfully',
        data,
        meta: buildKmsMeta({ total, page, limit }),
      });
    }

    return sendKmsSuccess(res, {
      message: 'Content types retrieved successfully',
      data: items,
      meta: buildKmsMeta({ total, page, limit }),
    });
  } catch (error) {
    return next(error);
  }
};

export const createKmsContentType = async (req, res, next) => {
  try {
    const {
      contentCode,
      name,
      structuralType,
      workflowName = 'kms_workflow',
      allowedExtensions = [],
      isActive = true,
    } = req.body || {};

    if (!contentCode || !name || !structuralType) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'contentCode, name, and structuralType are required',
      });
    }

    if (!KMS_STRUCTURAL_TYPES.includes(structuralType)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Invalid structuralType. Allowed: ${KMS_STRUCTURAL_TYPES.join(', ')}`,
      });
    }

    if (!KMS_WORKFLOW_NAMES.includes(workflowName)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: `Invalid workflowName. Allowed: ${KMS_WORKFLOW_NAMES.join(', ')}`,
      });
    }

    const normalizedExtensions = Array.isArray(allowedExtensions)
      ? [...new Set(allowedExtensions.map((ext) => String(ext).trim().toLowerCase()).filter(Boolean))]
      : [];

    const created = await KmsContentType.create({
      contentCode: String(contentCode).trim(),
      name: String(name).trim(),
      structuralType,
      workflowName,
      allowedExtensions: normalizedExtensions,
      isActive: Boolean(isActive),
      createdBy: req.user.id || req.user._id,
    });

    await recordKmsAudit({
      user: req.user,
      action: 'ContentTypeChange',
      entityType: 'KmsContentType',
      entityId: created._id,
      metadata: { operation: 'create', contentCode: created.contentCode },
      req,
    });

    return sendKmsSuccess(res, {
      statusCode: 201,
      message: 'Content type created successfully',
      data: created,
    });
  } catch (error) {
    return next(error);
  }
};

export const updateKmsContentType = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid content type ID format',
      });
    }

    const { name, structuralType, workflowName, allowedExtensions, isActive } = req.body || {};
    const updates = {};

    if (name !== undefined) {
      const cleanName = String(name).trim();
      if (!cleanName) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'name cannot be empty',
        });
      }
      updates.name = cleanName;
    }

    if (structuralType !== undefined) {
      if (!KMS_STRUCTURAL_TYPES.includes(structuralType)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: `Invalid structuralType. Allowed: ${KMS_STRUCTURAL_TYPES.join(', ')}`,
        });
      }
      updates.structuralType = structuralType;
    }

    if (workflowName !== undefined) {
      if (!KMS_WORKFLOW_NAMES.includes(workflowName)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: `Invalid workflowName. Allowed: ${KMS_WORKFLOW_NAMES.join(', ')}`,
        });
      }
      updates.workflowName = workflowName;
    }

    if (allowedExtensions !== undefined) {
      if (!Array.isArray(allowedExtensions)) {
        return sendKmsError(res, {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          message: 'allowedExtensions must be an array of extensions',
        });
      }
      updates.allowedExtensions = [
        ...new Set(allowedExtensions.map((ext) => String(ext).trim().toLowerCase()).filter(Boolean)),
      ];
    }

    if (isActive !== undefined) {
      updates.isActive = Boolean(isActive);
    }

    if (Object.keys(updates).length === 0) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'VALIDATION_ERROR',
        message: 'No valid update fields provided',
      });
    }

    const updated = await KmsContentType.findByIdAndUpdate(
      id,
      { $set: updates },
      { new: true, runValidators: true }
    ).lean();

    if (!updated) {
      return sendKmsError(res, {
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Content type not found',
      });
    }

    await recordKmsAudit({
      user: req.user,
      action: 'ContentTypeChange',
      entityType: 'KmsContentType',
      entityId: updated._id,
      metadata: { operation: 'update', updates },
      req,
    });

    return sendKmsSuccess(res, {
      message: 'Content type updated successfully',
      data: updated,
    });
  } catch (error) {
    return next(error);
  }
};

export const deleteKmsContentType = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return sendKmsError(res, {
        statusCode: 400,
        code: 'INVALID_IDENTIFIER',
        message: 'Invalid content type ID format',
      });
    }

    const deleted = await KmsContentType.findByIdAndDelete(id).lean();
    if (!deleted) {
      return sendKmsError(res, {
        statusCode: 404,
        code: 'NOT_FOUND',
        message: 'Content type not found',
      });
    }

    await recordKmsAudit({
      user: req.user,
      action: 'ContentTypeChange',
      entityType: 'KmsContentType',
      entityId: deleted._id,
      metadata: { operation: 'delete', contentCode: deleted.contentCode },
      req,
    });

    return sendKmsSuccess(res, {
      message: 'Content type deleted successfully',
      data: { _id: deleted._id, contentCode: deleted.contentCode },
    });
  } catch (error) {
    return next(error);
  }
};

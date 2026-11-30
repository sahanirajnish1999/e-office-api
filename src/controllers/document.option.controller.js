import {
  DocumentOption,
  DOCUMENT_OPTION_TYPES,
  toKebabCase,
} from '../models/document.option.model.js';
import { isValidObjectId } from '../utils/validator.util.js';

const OPTION_TYPE_ALIASES = {
  formsofcommunication: 'forms_of_communication',
  forms_of_communication: 'forms_of_communication',
  'forms-of-communication': 'forms_of_communication',
  language: 'language',
  languages: 'language',
  deliverymode: 'delivery_mode',
  delivery_mode: 'delivery_mode',
  'delivery-mode': 'delivery_mode',
  mode: 'mode',
  sendertype: 'sender_type',
  sender_type: 'sender_type',
  'sender-type': 'sender_type',
  vip: 'vip',
  viplist: 'vip',
  vip_list: 'vip',
  maincategory: 'main_category',
  main_category: 'main_category',
  'main-category': 'main_category',
  subcategory: 'sub_category',
  sub_category: 'sub_category',
  'sub-category': 'sub_category',
};

export const normalizeOptionType = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '_');
  return OPTION_TYPE_ALIASES[cleaned] || null;
};

const parseOptionTypeAndParent = (query = {}) => {
  const { optionType: rawType, parentId } = query;
  let chosenType = null;
  if (rawType) {
    chosenType = normalizeOptionType(rawType);
    if (!chosenType) {
      return {
        errorStatus: 400,
        errorMessage: `Invalid optionType '${rawType}'. Allowed: ${DOCUMENT_OPTION_TYPES.join(', ')}`,
      };
    }
  }

  let parentFilter;
  if (parentId !== undefined && parentId !== '') {
    if (parentId === 'null') {
      parentFilter = null;
    } else if (!isValidObjectId(parentId)) {
      return { errorStatus: 400, errorMessage: 'Invalid parentId format' };
    } else {
      parentFilter = parentId;
    }
  }

  return { chosenType, parentFilter };
};

/**
 * GET /api/document-options/public
 * Separate public endpoint (no token required) returning lean active dropdown options only.
 */
export const getPublicDocumentOptions = async (req, res, next) => {
  try {
    const parsed = parseOptionTypeAndParent(req.query);
    if (parsed.errorStatus) {
      return res.status(parsed.errorStatus).json({ success: false, message: parsed.errorMessage });
    }

    const filter = { isActive: true };
    if (parsed.chosenType) filter.optionType = parsed.chosenType;
    if (parsed.parentFilter !== undefined) filter.parentId = parsed.parentFilter;

    const options = await DocumentOption.find(filter)
      .select('optionType label value parentId')
      .sort({ sortOrder: 1, label: 1 })
      .lean();

    const stripOption = (opt) => ({
      id: opt._id,
      label: opt.label,
      value: opt.value,
      ...(opt.parentId ? { parentId: opt.parentId } : {}),
    });

    if (parsed.chosenType) {
      return res.status(200).json({
        success: true,
        data: options.map(stripOption),
      });
    }

    const grouped = {};
    for (const type of DOCUMENT_OPTION_TYPES) {
      grouped[type] = [];
    }
    for (const opt of options) {
      if (!grouped[opt.optionType]) grouped[opt.optionType] = [];
      grouped[opt.optionType].push(stripOption(opt));
    }

    res.status(200).json({
      success: true,
      data: grouped,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/document-options (Super Admin management view)
 * Returns dropdown options with management fields and optional ?includeInactive=true.
 */
export const getDocumentOptions = async (req, res, next) => {
  try {
    const parsed = parseOptionTypeAndParent(req.query);
    if (parsed.errorStatus) {
      return res.status(parsed.errorStatus).json({ success: false, message: parsed.errorMessage });
    }

    const filter = {};
    const showInactive =
      req.user?.role === 'super_admin' && String(req.query.includeInactive).toLowerCase() === 'true';
    if (!showInactive) {
      filter.isActive = true;
    }
    if (parsed.chosenType) filter.optionType = parsed.chosenType;
    if (parsed.parentFilter !== undefined) filter.parentId = parsed.parentFilter;

    const options = await DocumentOption.find(filter)
      .populate('parentId', 'label value optionType')
      .sort({ sortOrder: 1, label: 1 })
      .lean();

    if (parsed.chosenType) {
      return res.status(200).json({
        success: true,
        optionType: parsed.chosenType,
        count: options.length,
        data: options,
      });
    }

    const grouped = {};
    for (const type of DOCUMENT_OPTION_TYPES) {
      grouped[type] = [];
    }
    for (const opt of options) {
      if (!grouped[opt.optionType]) grouped[opt.optionType] = [];
      grouped[opt.optionType].push(opt);
    }

    res.status(200).json({
      success: true,
      data: grouped,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/document-options (Super Admin only)
 * Create a single dropdown option or bulk-create multiple options.
 */
export const createDocumentOptions = async (req, res, next) => {
  try {
    const {
      optionType: topLevelType,
      label,
      value,
      parentId: topParentId,
      sortOrder = 0,
      isActive = true,
      options: bulkOptions,
    } = req.body || {};

    const items = Array.isArray(bulkOptions)
      ? bulkOptions.map((item, idx) =>
          typeof item === 'string'
            ? {
                optionType: topLevelType,
                label: item,
                value: item,
                parentId: topParentId || null,
                sortOrder: idx,
              }
            : {
                optionType: item.optionType || topLevelType,
                label: item.label,
                value: item.value || item.label,
                parentId: item.parentId !== undefined ? item.parentId : topParentId || null,
                sortOrder: item.sortOrder ?? idx,
                isActive: item.isActive ?? true,
              }
        )
      : [{ optionType: topLevelType, label, value: value || label, parentId: topParentId || null, sortOrder, isActive }];

    if (!items.length) {
      return res.status(400).json({
        success: false,
        message: 'At least one option is required',
      });
    }

    const prepared = [];
    for (const item of items) {
      const normalizedType = normalizeOptionType(item.optionType);
      if (!normalizedType) {
        return res.status(400).json({
          success: false,
          message: `Invalid or missing optionType '${item.optionType}'. Allowed: ${DOCUMENT_OPTION_TYPES.join(', ')}`,
        });
      }

      const cleanLabel = String(item.label || '').trim();
      const cleanValue = toKebabCase(item.value || cleanLabel);
      if (!cleanLabel) {
        return res.status(400).json({
          success: false,
          message: 'Option label is required',
        });
      }
      if (!cleanValue) {
        return res.status(400).json({
          success: false,
          message: 'Option value must produce a valid kebab-case identifier',
        });
      }

      let resolvedParentId = null;
      if (item.parentId) {
        if (!isValidObjectId(item.parentId)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid parentId format',
          });
        }
        const parentDoc = await DocumentOption.findById(item.parentId);
        if (!parentDoc) {
          return res.status(404).json({
            success: false,
            message: 'Parent category option not found',
          });
        }
        resolvedParentId = parentDoc._id;
      }

      prepared.push({
        optionType: normalizedType,
        label: cleanLabel,
        value: cleanValue,
        parentId: resolvedParentId,
        sortOrder: Number(item.sortOrder) || 0,
        isActive: item.isActive !== undefined ? Boolean(item.isActive) : true,
        createdBy: req.user._id || req.user.id,
        updatedBy: req.user._id || req.user.id,
      });
    }

    if (prepared.length === 1) {
      const single = prepared[0];
      const existing = await DocumentOption.findOne({
        optionType: single.optionType,
        value: single.value,
        parentId: single.parentId,
      });
      if (existing) {
        return res.status(409).json({
          success: false,
          message: `Option '${single.label}' already exists in ${single.optionType}`,
        });
      }

      const created = await DocumentOption.create(single);
      return res.status(201).json({
        success: true,
        message: 'Document option created successfully',
        data: created,
      });
    }

    // Bulk creation: skip existing duplicates instead of failing the whole batch
    const createdList = [];
    const skipped = [];
    for (const entry of prepared) {
      const dup = await DocumentOption.findOne({
        optionType: entry.optionType,
        value: entry.value,
        parentId: entry.parentId,
      });
      if (dup) {
        skipped.push(entry.label);
      } else {
        createdList.push(await DocumentOption.create(entry));
      }
    }

    res.status(201).json({
      success: true,
      message: `${createdList.length} option(s) created${skipped.length ? `, ${skipped.length} duplicate(s) skipped` : ''}`,
      data: createdList,
      ...(skipped.length ? { skipped } : {}),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/document-options/:id (Super Admin only)
 * Update an option's label, value, parentId, sortOrder, or active status.
 */
export const updateDocumentOption = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid option ID format' });
    }

    const option = await DocumentOption.findById(id);
    if (!option) {
      return res.status(404).json({ success: false, message: 'Document option not found' });
    }

    const { label, value, parentId, sortOrder, isActive } = req.body || {};

    if (label !== undefined) {
      const cleanLabel = String(label).trim();
      if (!cleanLabel) {
        return res.status(400).json({ success: false, message: 'Option label cannot be empty' });
      }
      option.label = cleanLabel;
      if (value === undefined) {
        option.value = toKebabCase(cleanLabel);
      }
    }

    if (value !== undefined) {
      const cleanValue = toKebabCase(value);
      if (!cleanValue) {
        return res.status(400).json({
          success: false,
          message: 'Option value cannot be empty and must be valid kebab-case',
        });
      }
      option.value = cleanValue;
    }

    if (parentId !== undefined) {
      if (parentId === null || parentId === '') {
        option.parentId = null;
      } else {
        if (!isValidObjectId(parentId)) {
          return res.status(400).json({ success: false, message: 'Invalid parentId format' });
        }
        if (parentId.toString() === id.toString()) {
          return res.status(400).json({ success: false, message: 'An option cannot be its own parent' });
        }
        const parentDoc = await DocumentOption.findById(parentId);
        if (!parentDoc) {
          return res.status(404).json({ success: false, message: 'Parent category option not found' });
        }
        option.parentId = parentDoc._id;
      }
    }

    if (sortOrder !== undefined) option.sortOrder = Number(sortOrder) || 0;
    if (isActive !== undefined) option.isActive = Boolean(isActive);

    const conflict = await DocumentOption.findOne({
      _id: { $ne: option._id },
      optionType: option.optionType,
      value: option.value,
      parentId: option.parentId,
    });
    if (conflict) {
      return res.status(409).json({
        success: false,
        message: `Another option '${option.value}' already exists in ${option.optionType}`,
      });
    }

    option.updatedBy = req.user._id || req.user.id;
    await option.save();

    res.status(200).json({
      success: true,
      message: 'Document option updated successfully',
      data: option,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/document-options/:id (Super Admin only)
 * Delete an option (guards main_category children unless ?cascade=true).
 */
export const deleteDocumentOption = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid option ID format' });
    }

    const option = await DocumentOption.findById(id);
    if (!option) {
      return res.status(404).json({ success: false, message: 'Document option not found' });
    }

    const childCount = await DocumentOption.countDocuments({ parentId: id });
    if (childCount > 0 && req.query.cascade !== 'true') {
      return res.status(400).json({
        success: false,
        message: `Cannot delete option with ${childCount} linked sub-category option(s). Delete children first or pass ?cascade=true`,
      });
    }

    if (childCount > 0 && req.query.cascade === 'true') {
      await DocumentOption.deleteMany({ parentId: id });
    }

    await DocumentOption.findByIdAndDelete(id);

    res.status(200).json({
      success: true,
      message:
        childCount > 0
          ? `Document option and ${childCount} linked sub-category option(s) deleted successfully`
          : 'Document option deleted successfully',
    });
  } catch (error) {
    next(error);
  }
};

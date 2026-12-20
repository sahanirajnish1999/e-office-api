import {
  DOCUMENT_OPTIONS,
  DOCUMENT_OPTION_TYPES,
  normalizeOptionType,
} from '../../config/document.options.js';

/**
 * GET /api/document-options
 * Public endpoint returning dropdown option { name, value } enums from JS config.
 * Supports optional ?optionType=language (and ?mainCategory=... when optionType=sub_category).
 */
export const getDocumentOptions = (req, res, next) => {
  try {
    const { optionType: rawType, mainCategory } = req.query;

    if (rawType) {
      const optionType = normalizeOptionType(rawType);
      if (!optionType) {
        return res.status(400).json({
          success: false,
          message: `Invalid optionType '${rawType}'. Allowed: ${DOCUMENT_OPTION_TYPES.join(', ')}`,
        });
      }

      let list = DOCUMENT_OPTIONS[optionType] || [];
      if (optionType === 'sub_category' && mainCategory) {
        const cleanParent = String(mainCategory).trim().toLowerCase();
        list = list.filter((item) => item.mainCategory === cleanParent);
      }

      return res.status(200).json({
        success: true,
        optionType,
        data: list,
      });
    }

    res.status(200).json({
      success: true,
      data: DOCUMENT_OPTIONS,
    });
  } catch (error) {
    next(error);
  }
};

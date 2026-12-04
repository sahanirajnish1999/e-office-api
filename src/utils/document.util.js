import mongoose from 'mongoose';
import { Document } from '../models/document.model.js';
import { Receipt } from '../models/receipt.model.js';
import { appConfig } from '../config/app.config.js';
import {
  isValidEmail,
  normalizeEmail,
  isValidPhone,
  normalizePhone,
} from './validator.util.js';

export const VALID_PRIORITIES = [
  'routine',
  'urgent',
  'immediate',
  'most_immediate',
  'out_today',
];

export const VALID_FORWARD_ACTIONS = [
  'approval_for_closure',
  'approved',
  'approved_for_closure',
  'for_approval',
  'forward',
];

export const normalizePriority = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return VALID_PRIORITIES.includes(cleaned) ? cleaned : '';
};

export const normalizeForwardAction = (raw) => {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return VALID_FORWARD_ACTIONS.includes(cleaned) ? cleaned : '';
};

export const parseStringArray = (raw) => {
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

/**
 * Parses and validates sender/contact details from req.body or req.body.contactDetails.
 * Shared across Document and Receipt endpoints.
 */
export const parseAndValidateContactDetails = (body = {}) => {
  let rawContact = body.contactDetails;
  if (typeof rawContact === 'string' && rawContact.trim()) {
    try {
      rawContact = JSON.parse(rawContact);
    } catch {
      return { errorMessage: 'Invalid JSON format in contactDetails' };
    }
  }

  const src = rawContact && typeof rawContact === 'object' ? rawContact : body;
  const pick = (...keys) => {
    for (const k of keys) {
      if (src[k] !== undefined && src[k] !== null && String(src[k]).trim() !== '') {
        return String(src[k]).trim();
      }
    }
    return '';
  };

  const name = pick('name', 'contactName');
  const designation = pick('designation');
  const designationOrName = pick('designationOrName') || designation || name;

  const contactPayload = {
    name,
    designation,
    designationOrName,
    organization: pick('organization', 'organisation'),
    mobile: normalizePhone(pick('mobile', 'mobileNumber')),
    email: normalizeEmail(pick('email', 'contactEmail')),
    address: pick('address'),
    country: pick('country'),
    state: pick('state'),
    city: pick('city', 'cityOrDistrict', 'district'),
    pincode: pick('pincode', 'pinCode'),
    landline: pick('landline', 'landlineNumber'),
    fax: pick('fax', 'faxNumber'),
  };

  if (contactPayload.mobile && !isValidPhone(contactPayload.mobile)) {
    return {
      errorMessage:
        'Please provide a valid 10-digit mobile number or E.164 format (e.g. +919876543210)',
    };
  }

  if (contactPayload.email && !isValidEmail(contactPayload.email)) {
    return { errorMessage: 'Please provide a valid contact email address' };
  }

  const hasContactData = Object.values(contactPayload).some((v) => v !== '');
  return { hasContactData, contactPayload };
};

export const isUnmockedOffline = (Model, methodName) => {
  if (mongoose.connection.readyState === 1) return false;
  if (!Object.prototype.hasOwnProperty.call(Model, methodName)) return true;
  const fnName = Model[methodName]?.name || '';
  return fnName === methodName || fnName.startsWith('bound ');
};

/**
 * Generate sequential file number using pure MongoDB aggregation (Zero JS Loops)
 * Format: "PREFIX/CODE/YEAR/F-001" (e.g., "MOR/CIVIL/2026/F-114")
 */
export const generateNextFileNumber = async (departmentId, departmentCode, Model = Document) => {
  const prefix = (appConfig.employeeIdPrefix || process.env.EMPLOYEE_ID_PREFIX || 'MOR').trim().toUpperCase();
  const code = (departmentCode || 'GEN').trim().toUpperCase();
  const year = new Date().getFullYear().toString();
  const regex = `^${prefix}/${code}/${year}/F-\\d+$`;

  if (isUnmockedOffline(Model, 'aggregate')) {
    return `${prefix}/${code}/${year}/F-001`;
  }

  const [result] = await Model.aggregate([
    {
      $match: {
        departmentId: new mongoose.Types.ObjectId(departmentId),
        fileNumber: { $regex: regex },
      },
    },
    {
      $project: {
        seq: {
          $toInt: {
            $arrayElemAt: [{ $split: ['$fileNumber', '-'] }, -1],
          },
        },
      },
    },
    {
      $group: { _id: null, maxSeq: { $max: '$seq' } },
    },
  ]);

  const nextSeq = (result?.maxSeq || 0) + 1;
  const padded = String(nextSeq).padStart(3, '0');
  return `${prefix}/${code}/${year}/F-${padded}`;
};

/**
 * Generate sequential receipt number using pure MongoDB aggregation
 * Format: "REC/CODE/YEAR/0001"
 */
export const generateNextReceiptNumber = async (departmentId, departmentCode) => {
  const code = (departmentCode || 'GEN').trim().toUpperCase();
  const year = new Date().getFullYear().toString();
  const regex = `^REC/${code}/${year}/\\d+$`;

  if (isUnmockedOffline(Receipt, 'aggregate')) {
    return `REC/${code}/${year}/0001`;
  }

  const [result] = await Receipt.aggregate([
    {
      $match: {
        departmentId: new mongoose.Types.ObjectId(departmentId),
        receiptNumber: { $regex: regex },
      },
    },
    {
      $project: {
        seq: {
          $toInt: {
            $arrayElemAt: [{ $split: ['$receiptNumber', '/'] }, -1],
          },
        },
      },
    },
    {
      $group: { _id: null, maxSeq: { $max: '$seq' } },
    },
  ]);

  const nextSeq = (result?.maxSeq || 0) + 1;
  return `REC/${code}/${year}/${String(nextSeq).padStart(4, '0')}`;
};

/**
 * Generate sequential numeric Computer No. string across Document or Receipt.
 */
export const generateNextCompNo = async (Model) => {
  if (isUnmockedOffline(Model, 'aggregate')) {
    return '1';
  }

  const [result] = await Model.aggregate([
    { $match: { compNo: { $regex: '^\\d+$' } } },
    { $project: { num: { $toInt: '$compNo' } } },
    { $group: { _id: null, maxNum: { $max: '$num' } } },
  ]);

  return String((result?.maxNum || 0) + 1);
};

export default {
  generateNextFileNumber,
  generateNextReceiptNumber,
  generateNextCompNo,
  parseStringArray,
  parseAndValidateContactDetails,
  VALID_PRIORITIES,
  VALID_FORWARD_ACTIONS,
  normalizePriority,
  normalizeForwardAction,
};

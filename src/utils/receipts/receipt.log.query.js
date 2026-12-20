import mongoose from 'mongoose';
import { Department } from '../../models/organization/department.model.js';
import { escapeRegex } from '../kms/kms.document.util.js';

export const receiptLogScope = async (user) => {
  const validId = (id) => id && mongoose.Types.ObjectId.isValid(String(id));
  if (user?.role === 'super_admin') return {};
  if (user?.role === 'ministry_admin') {
    if (!validId(user.ministryId)) return null;
    const ids = await Department.find({ ministryId: user.ministryId }).distinct('_id');
    return { departmentId: { $in: ids } };
  }
  if (user?.role === 'department_admin') {
    return validId(user.departmentId) ? { departmentId: user.departmentId } : null;
  }
  const id = user?.id || user?._id;
  return validId(id) ? { userId: id } : null;
};

export const buildReceiptLogFilters = (query) => {
  const filter = {};
  const string = (key) => typeof query[key] === 'string' ? query[key].trim() : '';
  for (const key of ['action']) {
    if (string(key)) filter[key] = new RegExp(escapeRegex(string(key)), 'i');
  }
  for (const key of ['receiptId', 'userId']) {
    if (string(key)) {
      if (!mongoose.Types.ObjectId.isValid(string(key))) throw new Error('Invalid ' + key);
      filter[key] = new mongoose.Types.ObjectId(string(key));
    }
  }
  const range = (string('timeRange') || 'all_time').toLowerCase();
  const now = new Date();
  if (range === 'today') {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const end = new Date(now); end.setHours(23, 59, 59, 999);
    filter.timestamp = { $gte: start, $lte: end };
  } else if (range === '7_days' || range === '7days') {
    filter.timestamp = { $gte: new Date(Date.now() - 7 * 86400000) };
  } else if (range === 'specific_month') {
    const month = string('month');
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Invalid month');
    const [year, m] = month.split('-').map(Number);
    filter.timestamp = { $gte: new Date(Date.UTC(year, m - 1, 1)), $lt: new Date(Date.UTC(year, m, 1)) };
  } else {
    const from = string('startDate') || string('dateFrom');
    const to = string('endDate') || string('dateTo');
    if (from || to || range === 'custom') {
      filter.timestamp = {};
      for (const [value, key, end] of [[from, '$gte', false], [to, '$lte', true]]) {
        if (!value) continue;
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) throw new Error('Invalid date');
        if (end) date.setHours(23, 59, 59, 999);
        else date.setHours(0, 0, 0, 0);
        filter.timestamp[key] = date;
      }
    }
  }
  const search = string('search');
  if (search) {
    const regex = new RegExp(escapeRegex(search), 'i');
    filter.$or = ['receiptNumber', 'userName', 'departmentName', 'action', 'details'].map((key) => ({ [key]: regex }));
  }
  return filter;
};

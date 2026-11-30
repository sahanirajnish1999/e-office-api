import { UserTimeline, BREAK_TYPES } from '../models/user.timeline.model.js';
import { UserTimelineSummary } from '../models/user.timeline.summary.model.js';
import { User } from '../models/user.model.js';
import { Department } from '../models/department.model.js';
import { getPaginationParams, formatPaginatedResponse } from '../utils/pagination.util.js';
import { isValidObjectId } from '../utils/validator.util.js';

const BREAK_TYPE_ALIASES = {
  busy: 'busy',
  meeting: 'meeting',
  tea: 'tea_break',
  tea_break: 'tea_break',
  'tea-break': 'tea_break',
  teabreak: 'tea_break',
  lunch: 'lunch_break',
  lunch_break: 'lunch_break',
  'lunch-break': 'lunch_break',
  lunchbreak: 'lunch_break',
  other: 'others',
  others: 'others',
};

export const normalizeBreakType = (raw) => {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '_');
  return BREAK_TYPE_ALIASES[cleaned] || null;
};

export const getUtcDateKey = (date = new Date()) => new Date(date).toISOString().slice(0, 10);

export const formatDuration = (totalSeconds = 0) => {
  const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const remSecs = secs % 60;
  return [hrs, mins, remSecs].map((v) => String(v).padStart(2, '0')).join(':');
};

const buildEmptyCategoryStats = () => {
  const stats = {};
  for (const cat of BREAK_TYPES) {
    stats[cat] = { count: 0, durationSeconds: 0, durationMinutes: 0, formattedDuration: '00:00:00' };
  }
  return stats;
};

const formatSummaryResponse = (doc, periodType, periodKey, categoryFilter = null) => {
  const categoryStats = buildEmptyCategoryStats();
  if (doc?.categoryStats) {
    for (const cat of BREAK_TYPES) {
      const entry = doc.categoryStats[cat];
      if (entry) {
        const secs = entry.durationSeconds || 0;
        categoryStats[cat] = {
          count: entry.count || 0,
          durationSeconds: secs,
          durationMinutes: entry.durationMinutes ?? Number((secs / 60).toFixed(2)),
          formattedDuration: formatDuration(secs),
        };
      }
    }
  }

  const filteredStats = categoryFilter ? { [categoryFilter]: categoryStats[categoryFilter] } : categoryStats;
  const totalSecs = categoryFilter
    ? categoryStats[categoryFilter]?.durationSeconds || 0
    : doc?.totalDurationSeconds || 0;
  const totalCount = categoryFilter
    ? categoryStats[categoryFilter]?.count || 0
    : doc?.totalBreaksCount || 0;
  const totalMins = categoryFilter
    ? categoryStats[categoryFilter]?.durationMinutes || 0
    : doc?.totalDurationMinutes ?? Number((totalSecs / 60).toFixed(2));

  return {
    periodType: doc?.periodType || periodType,
    periodKey: doc?.periodKey || periodKey,
    totalBreaksCount: totalCount,
    totalDurationSeconds: totalSecs,
    totalDurationMinutes: totalMins,
    formattedTotalDuration: formatDuration(totalSecs),
    categoryStats: filteredStats,
  };
};

const incrementSummaryBucket = async ({
  userId,
  departmentId,
  ministryId,
  periodType,
  periodKey,
  breakType,
  durationSeconds,
  resetStatusOnLifetime = false,
}) => {
  const setFields = {
    departmentId: departmentId || null,
    ministryId: ministryId || null,
  };
  if (resetStatusOnLifetime) {
    setFields.currentStatus = 'available';
    setFields.activeTimelineId = null;
  }

  const updated = await UserTimelineSummary.findOneAndUpdate(
    { userId, periodType, periodKey },
    {
      $set: setFields,
      $inc: {
        totalBreaksCount: 1,
        totalDurationSeconds: durationSeconds,
        [`categoryStats.${breakType}.count`]: 1,
        [`categoryStats.${breakType}.durationSeconds`]: durationSeconds,
      },
    },
    { upsert: true, new: true }
  );

  // Sync rounded minute fields directly from exact second counters
  if (updated) {
    updated.totalDurationMinutes = Number(((updated.totalDurationSeconds || 0) / 60).toFixed(2));
    if (updated.categoryStats?.[breakType]) {
      const catSecs = updated.categoryStats[breakType].durationSeconds || 0;
      updated.categoryStats[breakType].durationMinutes = Number((catSecs / 60).toFixed(2));
    }
    if (typeof updated.save === 'function') {
      await updated.save();
    }
  }

  return updated;
};

const serializeActiveBreak = (breakDoc, now = new Date()) => {
  if (!breakDoc) return null;
  const elapsedSeconds = Math.max(0, Math.round((now - new Date(breakDoc.startedAt)) / 1000));
  const remainingSeconds = Math.max(0, Math.round((new Date(breakDoc.expectedEndAt) - now) / 1000));
  return {
    id: breakDoc._id,
    breakType: breakDoc.breakType,
    remarks: breakDoc.remarks || '',
    estimatedMinutes: breakDoc.estimatedMinutes,
    startedAt: breakDoc.startedAt,
    expectedEndAt: breakDoc.expectedEndAt,
    elapsedSeconds,
    remainingSeconds,
    formattedRemaining: formatDuration(remainingSeconds),
    isOvertime: now.getTime() > new Date(breakDoc.expectedEndAt).getTime(),
  };
};

/**
 * POST /api/user-status/break/start
 * Starts a status/break countdown ("Take Break" button).
 */
export const startBreak = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;
    const { breakType: rawType, estimatedMinutes, remarks = '' } = req.body || {};

    const breakType = normalizeBreakType(rawType);
    if (!breakType) {
      return res.status(400).json({
        success: false,
        message: `Invalid breakType. Allowed values: ${BREAK_TYPES.join(', ')}`,
      });
    }

    const minutesNum = Number(estimatedMinutes);
    if (!Number.isFinite(minutesNum) || minutesNum < 1 || minutesNum > 480) {
      return res.status(400).json({
        success: false,
        message: 'estimatedMinutes must be a number between 1 and 480',
      });
    }

    const existingActive = await UserTimeline.findOne({ userId, endedAt: null });
    if (existingActive) {
      return res.status(409).json({
        success: false,
        message: `You already have an active status (${existingActive.breakType}). Please resume work first.`,
        data: serializeActiveBreak(existingActive),
      });
    }

    const now = new Date();
    const expectedEndAt = new Date(now.getTime() + minutesNum * 60 * 1000);
    const ipAddress =
      (req.headers?.['x-forwarded-for'] || '').split(',')[0].trim() || req.ip || '';

    const timelineEntry = await UserTimeline.create({
      userId,
      departmentId: req.user.departmentId || null,
      ministryId: req.user.ministryId || null,
      breakType,
      remarks: String(remarks || '').trim(),
      estimatedMinutes: minutesNum,
      startedAt: now,
      expectedEndAt,
      endedAt: null,
      durationSeconds: 0,
      completionType: 'active',
      ipAddress,
    });

    await UserTimelineSummary.findOneAndUpdate(
      { userId, periodType: 'lifetime', periodKey: 'all' },
      {
        $set: {
          departmentId: req.user.departmentId || null,
          ministryId: req.user.ministryId || null,
          currentStatus: breakType,
          activeTimelineId: timelineEntry._id,
        },
      },
      { upsert: true, new: true }
    );

    res.status(201).json({
      success: true,
      message: `Status set to ${breakType} for ${minutesNum} minute(s)`,
      data: {
        id: timelineEntry._id,
        breakType,
        ...(timelineEntry.remarks ? { remarks: timelineEntry.remarks } : {}),
        estimatedMinutes: minutesNum,
        startedAt: timelineEntry.startedAt,
        expectedEndAt: timelineEntry.expectedEndAt,
        remainingSeconds: minutesNum * 60,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/user-status/break/resume
 * Ends active break ("Resume" button), calculates exact durationSeconds, and updates UserTimelineSummary.
 */
export const resumeWork = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;
    const activeBreak = await UserTimeline.findOne({ userId, endedAt: null });

    if (!activeBreak) {
      return res.status(400).json({
        success: false,
        message: 'No active break or busy status found to resume',
      });
    }

    const endedAt = new Date();
    const startedMs = new Date(activeBreak.startedAt).getTime();
    const expectedMs = new Date(activeBreak.expectedEndAt).getTime();
    const durationSeconds = Math.max(0, Math.round((endedAt.getTime() - startedMs) / 1000));

    let completionType = 'completed_on_time';
    if (endedAt.getTime() < expectedMs - 5000) {
      completionType = 'resumed_early';
    } else if (endedAt.getTime() > expectedMs + 5000) {
      completionType = 'overtime_resumed';
    }

    // Atomic close guard prevents duplicate counting on double-clicks
    const closedBreak = await UserTimeline.findOneAndUpdate(
      { _id: activeBreak._id, endedAt: null },
      { $set: { endedAt, durationSeconds, completionType } },
      { new: true }
    );

    if (!closedBreak) {
      return res.status(409).json({
        success: false,
        message: 'Break has already been resumed',
      });
    }

    const todayKey = getUtcDateKey(closedBreak.startedAt);

    await Promise.all([
      incrementSummaryBucket({
        userId,
        departmentId: req.user.departmentId,
        ministryId: req.user.ministryId,
        periodType: 'daily',
        periodKey: todayKey,
        breakType: closedBreak.breakType,
        durationSeconds,
      }),
      incrementSummaryBucket({
        userId,
        departmentId: req.user.departmentId,
        ministryId: req.user.ministryId,
        periodType: 'lifetime',
        periodKey: 'all',
        breakType: closedBreak.breakType,
        durationSeconds,
        resetStatusOnLifetime: true,
      }),
    ]);

    res.status(200).json({
      success: true,
      message:
        completionType === 'resumed_early'
          ? 'Work resumed early successfully'
          : 'Work resumed successfully',
      data: {
        id: closedBreak._id,
        currentStatus: 'available',
        breakType: closedBreak.breakType,
        estimatedMinutes: closedBreak.estimatedMinutes,
        startedAt: closedBreak.startedAt,
        endedAt: closedBreak.endedAt,
        durationSeconds,
        completionType,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/user-status/current
 * Returns ONLY live availability status and active countdown timer (no summary stats).
 */
export const getCurrentStatus = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;

    const [lifetimeSummary, activeBreak] = await Promise.all([
      UserTimelineSummary.findOne({ userId, periodType: 'lifetime', periodKey: 'all' }).lean(),
      UserTimeline.findOne({ userId, endedAt: null }).lean(),
    ]);

    const now = new Date();
    const currentStatus = activeBreak ? activeBreak.breakType : lifetimeSummary?.currentStatus || 'available';

    res.status(200).json({
      success: true,
      data: {
        currentStatus,
        activeBreak: serializeActiveBreak(activeBreak, now),
      },
    });
  } catch (error) {
    next(error);
  }
};

const fetchFormattedSummary = async (userId, query = {}) => {
  const period = query.period ? String(query.period).trim().toLowerCase() : 'all';
  const dateKey = query.date ? String(query.date).trim() : getUtcDateKey();
  const rawCategory = query.breakType || query.category;

  if (!['daily', 'lifetime', 'all'].includes(period)) {
    return {
      errorStatus: 400,
      errorMessage: "Invalid period filter. Allowed values: 'daily', 'lifetime', 'all'",
    };
  }

  let categoryFilter = null;
  if (rawCategory) {
    categoryFilter = normalizeBreakType(rawCategory);
    if (!categoryFilter) {
      return {
        errorStatus: 400,
        errorMessage: `Invalid breakType filter. Allowed values: ${BREAK_TYPES.join(', ')}`,
      };
    }
  }

  const fetchDaily = period === 'daily' || period === 'all';
  const fetchLifetime = period === 'lifetime' || period === 'all';

  const [dailySummary, lifetimeSummary] = await Promise.all([
    fetchDaily
      ? UserTimelineSummary.findOne({ userId, periodType: 'daily', periodKey: dateKey }).lean()
      : Promise.resolve(null),
    UserTimelineSummary.findOne({ userId, periodType: 'lifetime', periodKey: 'all' }).lean(),
  ]);

  const payload = {};
  if (fetchDaily) {
    payload.daily = formatSummaryResponse(dailySummary, 'daily', dateKey, categoryFilter);
  }
  if (fetchLifetime) {
    payload.lifetime = formatSummaryResponse(lifetimeSummary, 'lifetime', 'all', categoryFilter);
  }

  return {
    data: payload,
    currentStatus: lifetimeSummary?.currentStatus || 'available',
  };
};

const fetchFormattedTimeline = async (userId, query = {}) => {
  const { range = 'today', date, startDate, endDate, breakType: rawType } = query;
  const { page, pageSize, skip } = getPaginationParams(query, 20, 100);

  const filter = { userId };

  if (rawType) {
    const normalizedType = normalizeBreakType(rawType);
    if (!normalizedType) {
      return {
        errorStatus: 400,
        errorMessage: `Invalid breakType filter. Allowed values: ${BREAK_TYPES.join(', ')}`,
      };
    }
    filter.breakType = normalizedType;
  }

  const now = new Date();

  if (date) {
    const dayStart = new Date(`${date}T00:00:00.000Z`);
    const dayEnd = new Date(`${date}T23:59:59.999Z`);
    filter.startedAt = { $gte: dayStart, $lte: dayEnd };
  } else if (startDate || endDate) {
    filter.startedAt = {};
    if (startDate) filter.startedAt.$gte = new Date(startDate);
    if (endDate) {
      const end = new Date(endDate);
      end.setUTCHours(23, 59, 59, 999);
      filter.startedAt.$lte = end;
    }
  } else if (range === 'week') {
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    filter.startedAt = { $gte: weekAgo };
  } else if (range === 'month') {
    const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    filter.startedAt = { $gte: monthAgo };
  } else if (range !== 'all') {
    // Default: 'today'
    const todayKey = getUtcDateKey(now);
    filter.startedAt = {
      $gte: new Date(`${todayKey}T00:00:00.000Z`),
      $lte: new Date(`${todayKey}T23:59:59.999Z`),
    };
  }

  const [total, logs] = await Promise.all([
    UserTimeline.countDocuments(filter),
    UserTimeline.find(filter)
      .select('breakType remarks estimatedMinutes startedAt endedAt durationSeconds completionType')
      .sort({ startedAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
  ]);

  const timelineLogs = logs.map((log) => ({
    id: log._id,
    breakType: log.breakType,
    ...(log.remarks ? { remarks: log.remarks } : {}),
    estimatedMinutes: log.estimatedMinutes,
    startedAt: log.startedAt,
    endedAt: log.endedAt,
    durationSeconds: log.durationSeconds || 0,
    completionType: log.completionType,
  }));

  return {
    paginated: formatPaginatedResponse({ total, page, pageSize, data: timelineLogs }),
  };
};

const verifyTargetUserScope = async (requestingUser, targetUserId) => {
  if (!isValidObjectId(targetUserId)) {
    return { errorStatus: 400, errorMessage: 'Invalid userId format' };
  }

  const targetUser = await User.findById(targetUserId)
    .select('name email employeeId role designation departmentId ministryId')
    .populate('departmentId', 'name code ministryId')
    .lean();

  if (!targetUser) {
    return { errorStatus: 404, errorMessage: 'User not found' };
  }

  if (requestingUser.role === 'department_admin') {
    if (!requestingUser.departmentId) {
      return { errorStatus: 403, errorMessage: 'Department admin has no assigned department' };
    }
    if (targetUser.role !== 'employee') {
      return {
        errorStatus: 403,
        errorMessage: 'Forbidden: Department Admin can only view employees timeline and break summary',
      };
    }
    const targetDeptId = targetUser.departmentId?._id || targetUser.departmentId;
    if (!targetDeptId || targetDeptId.toString() !== requestingUser.departmentId.toString()) {
      return {
        errorStatus: 403,
        errorMessage: 'Forbidden: You can only view employees in your own department',
      };
    }
  } else if (requestingUser.role === 'ministry_admin') {
    if (!requestingUser.ministryId) {
      return { errorStatus: 403, errorMessage: 'Ministry admin has no assigned ministry' };
    }
    const adminMinistryId = requestingUser.ministryId.toString();
    const directMinistryMatch = targetUser.ministryId?.toString() === adminMinistryId;
    let deptMinistryId = targetUser.departmentId?.ministryId?.toString();

    if (!directMinistryMatch && !deptMinistryId && targetUser.departmentId) {
      const rawDeptId = targetUser.departmentId?._id || targetUser.departmentId;
      const dept = await Department.findById(rawDeptId).select('ministryId').lean();
      deptMinistryId = dept?.ministryId?.toString();
    }

    if (!directMinistryMatch && deptMinistryId !== adminMinistryId) {
      return {
        errorStatus: 403,
        errorMessage: 'Forbidden: User is outside your assigned ministry',
      };
    }
  }

  return { targetUser };
};

/**
 * GET /api/user-status/summary
 * Direct O(1) lookup from UserTimelineSummary with period, date, and category filters.
 */
export const getUserTimelineSummary = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;
    const result = await fetchFormattedSummary(userId, req.query);
    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
    }

    res.status(200).json({
      success: true,
      data: result.data,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/user-status/timeline
 * Paginated chronological break/status history ("TIMELINE" tab). No duplicated summary payload.
 */
export const getUserTimeline = async (req, res, next) => {
  try {
    const userId = req.user.id || req.user._id;
    const result = await fetchFormattedTimeline(userId, req.query);
    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
    }

    res.status(200).json(result.paginated);
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/user-status/users/:userId/timeline
 * Admin endpoint to inspect a specific user's chronological timeline within role scope.
 */
export const getUserTimelineById = async (req, res, next) => {
  try {
    const scope = await verifyTargetUserScope(req.user, req.params.userId);
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, message: scope.errorMessage });
    }

    const result = await fetchFormattedTimeline(scope.targetUser._id, req.query);
    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
    }

    const { targetUser } = scope;
    const dept = targetUser.departmentId;
    res.status(200).json({
      ...result.paginated,
      user: {
        id: targetUser._id,
        name: targetUser.name,
        email: targetUser.email,
        employeeId: targetUser.employeeId || '',
        role: targetUser.role,
        department: dept?._id ? { id: dept._id, name: dept.name, code: dept.code } : null,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/user-status/users/:userId/summary
 * Admin endpoint to fetch a specific user's pre-computed break summary within role scope.
 */
export const getUserSummaryById = async (req, res, next) => {
  try {
    const scope = await verifyTargetUserScope(req.user, req.params.userId);
    if (scope.errorStatus) {
      return res.status(scope.errorStatus).json({ success: false, message: scope.errorMessage });
    }

    const result = await fetchFormattedSummary(scope.targetUser._id, req.query);
    if (result.errorStatus) {
      return res.status(result.errorStatus).json({ success: false, message: result.errorMessage });
    }

    const { targetUser } = scope;
    const dept = targetUser.departmentId;
    res.status(200).json({
      success: true,
      data: {
        user: {
          id: targetUser._id,
          name: targetUser.name,
          email: targetUser.email,
          employeeId: targetUser.employeeId || '',
          role: targetUser.role,
          currentStatus: result.currentStatus,
          department: dept?._id ? { id: dept._id, name: dept.name, code: dept.code } : null,
        },
        ...result.data,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/user-status/team
 * Admin-only view of team members' current availability and pre-computed break summary.
 */
export const getTeamStatus = async (req, res, next) => {
  try {
    const { departmentId, status, userId: targetUserId, date } = req.query;
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const todayKey = date ? String(date).trim() : getUtcDateKey();

    const userFilter = { isActive: true };

    if (req.user.role === 'department_admin') {
      if (!req.user.departmentId) {
        return res.status(403).json({
          success: false,
          message: 'Department admin has no assigned department',
        });
      }
      userFilter.departmentId = req.user.departmentId;
    } else if (req.user.role === 'ministry_admin') {
      const deptDocs = await Department.find({ ministryId: req.user.ministryId }).select('_id').lean();
      const deptIds = deptDocs.map((d) => d._id);
      if (departmentId) {
        if (!isValidObjectId(departmentId)) {
          return res.status(400).json({ success: false, message: 'Invalid departmentId' });
        }
        const allowed = deptIds.some((id) => id.toString() === departmentId.toString());
        if (!allowed) {
          return res.status(403).json({ success: false, message: 'Department outside your ministry' });
        }
        userFilter.departmentId = departmentId;
      } else {
        userFilter.$or = [{ departmentId: { $in: deptIds } }, { ministryId: req.user.ministryId }];
      }
    } else if (departmentId) {
      if (!isValidObjectId(departmentId)) {
        return res.status(400).json({ success: false, message: 'Invalid departmentId' });
      }
      userFilter.departmentId = departmentId;
    }

    if (targetUserId) {
      if (!isValidObjectId(targetUserId)) {
        return res.status(400).json({ success: false, message: 'Invalid userId' });
      }
      userFilter._id = targetUserId;
    }

    // If filtering by active status (e.g. ?status=meeting), query summary first
    if (status) {
      const normalized = status === 'available' ? 'available' : normalizeBreakType(status);
      if (!normalized) {
        return res.status(400).json({ success: false, message: 'Invalid status filter' });
      }
      if (normalized !== 'available') {
        const matchingSummaries = await UserTimelineSummary.find({
          periodType: 'lifetime',
          periodKey: 'all',
          currentStatus: normalized,
        })
          .select('userId')
          .lean();
        userFilter._id = { $in: matchingSummaries.map((s) => s.userId) };
      }
    }

    const [total, users] = await Promise.all([
      User.countDocuments(userFilter),
      User.find(userFilter)
        .select('name email role employeeId designation departmentId')
        .populate('departmentId', 'name code')
        .sort({ name: 1 })
        .skip(skip)
        .limit(pageSize)
        .lean(),
    ]);

    const userIds = users.map((u) => u._id);
    const summaries = userIds.length
      ? await UserTimelineSummary.find({
          userId: { $in: userIds },
          $or: [
            { periodType: 'lifetime', periodKey: 'all' },
            { periodType: 'daily', periodKey: todayKey },
          ],
        }).lean()
      : [];

    const summaryMap = new Map();
    for (const s of summaries) {
      const key = s.userId.toString();
      if (!summaryMap.has(key)) summaryMap.set(key, {});
      summaryMap.get(key)[s.periodType] = s;
    }

    const data = users.map((u) => {
      const entry = summaryMap.get(u._id.toString()) || {};
      return {
        userId: u._id,
        name: u.name,
        email: u.email,
        employeeId: u.employeeId,
        role: u.role,
        designation: u.designation,
        department: u.departmentId || null,
        currentStatus: entry.lifetime?.currentStatus || 'available',
        dailySummary: formatSummaryResponse(entry.daily, 'daily', todayKey),
      };
    });

    res.status(200).json(formatPaginatedResponse({ total, page, pageSize, data }));
  } catch (error) {
    next(error);
  }
};

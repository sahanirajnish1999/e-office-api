import mongoose from "mongoose";
import { escapeRegex } from "../../utils/kms/kms.document.util.js";
import { User } from "../../models/users/user.model.js";
import { Department } from "../../models/organization/department.model.js";
import { Ministry } from "../../models/organization/ministry.model.js";
import { Document } from "../../models/documents/document.model.js";
import { Notification } from "../../models/notifications/notification.model.js";
import {
  getPaginationParams,
  formatPaginatedResponse,
} from "../../utils/shared/pagination.util.js";
import { sendAccountCreatedEmail } from "../../utils/shared/mail.util.js";
import {
  generateNextEmployeeId,
  validatePermissionsInput,
  resolveProfileImageValue,
} from "../../utils/users/user.util.js";
import { deleteImage } from "../../utils/shared/file.util.js";
import {
  buildDocumentScopePipelineStages,
  PENDING_REVIEW_FILTER,
  buildUserForwardLookupStages,
} from "../../utils/documents/document.util.js";
import {
  isValidEmail,
  normalizeEmail,
  isValidPhone,
  normalizePhone,
  isValidObjectId,
} from "../../utils/shared/validator.util.js";

/**
 * Create Ministry Admin (Super Admin only)
 * Route: POST /api/users/ministry-admins
 */
export const createMinistryAdmin = async (req, res, next) => {
  try {
    const {
      name,
      email,
      password,
      ministryId,
      employeeId,
      phone,
      designation,
      profileImage,
      isAuthorizedOfficer,
      permissions,
    } = req.body;

    if (!name || !email || !password || !ministryId) {
      return res.status(400).json({
        success: false,
        message: "Name, email, password, and ministryId are required",
      });
    }

    const permCheck = validatePermissionsInput(permissions);
    if (!permCheck.valid) {
      return res.status(permCheck.status).json({
        success: false,
        message: permCheck.message,
        ...(permCheck.validKeys ? { validKeys: permCheck.validKeys } : {}),
      });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({
        success: false,
        message:
          "Please provide a valid email address (e.g. admin@example.com)",
      });
    }

    if (!isValidObjectId(ministryId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid ministryId format",
      });
    }

    const normalizedPhone = normalizePhone(phone);
    if (normalizedPhone && !isValidPhone(normalizedPhone)) {
      return res.status(400).json({
        success: false,
        message:
          "Please provide a valid 10-digit mobile number or E.164 format (e.g. +919876543210)",
      });
    }

    const normalizedEmail = normalizeEmail(email);

    // Verify ministry exists
    const ministry = await Ministry.findById(ministryId);
    if (!ministry) {
      return res.status(404).json({
        success: false,
        message: "Ministry not found",
      });
    }

    // Check if email already registered
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "A user with this email already exists",
      });
    }

    if (normalizedPhone) {
      const existingPhone = await User.findOne({ phone: normalizedPhone });
      if (existingPhone) {
        return res.status(409).json({
          success: false,
          message: "A user with this phone number already exists",
        });
      }
    }

    // Auto-generate employeeId if not provided (e.g. "MORTH/HQ/001")
    let finalEmployeeId = (employeeId || "").trim().toUpperCase();
    if (finalEmployeeId) {
      const existingEmployeeId = await User.exists({
        employeeId: finalEmployeeId,
      });
      if (existingEmployeeId) {
        return res.status(409).json({
          success: false,
          message: "A user with this employeeId already exists",
        });
      }
    } else {
      finalEmployeeId = await generateNextEmployeeId(null, "HQ", ministry.code);
    }

    const resolvedProfileImage = resolveProfileImageValue(profileImage);
    if (resolvedProfileImage.errorMessage) {
      return res.status(400).json({
        success: false,
        message: resolvedProfileImage.errorMessage,
      });
    }

    const adminData = {
      name: name.trim(),
      email: normalizedEmail,
      password,
      role: "ministry_admin",
      ministryId,
      departmentId: null,
      employeeId: finalEmployeeId,
      phone: normalizedPhone,
      designation: designation || "Ministry Administrator",
      profileImage: resolvedProfileImage.value || "",
      isAuthorizedOfficer:
        isAuthorizedOfficer !== undefined ? Boolean(isAuthorizedOfficer) : true,
    };

    if (permCheck.provided) {
      adminData.permissions = permCheck.permissions;
    }

    const admin = await User.create(adminData);

    try {
      await sendAccountCreatedEmail({
        email: admin.email,
        name: admin.name,
        userId: admin._id,
        employeeId: admin.employeeId || "",
        password,
        role: admin.role,
        departmentName: ministry.name,
      });
    } catch (mailError) {
      console.error(
        "Failed to send welcome email to ministry admin:",
        mailError.message,
      );
    }

    res.status(201).json({
      success: true,
      message: `Ministry Admin created successfully for ${ministry.name}`,
      data: admin,
    });
  } catch (error) {
    next(error);
  }
};

export const createDepartmentAdmin = async (req, res, next) => {
  try {
    const {
      name,
      email,
      password,
      departmentId,
      employeeId,
      phone,
      designation,
      profileImage,
      isAuthorizedOfficer,
      permissions,
    } = req.body;

    if (!name || !email || !password || !departmentId) {
      return res.status(400).json({
        success: false,
        message: "Name, email, password, and departmentId are required",
      });
    }

    const permCheck = validatePermissionsInput(permissions);
    if (!permCheck.valid) {
      return res.status(permCheck.status).json({
        success: false,
        message: permCheck.message,
        ...(permCheck.validKeys ? { validKeys: permCheck.validKeys } : {}),
      });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({
        success: false,
        message:
          "Please provide a valid email address (e.g. admin@example.com)",
      });
    }

    if (!isValidObjectId(departmentId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid departmentId format",
      });
    }

    const normalizedPhone = normalizePhone(phone);
    if (normalizedPhone && !isValidPhone(normalizedPhone)) {
      return res.status(400).json({
        success: false,
        message:
          "Please provide a valid 10-digit mobile number or E.164 format (e.g. +919876543210)",
      });
    }

    const normalizedEmail = normalizeEmail(email);

    // Verify department exists
    const department = await Department.findById(departmentId).populate(
      "ministryId",
      "code name",
    );
    if (!department) {
      return res.status(404).json({
        success: false,
        message: "Department not found",
      });
    }

    // Ministry Admin can only create Department Admins for departments within their ministry
    const deptMinistryId =
      department.ministryId?._id?.toString() ||
      department.ministryId?.toString();
    if (req.user?.role === "ministry_admin") {
      if (
        !req.user.ministryId ||
        deptMinistryId !== req.user.ministryId.toString()
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Forbidden: You can only create Department Admins for departments within your ministry",
        });
      }
    }

    // Check if email already registered
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "A user with this email already exists",
      });
    }

    if (normalizedPhone) {
      const existingPhone = await User.findOne({ phone: normalizedPhone });
      if (existingPhone) {
        return res.status(409).json({
          success: false,
          message: "A user with this phone number already exists",
        });
      }
    }

    // Auto-generate employeeId if not provided (e.g. "MORTH/ENG/001")
    let finalEmployeeId = (employeeId || "").trim().toUpperCase();
    if (finalEmployeeId) {
      const existingEmployeeId = await User.exists({
        employeeId: finalEmployeeId,
      });
      if (existingEmployeeId) {
        return res.status(409).json({
          success: false,
          message: "A user with this employeeId already exists",
        });
      }
    } else {
      finalEmployeeId = await generateNextEmployeeId(
        department._id,
        department.code,
        department.ministryId?.code,
      );
    }

    // Auto-generate employeeId if not provided (e.g. "MORTH/HQ/001")
    const resolvedProfileImage = resolveProfileImageValue(profileImage);
    if (resolvedProfileImage.errorMessage) {
      return res.status(400).json({
        success: false,
        message: resolvedProfileImage.errorMessage,
      });
    }

    const adminData = {
      name: name.trim(),
      email: normalizedEmail,
      password,
      role: "department_admin",
      departmentId,
      ministryId: department.ministryId?._id || department.ministryId || null,
      employeeId: finalEmployeeId,
      phone: normalizedPhone,
      designation: designation || "Department Administrator",
      profileImage: resolvedProfileImage.value || "",
      isAuthorizedOfficer:
        isAuthorizedOfficer !== undefined ? Boolean(isAuthorizedOfficer) : true,
    };

    if (permCheck.provided) {
      adminData.permissions = permCheck.permissions;
    }

    const admin = await User.create(adminData);

    // Send account creation email with login credentials
    try {
      await sendAccountCreatedEmail({
        email: admin.email,
        name: admin.name,
        userId: admin._id,
        employeeId: admin.employeeId,
        password,
        role: admin.role,
        departmentName: department.name,
      });
    } catch (mailError) {
      console.error(
        "Failed to send welcome email to department admin:",
        mailError.message,
      );
    }

    res.status(201).json({
      success: true,
      message: `Department Admin created successfully for ${department.name}`,
      data: admin,
    });
  } catch (error) {
    next(error);
  }
};

export const getProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id)
      .populate("departmentId", "name code description")
      .populate("ministryId", "name code description");
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    res.status(200).json({
      success: true,
      data: user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update current logged-in user's profile (including profileImage upload or URL)
 * Route: PATCH /api/users/profile
 */
export const updateProfile = async (req, res, next) => {
  try {
    const userId = req.user?.id || req.user?._id;
    const { name, phone, designation, profileImage } = req.body || {};

    const updates = {};

    if (name !== undefined) {
      const trimmedName = String(name).trim();
      if (trimmedName.length < 2 || trimmedName.length > 50) {
        return res.status(400).json({
          success: false,
          message: "Name must be between 2 and 50 characters",
        });
      }
      updates.name = trimmedName;
    }

    if (phone !== undefined) {
      const normalizedPhone = normalizePhone(phone);
      if (normalizedPhone && !isValidPhone(normalizedPhone)) {
        return res.status(400).json({
          success: false,
          message:
            "Please provide a valid 10-digit mobile number or E.164 format (e.g. +919876543210)",
        });
      }
      if (normalizedPhone) {
        const existingPhone = await User.findOne({
          phone: normalizedPhone,
          _id: { $ne: userId },
        });
        if (existingPhone) {
          return res.status(409).json({
            success: false,
            message: "A user with this phone number already exists",
          });
        }
      }
      updates.phone = normalizedPhone;
    }

    if (designation !== undefined) {
      updates.designation = String(designation || "").trim();
    }

    if (profileImage !== undefined) {
      const resolvedProfileImage = resolveProfileImageValue(profileImage);
      if (resolvedProfileImage.errorMessage) {
        return res.status(400).json({
          success: false,
          message: resolvedProfileImage.errorMessage,
        });
      }
      updates.profileImage = resolvedProfileImage.value;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid profile fields provided to update",
      });
    }

    const previousProfileImage = req.user?.profileImage;

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: updates },
      { new: true, runValidators: true },
    )
      .populate("departmentId", "name code description")
      .populate("ministryId", "name code description");

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: "User not found",
      });
    }

    if (
      updates.profileImage !== undefined &&
      previousProfileImage &&
      previousProfileImage !== updates.profileImage
    ) {
      deleteImage(previousProfileImage);
    }

    res.status(200).json({
      success: true,
      message: "Profile updated successfully",
      data: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Update Last Active Time for the logged-in user
 * Route: POST /api/users/last-active
 */
export const updateLastActiveTime = async (req, res, next) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.user.id,
      { lastActiveAt: new Date() },
      { new: true },
    );

    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    res.status(200).json({
      success: true,
      message: "Last active time updated successfully",
      data: {
        userId: user._id,
        lastActiveAt: user.lastActiveAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Super Admin: update permissions of ANY user
export const superAdminUpdatePermissions = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const permCheck = validatePermissionsInput(req.body, { required: true });
    if (!permCheck.valid) {
      return res.status(permCheck.status).json({
        success: false,
        message: permCheck.message,
        ...(permCheck.validKeys ? { validKeys: permCheck.validKeys } : {}),
      });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    // Ministry Admin can only update permissions of users within their ministry departments
    if (req.user.role === "ministry_admin") {
      if (!user.departmentId) {
        return res.status(403).json({
          success: false,
          message:
            "Forbidden: You can only update permissions for users within your ministry departments",
        });
      }
      const dept = await Department.findById(user.departmentId);
      if (
        !dept ||
        dept.ministryId?.toString() !== req.user.ministryId?.toString()
      ) {
        return res.status(403).json({
          success: false,
          message:
            "Forbidden: You can only update permissions for users within your ministry departments",
        });
      }
    }

    // Build dot-notation update for nested permissions
    const permissionUpdate = {};
    for (const [key, value] of Object.entries(permCheck.permissions)) {
      permissionUpdate[`permissions.${key}`] = value;
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: permissionUpdate },
      { new: true, runValidators: true },
    )
      .populate("departmentId", "name code")
      .populate("ministryId", "name code");

    res.status(200).json({
      success: true,
      message: "User permissions updated successfully",
      data: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

// Department Admin: update permissions of employees in their own department only
export const deptAdminUpdatePermissions = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const adminDeptId = req.user.departmentId?.toString();

    if (!adminDeptId) {
      return res
        .status(403)
        .json({
          success: false,
          message: "Department admin is not assigned to any department",
        });
    }

    const permCheck = validatePermissionsInput(req.body, { required: true });
    if (!permCheck.valid) {
      return res.status(permCheck.status).json({
        success: false,
        message: permCheck.message,
        ...(permCheck.validKeys ? { validKeys: permCheck.validKeys } : {}),
      });
    }

    const targetUser = await User.findById(userId);
    if (!targetUser) {
      return res
        .status(404)
        .json({ success: false, message: "User not found" });
    }

    // Dept admin can only update employees in their own department
    if (targetUser.departmentId?.toString() !== adminDeptId) {
      return res
        .status(403)
        .json({
          success: false,
          message:
            "You can only update permissions for users in your own department",
        });
    }

    // Dept admin cannot update another admin or super admin
    if (targetUser.role !== "employee") {
      return res
        .status(403)
        .json({
          success: false,
          message: "You can only update permissions for employees",
        });
    }

    // Build dot-notation update for nested permissions
    const permissionUpdate = {};
    for (const [key, value] of Object.entries(permCheck.permissions)) {
      permissionUpdate[`permissions.${key}`] = value;
    }

    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $set: permissionUpdate },
      { new: true, runValidators: true },
    ).populate("departmentId", "name code");

    res.status(200).json({
      success: true,
      message: "Employee permissions updated successfully",
      data: updatedUser,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get Total Summary Counts (Super Admin)
 * Route: GET /api/users/counts
 */
export const getUserCounts = async (req, res, next) => {
  try {
    const currentUserId = req.user?.id || req.user?._id;
    const currentAdminId =
      currentUserId && isValidObjectId(currentUserId)
        ? new mongoose.Types.ObjectId(currentUserId)
        : currentUserId;

    let userMatch = {};
    let deptFilter = {};
    if (req.user?.role === "ministry_admin" && req.user.ministryId) {
      const deptIds = await Department.find({
        ministryId: req.user.ministryId,
      }).distinct("_id");
      userMatch = { departmentId: { $in: deptIds } };
      deptFilter = { ministryId: req.user.ministryId };
    }

    // Single-roundtrip aggregation pipeline with $facet: consolidates 4 user count queries into 1
    const [userCountsResult, totalDepartments] = await Promise.all([
      User.aggregate([
        { $match: userMatch },
        {
          $facet: {
            totalUsers: [{ $count: "count" }],
            totalEmployees: [
              { $match: { role: "employee" } },
              { $count: "count" },
            ],
            totalAuthorizedOfficers: [
              { $match: { isAuthorizedOfficer: true } },
              { $count: "count" },
            ],
            totalAdminsExcludingHim: [
              {
                $match: {
                  _id: { $ne: currentAdminId },
                  role: {
                    $in: ["super_admin", "ministry_admin", "department_admin"],
                  },
                },
              },
              { $count: "count" },
            ],
          },
        },
      ]),
      Department.countDocuments(deptFilter),
    ]);

    const stats = userCountsResult?.[0] || {};
    const totalUsers = stats.totalUsers?.[0]?.count || 0;
    const totalEmployees = stats.totalEmployees?.[0]?.count || 0;
    const totalAuthorizedOfficers =
      stats.totalAuthorizedOfficers?.[0]?.count || 0;
    const totalAdminsExcludingHim =
      stats.totalAdminsExcludingHim?.[0]?.count || 0;

    res.status(200).json({
      success: true,
      data: {
        totalUsers,
        totalEmployees,
        totalAuthorizedOfficers,
        totalAdminsExcludingHim,
        totalDepartments,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const listUsers = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query);
    const {
      search,
      q,
      departmentId,
      role,
      isAuthorizedOfficer,
      onlyAdmins,
      adminOnly,
      onlyEmployees,
      employeesOnly,
      dateFrom,
      joinedDateFrom,
      dateTo,
      joinedDateTo,
      sortAlphabetical,
    } = req.query;

    const query = {};

    // Filter by Ministry for Ministry Admin
    if (req.user?.role === "ministry_admin" && req.user.ministryId) {
      const ministryDeptIds = await Department.find({
        ministryId: req.user.ministryId,
      }).distinct("_id");
      if (departmentId) {
        if (
          !ministryDeptIds.some(
            (id) => id.toString() === departmentId.toString(),
          )
        ) {
          return res
            .status(200)
            .json(
              formatPaginatedResponse({ total: 0, page, pageSize, data: [] }),
            );
        }
        query.departmentId = departmentId;
      } else {
        query.departmentId = { $in: ministryDeptIds };
      }
    } else if (req.user?.role === "department_admin") {
      if (
        !req.user.departmentId ||
        (departmentId &&
          departmentId.toString() !== req.user.departmentId.toString())
      ) {
        return res
          .status(200)
          .json(
            formatPaginatedResponse({ total: 0, page, pageSize, data: [] }),
          );
      }
      query.departmentId = req.user.departmentId;
    } else if (departmentId && mongoose.Types.ObjectId.isValid(departmentId)) {
      query.departmentId = departmentId;
    }

    // 1. Text Search across name, employee ID, email, designation
    const searchText = (search || q || "").trim();
    if (searchText) {
      const regex = new RegExp(escapeRegex(searchText), "i");
      query.$or = [
        { name: regex },
        { employeeId: regex },
        { email: regex },
        { designation: regex },
      ];
    }

    // 3. Admin / Employee / Specific Role Filter
    if (onlyAdmins === "true" || adminOnly === "true") {
      query.role = { $in: ["super_admin", "department_admin"] };
    } else if (onlyEmployees === "true" || employeesOnly === "true") {
      query.role = "employee";
    } else if (
      role &&
      [
        "super_admin",
        "ministry_admin",
        "department_admin",
        "employee",
      ].includes(role.toLowerCase())
    ) {
      query.role = role.toLowerCase();
    }

    // 4. Authorized Officer Filter
    if (isAuthorizedOfficer !== undefined) {
      if (isAuthorizedOfficer === "true" || isAuthorizedOfficer === true) {
        query.isAuthorizedOfficer = true;
      } else if (
        isAuthorizedOfficer === "false" ||
        isAuthorizedOfficer === false
      ) {
        query.isAuthorizedOfficer = false;
      }
    }

    // 5. Joined Date Filter (uses user.createdAt)
    const from = dateFrom || joinedDateFrom;
    const to = dateTo || joinedDateTo;
    if (from || to) {
      query.createdAt = {};
      if (from) {
        query.createdAt.$gte = new Date(from);
      }
      if (to) {
        const endDate = new Date(to);
        endDate.setHours(23, 59, 59, 999);
        query.createdAt.$lte = endDate;
      }
    }

    // 6. Sorting
    let sort = { createdAt: -1 };
    if (sortAlphabetical === "asc") {
      sort = { name: 1 };
    } else if (sortAlphabetical === "desc") {
      sort = { name: -1 };
    }

    const [total, users] = await Promise.all([
      User.countDocuments(query),
      User.find(query)
        .populate([
          { path: "departmentId", select: "name code" },
          { path: "ministryId", select: "name code" },
        ])
        .sort(sort)
        .skip(skip)
        .limit(pageSize),
    ]);

    res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data: users,
      }),
    );
  } catch (error) {
    next(error);
  }
};

const getDashboardDepartmentsList = async (req, res) => {
  const { page, pageSize, skip } = getPaginationParams(req.query, 10, 100);
  const { role, ministryId, departmentId } = req.user || {};

  const matchStage = { isActive: true };
  if (role === "ministry_admin") {
    if (!ministryId || !isValidObjectId(ministryId)) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage.ministryId = new mongoose.Types.ObjectId(ministryId);
  } else if (role === "department_admin" || role === "employee") {
    if (!departmentId || !isValidObjectId(departmentId)) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage._id = new mongoose.Types.ObjectId(departmentId);
  }

  const requestedMinistryId = String(req.query.ministryId || "").trim();
  if (requestedMinistryId) {
    if (!isValidObjectId(requestedMinistryId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid ministryId",
      });
    }
    const requestedMinistryObjId = new mongoose.Types.ObjectId(
      requestedMinistryId,
    );
    if (
      matchStage.ministryId &&
      !matchStage.ministryId.equals(requestedMinistryObjId)
    ) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage.ministryId = requestedMinistryObjId;
  }

  const [result] = await Department.aggregate([
    { $match: matchStage },
    { $sort: { createdAt: -1, _id: 1 } },
    {
      $facet: {
        metadata: [{ $count: "total" }],
        data: [
          { $skip: skip },
          { $limit: pageSize },
          {
            $lookup: {
              from: "users",
              let: { deptId: "$_id" },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ["$departmentId", "$$deptId"] },
                        { $eq: ["$role", "department_admin"] },
                      ],
                    },
                  },
                },
                { $limit: 1 },
                { $project: { _id: 0, name: 1 } },
              ],
              as: "adminInfo",
            },
          },
          {
            $lookup: {
              from: "users",
              let: { deptId: "$_id" },
              pipeline: [
                {
                  $match: {
                    $expr: {
                      $and: [
                        { $eq: ["$departmentId", "$$deptId"] },
                        { $in: ["$role", ["employee", "department_admin"]] },
                      ],
                    },
                  },
                },
                { $count: "count" },
              ],
              as: "employeeCountResult",
            },
          },
          {
            $project: {
              _id: 1,
              name: 1,
              code: 1,
              des: { $ifNull: ["$description", ""] },
              adminName: {
                $ifNull: [{ $arrayElemAt: ["$adminInfo.name", 0] }, ""],
              },
              employeesCount: {
                $ifNull: [{ $arrayElemAt: ["$employeeCountResult.count", 0] }, 0],
              },
            },
          },
        ],
      },
    },
  ]);

  const total = result?.metadata?.[0]?.total || 0;
  const data = result?.data || [];

  return res
    .status(200)
    .json(formatPaginatedResponse({ total, page, pageSize, data }));
};

const getDashboardUsersList = async (req, res) => {
  const { page, pageSize, skip } = getPaginationParams(req.query, 10, 100);
  const { role, ministryId, departmentId } = req.user || {};

  const matchStage = {};
  if (role === "ministry_admin") {
    if (!ministryId || !isValidObjectId(ministryId)) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage.ministryId = new mongoose.Types.ObjectId(ministryId);
  } else if (role === "department_admin" || role === "employee") {
    if (!departmentId || !isValidObjectId(departmentId)) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage.departmentId = new mongoose.Types.ObjectId(departmentId);
  }

  const requestedDepartmentId = String(req.query.departmentId || "").trim();
  if (requestedDepartmentId) {
    if (!isValidObjectId(requestedDepartmentId)) {
      return res.status(400).json({
        success: false,
        message: "Invalid departmentId",
      });
    }
    const requestedDeptObjId = new mongoose.Types.ObjectId(
      requestedDepartmentId,
    );
    if (
      matchStage.departmentId &&
      !matchStage.departmentId.equals(requestedDeptObjId)
    ) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage.departmentId = requestedDeptObjId;
  }

  const searchText = String(req.query.search || "").trim();
  if (searchText) {
    const escapedSearch = escapeRegex(searchText);
    const searchRegex = new RegExp(escapedSearch, "i");
    matchStage.$or = [{ name: searchRegex }, { designation: searchRegex }];
  }

  const [result] = await User.aggregate([
    { $match: matchStage },
    { $sort: { name: 1, _id: 1 } },
    {
      $facet: {
        metadata: [{ $count: "total" }],
        data: [
          { $skip: skip },
          { $limit: pageSize },
          {
            $project: {
              _id: 1,
              name: 1,
              designation: { $ifNull: ["$designation", ""] },
              status: { $ifNull: ["$currentStatus", "available"] },
            },
          },
        ],
      },
    },
  ]);

  const total = result?.metadata?.[0]?.total || 0;
  const data = result?.data || [];

  return res
    .status(200)
    .json(formatPaginatedResponse({ total, page, pageSize, data }));
};

const getDashboardMinistriesList = async (req, res) => {
  const { page, pageSize, skip } = getPaginationParams(req.query, 10, 100);
  const { role, ministryId } = req.user || {};

  const matchStage = {};
  if (role !== "super_admin") {
    if (!ministryId || !isValidObjectId(ministryId)) {
      return res
        .status(200)
        .json(formatPaginatedResponse({ total: 0, page, pageSize, data: [] }));
    }
    matchStage._id = new mongoose.Types.ObjectId(ministryId);
  }

  const [result] = await Ministry.aggregate([
    { $match: matchStage },
    { $sort: { createdAt: -1, _id: 1 } },
    {
      $facet: {
        metadata: [{ $count: "total" }],
        data: [
          { $skip: skip },
          { $limit: pageSize },
          {
            $project: {
              _id: 1,
              name: 1,
              code: 1,
            },
          },
        ],
      },
    },
  ]);

  const total = result?.metadata?.[0]?.total || 0;
  const data = result?.data || [];

  return res
    .status(200)
    .json(formatPaginatedResponse({ total, page, pageSize, data }));
};

/**
 * Get dashboard overview summary counts for current user:
 * total file access count, pending files, total self notification count
 * Supports optional ?getList=departments|users|ministry for paginated list views
 * GET /api/users/dashboard
 */
export const getUserDashboardSummary = async (req, res, next) => {
  try {
    const rawGetList = req.query.getList;
    if (rawGetList !== undefined && String(rawGetList).trim() !== "") {
      const listType = String(rawGetList).trim().toLowerCase();
      if (listType === "departments") {
        return await getDashboardDepartmentsList(req, res);
      }
      if (listType === "users") {
        return await getDashboardUsersList(req, res);
      }
      if (listType === "ministry") {
        return await getDashboardMinistriesList(req, res);
      }
      return res.status(400).json({
        success: false,
        message: "getList must be one of: departments, users, ministry",
      });
    }

    const userId = req.user.id || req.user._id;
    const userObjId = isValidObjectId(userId)
      ? new mongoose.Types.ObjectId(userId)
      : userId;

    const docScopeStages = buildDocumentScopePipelineStages({
      user: req.user,
      baseMatch: { status: { $ne: "withdrawn" } },
      includeCreatedByForDeptAdmin: true,
    });

    // Single-roundtrip aggregations in parallel: Document $facet + Notification $facet
    const [docMetricsResult, notifMetricsResult] = await Promise.all([
      Document.aggregate([
        ...docScopeStages,
        {
          $facet: {
            totalAccessible: [{ $count: "count" }],
            totalCreated: [
              { $match: { createdBy: userObjId } },
              {
                $lookup: {
                  from: "documentforwards",
                  let: { docId: "$_id" },
                  pipeline: [
                    {
                      $match: {
                        $expr: { $eq: ["$documentId", "$$docId"] },
                        forwardedBy: userObjId,
                        status: { $in: ["sent", "resend", "receive"] },
                        isDeletedForDept: false,
                      },
                    },
                    { $limit: 1 },
                    { $project: { _id: 1 } },
                  ],
                  as: "_createdSentFwds",
                },
              },
              { $match: { "_createdSentFwds.0": { $exists: false } } },
              { $count: "count" },
            ],
            totalPendingUrgent: [
              { $match: { status: { $nin: ["withdrawn", "archived"] } } },
              ...buildUserForwardLookupStages({
                userObjId,
                statuses: ["sent", "resend", "receive"],
                reviewFilter: {
                  $and: [
                    { priority: { $in: ["urgent", "immediate", "most_immediate"] } },
                    PENDING_REVIEW_FILTER,
                  ],
                },
                as: "_pendingUrgentFwds",
              }),
              { $count: "count" },
            ],
            totalPendingApproval: [
              { $match: { status: { $nin: ["withdrawn", "archived"] } } },
              ...buildUserForwardLookupStages({
                userObjId,
                statuses: ["sent", "resend", "receive"],
                reviewFilter: PENDING_REVIEW_FILTER,
                as: "_pendingApprovalFwds",
              }),
              { $count: "count" },
            ],
            totalApproved: [
              ...buildUserForwardLookupStages({
                userObjId,
                statuses: ["receive"],
                reviewFilter: { reviewStatus: "approved" },
                as: "_approvedFwds",
              }),
              { $count: "count" },
            ],
          },
        },
      ]),
      Notification.aggregate([
        {
          $match: {
            status: { $ne: "archived" },
            $or: [
              { broadcast: "self", createdBy: userObjId },
              { broadcast: "global" },
              { broadcast: "specific_user", targetUser: userObjId },
            ],
          },
        },
        {
          $lookup: {
            from: "notificationdeletes",
            let: { notifId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ["$notificationId", "$$notifId"] },
                  userId: userObjId,
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: "_deleted",
          },
        },
        { $match: { "_deleted.0": { $exists: false } } },
        {
          $lookup: {
            from: "notificationreads",
            let: { notifId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ["$notificationId", "$$notifId"] },
                  userId: userObjId,
                },
              },
              { $limit: 1 },
              { $project: { _id: 1 } },
            ],
            as: "_read",
          },
        },
        { $match: { "_read.0": { $exists: false } } },
        {
          $facet: {
            totalUnreadSelf: [
              { $match: { broadcast: "self" } },
              { $count: "count" },
            ],
            totalUnread: [
              { $match: { broadcast: { $ne: "self" } } },
              { $count: "count" },
            ],
          },
        },
      ]),
    ]);

    const docMetrics = docMetricsResult?.[0];
    const notifMetrics = notifMetricsResult?.[0];

    res.status(200).json({
      success: true,
      message: "User document counts retrieved successfully",
      data: {
        files: {
          totalAccessible: docMetrics?.totalAccessible?.[0]?.count || 0,
          totalCreated: docMetrics?.totalCreated?.[0]?.count || 0,
          totalPendingUrgent: docMetrics?.totalPendingUrgent?.[0]?.count || 0,
          totalPendingApproval:
            docMetrics?.totalPendingApproval?.[0]?.count || 0,
          totalApproved: docMetrics?.totalApproved?.[0]?.count || 0,
        },
        notifications: {
          totalUnreadSelf: notifMetrics?.totalUnreadSelf?.[0]?.count || 0,
          totalUnread: notifMetrics?.totalUnread?.[0]?.count || 0,
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * Get lightweight paginated target user options for File Forward (To) and Receipt (To / CC)
 * Route: GET /api/users/target-user-options
 */
export const getTargetUserOptions = async (req, res, next) => {
  try {
    const { page, pageSize, skip } = getPaginationParams(req.query, 20, 100);
    const { search, q, excludeSelf = "true" } = req.query;

    const matchStage = { isActive: true };

    // Role-based user scope
    const { role, ministryId, departmentId } = req.user || {};
    if (role === "ministry_admin") {
      if (!ministryId) {
        return res
          .status(200)
          .json(
            formatPaginatedResponse({ total: 0, page, pageSize, data: [] }),
          );
      }
      matchStage.ministryId = new mongoose.Types.ObjectId(ministryId);
    } else if (role === "department_admin" || role === "employee") {
      if (!departmentId) {
        return res
          .status(200)
          .json(
            formatPaginatedResponse({ total: 0, page, pageSize, data: [] }),
          );
      }
      matchStage.departmentId = new mongoose.Types.ObjectId(departmentId);
    }

    const currentUserId = req.user?.id || req.user?._id;
    if (
      String(excludeSelf).toLowerCase() !== "false" &&
      currentUserId &&
      isValidObjectId(currentUserId)
    ) {
      matchStage._id = { $ne: new mongoose.Types.ObjectId(currentUserId) };
    }

    const searchText = String(search || q || "").trim();
    if (searchText) {
      const escaped = searchText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const regex = new RegExp(escaped, "i");
      matchStage.$or = [{ name: regex }, { designation: regex }];
    }

    const [result] = await User.aggregate([
      { $match: matchStage },
      { $sort: { name: 1, _id: 1 } },
      {
        $facet: {
          metadata: [{ $count: "total" }],
          data: [
            { $skip: skip },
            { $limit: pageSize },
            {
              $project: {
                _id: 0,
                userid: "$_id",
                name: 1,
                designation: 1

              },
            },
          ],
        },
      },
    ]);

    const total = result?.metadata?.[0]?.total || 0;
    const data = result?.data || [];

    return res.status(200).json(
      formatPaginatedResponse({
        total,
        page,
        pageSize,
        data,
      }),
    );
  } catch (error) {
    next(error);
  }
};

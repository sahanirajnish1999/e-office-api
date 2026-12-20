import mongoose from 'mongoose';
import { Document } from '../../models/documents/document.model.js';

export const checkDocumentAccess = (requiredPermission = 'canView', { allowPendingReceiver = false } = {}) => {
  return async (req, res, next) => {
    try {
      const { id } = req.params;
      const docObjectId = mongoose.Types.ObjectId.isValid(id) ? new mongoose.Types.ObjectId(id) : id;

      const userIdRaw = req.user.id || req.user._id;
      const userIdStr = userIdRaw ? userIdRaw.toString() : null;
      const userObjectId =
        userIdStr && mongoose.Types.ObjectId.isValid(userIdStr) ? new mongoose.Types.ObjectId(userIdStr) : userIdStr;

      const userDeptStr = req.user.departmentId ? req.user.departmentId.toString() : null;
      const userDeptObjectId =
        userDeptStr && mongoose.Types.ObjectId.isValid(userDeptStr)
          ? new mongoose.Types.ObjectId(userDeptStr)
          : userDeptStr;

      const isMinistryAdmin = req.user.role === 'ministry_admin';
      const userMinistryStr = req.user.ministryId ? req.user.ministryId.toString() : null;
      const userMinistryObjId =
        userMinistryStr && mongoose.Types.ObjectId.isValid(userMinistryStr)
          ? new mongoose.Types.ObjectId(userMinistryStr)
          : null;

      // Single-roundtrip aggregation replacing up to 5 sequential DB queries
      const pipeline = [{ $match: { _id: docObjectId } }];

      if (req.user.role !== 'super_admin') {
        if (isMinistryAdmin && userMinistryObjId) {
          pipeline.push({
            $lookup: {
              from: 'departments',
              localField: 'departmentId',
              foreignField: '_id',
              pipeline: [{ $project: { ministryId: 1 } }],
              as: '_originDept',
            },
          });
        }

        if (isMinistryAdmin && (userObjectId || userMinistryObjId)) {
          const fwdPipeline = [
            {
              $match: {
                $expr: { $eq: ['$documentId', '$$docId'] },
                status: { $in: ['sent', 'resend', 'receive'] },
                isDeletedForDept: false,
                ...(userMinistryObjId ? {} : { targetUserId: userObjectId }),
              },
            },
          ];

          if (userMinistryObjId) {
            fwdPipeline.push(
              {
                $lookup: {
                  from: 'departments',
                  localField: 'targetDepartmentId',
                  foreignField: '_id',
                  pipeline: [{ $project: { ministryId: 1 } }],
                  as: '_targetDept',
                },
              },
              {
                $match: {
                  $or: [
                    ...(userObjectId ? [{ targetUserId: userObjectId }] : []),
                    { status: 'receive', '_targetDept.ministryId': userMinistryObjId },
                  ],
                },
              }
            );
          }

          fwdPipeline.push({
            $project: {
              targetUserId: 1,
              targetDepartmentId: 1,
              status: 1,
              accessControl: 1,
              targetAudience: 1,
              _targetDept: 1,
            },
          });

          pipeline.push({
            $lookup: {
              from: 'documentforwards',
              let: { docId: '$_id' },
              pipeline: fwdPipeline,
              as: '_accessForwards',
            },
          });
        } else {
          const forwardOrClauses = [];
          if (userObjectId) forwardOrClauses.push({ targetUserId: userObjectId });
          if (userDeptObjectId) {
            forwardOrClauses.push(
              allowPendingReceiver
                ? {
                    $or: [
                      { targetDepartmentId: userDeptObjectId, status: 'receive' },
                      {
                        targetDepartmentId: userDeptObjectId,
                        targetUserId: null,
                        status: { $in: ['sent', 'resend'] },
                      },
                    ],
                  }
                : { targetDepartmentId: userDeptObjectId }
            );
          }

          if (forwardOrClauses.length > 0) {
            pipeline.push({
              $lookup: {
                from: 'documentforwards',
                let: { docId: '$_id' },
                pipeline: [
                  {
                    $match: {
                      $expr: { $eq: ['$documentId', '$$docId'] },
                      status: allowPendingReceiver ? { $in: ['sent', 'resend', 'receive'] } : 'receive',
                      isDeletedForDept: false,
                      $or: forwardOrClauses,
                    },
                  },
                  {
                    $project: {
                      targetUserId: 1,
                      targetDepartmentId: 1,
                      status: 1,
                      accessControl: 1,
                      targetAudience: 1,
                    },
                  },
                ],
                as: '_accessForwards',
              },
            });
          }
        }

        if (userObjectId) {
          pipeline.push({
            $lookup: {
              from: 'documentpermissions',
              let: { docId: '$_id' },
              pipeline: [
                {
                  $match: {
                    $expr: { $eq: ['$documentId', '$$docId'] },
                    userId: userObjectId,
                  },
                },
                { $limit: 1 },
                { $project: { permissions: 1 } },
              ],
              as: '_userPerms',
            },
          });
        }
      }

      const [rawDoc] = await Document.aggregate(pipeline);

      if (!rawDoc) {
        return res.status(404).json({
          success: false,
          message: 'Document not found',
        });
      }

      const {
        _originDept = [],
        _accessForwards = [],
        _userPerms = [],
        ...docFields
      } = rawDoc;
      // Hydrate so downstream controllers calling req.document.save() continue working seamlessly
      const document = typeof Document.hydrate === 'function' ? Document.hydrate(docFields) : docFields;

      // Super admin has unrestricted access to all files
      if (req.user.role === 'super_admin') {
        req.document = document;
        req.userPermission = {
          canView: true,
          canRemark: true,
          canSuggestChange: true,
          canDownload: true,
          isSuperAdmin: true,
        };
        return next();
      }

      // Ministry Admin has access to documents in their ministry (origin or received forward),
      // documents they created/hold, or documents forwarded directly to them
      if (isMinistryAdmin) {
        const originDept = _originDept[0];
        const isOriginMinistryMatch =
          Boolean(userMinistryStr && originDept?.ministryId) &&
          originDept.ministryId.toString() === userMinistryStr;
        const isCreatorOrHolder =
          Boolean(userIdStr) &&
          (document.createdBy?.toString() === userIdStr ||
            document.currentHolderId?.toString() === userIdStr);
        const isDirectForwardTarget =
          Boolean(userIdStr) &&
          _accessForwards.some((f) => f.targetUserId && f.targetUserId.toString() === userIdStr);
        const isForwardedMinistryMatch =
          Boolean(userMinistryStr) &&
          _accessForwards.some(
            (f) =>
              f.status === 'receive' &&
              f._targetDept?.[0]?.ministryId &&
              f._targetDept[0].ministryId.toString() === userMinistryStr
          );

        if (
          isOriginMinistryMatch ||
          isCreatorOrHolder ||
          isDirectForwardTarget ||
          isForwardedMinistryMatch
        ) {
          req.document = document;
          req.userPermission = {
            canView: true,
            canRemark: true,
            canSuggestChange: true,
            canDownload: true,
            isMinistryAdmin: true,
          };
          return next();
        }
      }

      let hasAccess = false;
      let userPermission = {
        canView: false,
        canRemark: false,
        canSuggestChange: false,
        canDownload: false,
      };

      // 1. Check Originating Department Access
      const isOriginDept = userDeptStr && document.departmentId?.toString() === userDeptStr;
      if (isOriginDept && !document.isDeletedForOriginDept) {
        if (req.user.role === 'department_admin') {
          hasAccess = true;
          userPermission = {
            canView: true,
            canRemark: true,
            canSuggestChange: true,
            canDownload: true,
            isDeptAdmin: true,
          };
        } else {
          // Employee access level evaluation
          const docAccess = document.accessControl || document.targetAudience;
          if (docAccess === 'general' || docAccess === 'all_employees' || docAccess === 'department_only') {
            hasAccess = true;
            userPermission = {
              canView: true,
              canRemark: true,
              canSuggestChange: true,
              canDownload: true,
            };
          } else if (docAccess === 'restricted' && req.user.isAuthorizedOfficer) {
            hasAccess = true;
            userPermission = {
              canView: true,
              canRemark: true,
              canSuggestChange: true,
              canDownload: true,
            };
          }
        }
      }

      // 2. Check Direct User Forward Access (requires file to be received)
      if (!hasAccess && userIdStr) {
        const userForwardRecord = _accessForwards.find(
          (f) => f.targetUserId && f.targetUserId.toString() === userIdStr
        );

        if (userForwardRecord) {
          hasAccess = true;
          userPermission = {
            canView: true,
            canRemark: true,
            canSuggestChange: true,
            canDownload: true,
          };
        }
      }

      // 3. Check Forwarded Departments Access via DocumentForward collection
      if (!hasAccess && userDeptStr) {
        const forwardedRecord = _accessForwards.find(
          (f) =>
            f.targetDepartmentId &&
            f.targetDepartmentId.toString() === userDeptStr &&
            (!allowPendingReceiver || f.status === 'receive' || !f.targetUserId)
        );

        if (forwardedRecord) {
          if (req.user.role === 'department_admin') {
            hasAccess = true;
            userPermission = {
              canView: true,
              canRemark: true,
              canSuggestChange: true,
              canDownload: true,
              isForwardedDeptAdmin: true,
            };
          } else {
            const fwdAccess = forwardedRecord.accessControl || forwardedRecord.targetAudience;
            if (fwdAccess === 'general' || fwdAccess === 'all_employees') {
              hasAccess = true;
              userPermission = {
                canView: true,
                canRemark: true,
                canSuggestChange: true,
                canDownload: true,
              };
            } else if (fwdAccess === 'restricted' && req.user.isAuthorizedOfficer) {
              hasAccess = true;
              userPermission = {
                canView: true,
                canRemark: true,
                canSuggestChange: true,
                canDownload: true,
              };
            }
          }
        }
      }

      // 4. Check Individual User Permission via DocumentPermission Collection
      if (!hasAccess) {
        const specificPermission = _userPerms[0];

        if (specificPermission) {
          hasAccess = true;
          userPermission = { ...specificPermission.permissions };
        }
      }

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden: You do not have permission to access this document',
        });
      }

      // Check specific permission if requested (e.g., canRemark, canSuggestChange)
      if (requiredPermission && !userPermission[requiredPermission] && req.user.role !== 'department_admin') {
        return res.status(403).json({
          success: false,
          message: `Forbidden: You do not have '${requiredPermission}' permission on this document`,
        });
      }

      req.document = document;
      req.userPermission = userPermission;
      next();
    } catch (error) {
      next(error);
    }
  };
};

export default checkDocumentAccess;

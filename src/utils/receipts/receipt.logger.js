import { ReceiptLog } from '../../models/receipts/receipt.log.model.js';

// Propagate write failures to the caller so a failed audit write is visible.
export const recordReceiptLog = async ({ receipt, user, action, details = '', req }) => {
  const department = user.departmentId;
  return ReceiptLog.create({
    receiptId: receipt._id,
    receiptNumber: receipt.receiptNumber,
    userId: user.id || user._id,
    userName: user.name || user.email || 'User',
    userRole: user.role || 'employee',
    departmentId: department?._id || department || null,
    departmentName: user.departmentName || department?.name || '',
    action,
    details,
    ipAddress: req?.ip || req?.socket?.remoteAddress || '127.0.0.1',
  });
};

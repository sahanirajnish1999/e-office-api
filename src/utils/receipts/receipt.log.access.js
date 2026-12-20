export const canReadReceiptLogs = (user, receipt) => {
  const same = (a, b) => Boolean(a && b && a.toString() === b.toString());
  const userId = user?.id || user?._id;
  return user?.role === 'super_admin' ||
    (user?.role === 'ministry_admin' && same(user.ministryId, receipt.ministryId)) ||
    (user?.role === 'department_admin' && same(user.departmentId, receipt.departmentId)) ||
    same(userId, receipt.createdBy) || same(userId, receipt.currentHolderId);
};

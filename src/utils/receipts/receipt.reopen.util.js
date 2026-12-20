export const validateReceiptReopening = (receipt, userId, remarks) => {
  if (typeof remarks !== 'string' || !remarks.trim()) {
    return { status: 400, message: 'Reopening remarks are required' };
  }
  if (receipt.status !== 'closed') {
    return { status: 400, message: 'Receipt is not closed' };
  }
  const holderId = receipt.currentHolderId || receipt.createdBy;
  if (!userId || holderId?.toString() !== userId.toString()) {
    return { status: 403, message: 'Only the current holder of this receipt can reopen it' };
  }
  return null;
};

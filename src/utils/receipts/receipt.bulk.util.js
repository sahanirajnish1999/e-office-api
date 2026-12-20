export const validateReceiptBulkRequest = (body, isValidId) => {
  const { receiptIds, remarks } = body || {};
  if (!Array.isArray(receiptIds) || !receiptIds.length || receiptIds.length > 100) {
    return 'Provide between 1 and 100 receipt IDs';
  }
  if (receiptIds.some((id) => typeof id !== 'string' || !isValidId(id))) {
    return 'All receipt IDs must be valid';
  }
  if (new Set(receiptIds.map((id) => id.toLowerCase())).size !== receiptIds.length) {
    return 'Duplicate receipt IDs are not allowed';
  }
  if (typeof remarks !== 'string' || !remarks.trim()) return 'Remarks are required';
  return null;
};

// Run each action independently so a denied receipt does not block the others.
export const runReceiptBulk = async (receiptIds, execute) => {
  const results = [];
  for (const receiptId of receiptIds) {
    try {
      const result = await execute(receiptId);
      results.push({ receiptId, ...result });
    } catch {
      results.push({ receiptId, success: false, status: 500, message: 'Action failed; check receipt state before retrying' });
    }
  }
  return results;
};

export const summarizeReceiptBulk = (results, closing) => {
  const completedIds = [];
  const skippedStateIds = [];
  const unauthorizedIds = [];
  const notFoundIds = [];
  const ineligibleIds = [];
  const failedIds = [];
  for (const result of results) {
    if (result.success) completedIds.push(result.receiptId);
    else if (result.reason === 'alreadyClosed' || (!closing && result.status === 400)) skippedStateIds.push(result.receiptId);
    else if (result.status === 403) unauthorizedIds.push(result.receiptId);
    else if (result.status === 404) notFoundIds.push(result.receiptId);
    else if (result.status === 400) ineligibleIds.push(result.receiptId);
    else failedIds.push(result.receiptId);
  }
  return closing
    ? { requestedCount: results.length, closedCount: completedIds.length, closedIds: completedIds,
        alreadyClosedIds: skippedStateIds, unauthorizedIds, notFoundIds, ineligibleIds, failedIds }
    : { requestedCount: results.length, reopenedCount: completedIds.length, reopenedIds: completedIds,
        notClosedIds: skippedStateIds, unauthorizedIds, notFoundIds, failedIds };
};

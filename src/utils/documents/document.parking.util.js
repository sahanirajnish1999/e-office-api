// Apply before pagination and counting, after the existing Inbox scope stages.
export const excludeParkedDocuments = (userId) => [
  {
    $lookup: {
      from: 'documentparkings',
      let: { docId: '$_id' },
      pipeline: [
        { $match: { userId, status: 'parked', $expr: { $eq: ['$documentId', '$$docId'] } } },
        { $limit: 1 },
        { $project: { _id: 1 } },
      ],
      as: '_activeParking',
    },
  },
  { $match: { '_activeParking.0': { $exists: false } } },
  { $unset: '_activeParking' },
];

export const PARKING_LOG_ACTIONS = [
  'FILE_PARKED',
  'PARKING_DUE_DATE_UPDATED',
  'FILE_UNPARKED',
];

// Parking is private to the user who performed it, including in admin log views.
export const parkingLogVisibility = (userId) => ({
  $or: [
    { action: { $nin: PARKING_LOG_ACTIONS } },
    ...(userId ? [{ userId }] : []),
  ],
});

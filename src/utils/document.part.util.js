const inheritedFields = [
  'title', 'subject', 'priority', 'accessControl', 'language', 'nature', 'fileType',
  'mainCategory', 'subCategory', 'highlights', 'previousReferences', 'laterReferences', 'topHeadline', 'topSubHeadline',
  'topOtherDetails', 'footerDetails',
];

// Only metadata is inherited. Physical files and workflow records remain independent.
export function buildPartMetadata(parent, overrides = {}) {
  const metadata = {};
  for (const field of inheritedFields) {
    if (parent[field] !== undefined) {
      metadata[field] = field === 'highlights' ? Array.from(parent[field] || []) : parent[field];
    }
  }
  // Only the part description and remarks come from the request.
  if (Object.hasOwn(overrides, 'description')) {
    metadata.subject = overrides.description.trim();
  }
  if (Object.hasOwn(overrides, 'remarks')) {
    metadata.openingRemarks = overrides.remarks.trim();
  }
  return metadata;
}

export function partFileNumber(fileNumber, number) {
  return `${fileNumber} (Part ${number})`;
}

export function isClosedPartSource(status) {
  return ['archived', 'closed'].includes(String(status || '').toLowerCase());
}

import { buildPartMetadata, isClosedPartSource } from './document.part.util.js';

export function volumeSourceError(file) {
  if ((file.documentKind && file.documentKind !== 'main') || file.parentDocumentId)
    return 'Only main files can have volumes.';
  if (file.nature !== 'physical') return 'Only physical files can have volumes.';
  if (isClosedPartSource(file.status) || file.status === 'withdrawn')
    return 'Closed, archived or withdrawn files cannot have volumes.';
  return null;
}

export function volumeFileNumber(fileNumber, number) {
  return `${fileNumber} (Volume ${number})`;
}

export function buildVolumeMetadata(parent, body) {
  return buildPartMetadata(parent, body);
}

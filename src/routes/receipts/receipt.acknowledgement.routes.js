import { Router } from 'express';
import {
  listAcknowledgements, listPublicAcknowledgementRecipients, getAcknowledgement,
  editAcknowledgement, signAcknowledgement, sendAcknowledgement, streamAcknowledgementFile,
} from '../../controllers/receipts/receipt.acknowledgement.controller.js';
import { acknowledgementPdfUpload } from '../../middlewares/receipts/receipt.acknowledgement.upload.js';
export { acknowledgementPdfUpload } from '../../middlewares/receipts/receipt.acknowledgement.upload.js';

const router = Router();
router.get('/', listAcknowledgements);
router.get('/public-recipients', listPublicAcknowledgementRecipients);
router.get('/:id/file/stream', streamAcknowledgementFile);
router.get('/:id', getAcknowledgement);
router.patch('/:id', acknowledgementPdfUpload('acknowledgementFile'), editAcknowledgement);
router.post('/:id/sign', acknowledgementPdfUpload('signedFile'), signAcknowledgement);
router.post('/:id/send', sendAcknowledgement);
export default router;

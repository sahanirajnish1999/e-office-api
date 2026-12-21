import { Router } from 'express';
import {
  listAcknowledgements, listPublicAcknowledgementRecipients, getAcknowledgement,
  editAcknowledgement, signAcknowledgement, sendAcknowledgement, streamAcknowledgementFile,
} from '../../controllers/receipts/receipt.acknowledgement.controller.js';
import {
  requestAcknowledgementSignature, verifyAcknowledgementSignature,
  viewAcknowledgementSignatureImage, listAcknowledgementSignatures,
} from '../../controllers/receipts/receipt.acknowledgement.signature.controller.js';
import { acknowledgementPdfUpload } from '../../middlewares/receipts/receipt.acknowledgement.upload.js';
export { acknowledgementPdfUpload } from '../../middlewares/receipts/receipt.acknowledgement.upload.js';

const router = Router();
router.get('/', listAcknowledgements);
router.get('/public-recipients', listPublicAcknowledgementRecipients);
router.get('/:id/file/stream', streamAcknowledgementFile);
router.post('/:id/signatures/request', requestAcknowledgementSignature);
router.post('/:id/signatures/:sigId/verify-otp', verifyAcknowledgementSignature);
router.get('/:id/signatures/:sigId/image', viewAcknowledgementSignatureImage);
router.get('/:id/signatures', listAcknowledgementSignatures);
router.get('/:id', getAcknowledgement);
router.patch('/:id', acknowledgementPdfUpload('acknowledgementFile'), editAcknowledgement);
router.post('/:id/sign', acknowledgementPdfUpload('signedFile'), signAcknowledgement);
router.post('/:id/send', sendAcknowledgement);
export default router;

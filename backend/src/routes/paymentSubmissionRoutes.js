const express = require('express');
const paymentSubmissionController = require('../controllers/paymentSubmissionController');
const { verifyToken, authorizeStaff, authorizeRoles, authorizePermissions } = require('../middlewares/auth');
const { uploadPaymentProofMiddleware, uploadPaymentProofPairMiddleware } = require('../config/upload');

const router = express.Router();

// A patient submits their own proof. Reception may do it on their behalf for someone who paid
// online and then rang the clinic, so the role list is the booking-side one — and it is paired
// with a permission, which verifyRbacWiring then insists every named role holds.
router.post(
  '/',
  verifyToken,
  authorizeRoles('SuperAdmin', 'Admin', 'Receptionist', 'Client'),
  authorizePermissions('billing:submit_proof'),
  uploadPaymentProofMiddleware,
  paymentSubmissionController.submit
);

// [1.175.0] Both of a patient's transfers in one request, when the screenshot shows less than the
// bill and they send the rest at once: either both are recorded, or neither.
router.post(
  '/with-topup',
  verifyToken,
  authorizeRoles('SuperAdmin', 'Admin', 'Receptionist', 'Client'),
  authorizePermissions('billing:submit_proof'),
  uploadPaymentProofPairMiddleware,
  paymentSubmissionController.submitWithTopup
);

// Before '/:id' so 'pending' is never read as an id.
router.get('/pending', verifyToken, authorizeStaff, authorizePermissions('billing:read'), paymentSubmissionController.getPending);

// Reading past decisions is billing:read, not billing:process — looking is not taking money, and
// Admin oversees the cash-up without being able to transact on it.
router.get('/reviewed', verifyToken, authorizeStaff, authorizePermissions('billing:read'), paymentSubmissionController.getReviewed);

// A client reads their own; the service enforces ownership per patient profile.
router.get('/visit/:visitId', verifyToken, paymentSubmissionController.getForVisit);
router.get('/:id/proof', verifyToken, paymentSubmissionController.getProof);

// Deciding is taking money, so it is the same permission as taking a payment at the counter.
router.post('/:id/verify', verifyToken, authorizeStaff, authorizePermissions('billing:process'), paymentSubmissionController.verify);
router.post('/:id/reject', verifyToken, authorizeStaff, authorizePermissions('billing:process'), paymentSubmissionController.reject);
// [1.175.0] Short payments: confirmed short, the decision taken back, a further transfer recorded at
// the counter for a payment-locked visit (screenshot optional), and an overpayment handed back.
router.post('/:id/short', verifyToken, authorizeStaff, authorizePermissions('billing:process'), paymentSubmissionController.short);
router.post('/:id/undo-short', verifyToken, authorizeStaff, authorizePermissions('billing:process'), paymentSubmissionController.undoShort);
router.post('/visit/:visitId/transfer', verifyToken, authorizeStaff, authorizePermissions('billing:process'), uploadPaymentProofMiddleware, paymentSubmissionController.recordTransfer);
router.post('/returns/:paymentId', verifyToken, authorizeStaff, authorizePermissions('billing:process'), paymentSubmissionController.markReturned);

module.exports = router;

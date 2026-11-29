const express = require('express');
const authController = require('../controllers/authController');
const { verifyToken } = require('../middlewares/auth');
const { uploadAvatarMiddleware } = require('../config/upload');

const router = express.Router();

// Rate limits for the unauthenticated routes are applied in app.js, where every limiter lives:
// the code-sending bucket on /register, /codes/resend and /forgot-password, and the failed-attempt
// bucket on /login, /register/verify and /reset-password.
router.post('/register', authController.register);
router.post('/register/verify', authController.verifyRegistration);
router.post('/codes/resend', authController.resendCode);
router.post('/login', authController.login);
router.post('/forgot-password', authController.forgotPassword);
router.post('/reset-password', authController.resetPassword);
router.post('/google', authController.googleLogin);
// [1.198.0] The second step, with the ticket /login or /google returned. Limited in app.js (failures).
router.post('/two-step/verify', authController.verifyTwoStep);
router.post('/two-step/enrol', authController.startTwoStepEnrolment);
router.post('/two-step/enrol/confirm', authController.confirmTwoStepEnrolment);
router.get('/me', verifyToken, authController.getProfile);
router.put('/me', verifyToken, authController.updateProfile);
// [1.189.0] The portal's guided tour, seen. Anyone's own account; it only stamps a time.
router.post('/me/tour-seen', verifyToken, authController.markTourSeen);
router.put('/change-password', verifyToken, authController.changePassword);
// [1.136.0] An existing account proving its address before it accepts a patient record.
router.post('/email-check', verifyToken, authController.startEmailCheck);
router.post('/email-check/confirm', verifyToken, authController.confirmEmailCheck);
// [1.147.0] A patient changes their sign-in email: password, then a code sent to the new address.
router.post('/email-change', verifyToken, authController.startEmailChange);
router.post('/email-change/confirm', verifyToken, authController.confirmEmailChange);
router.post('/me/avatar', verifyToken, uploadAvatarMiddleware, authController.uploadAvatar);
router.delete('/me/avatar', verifyToken, authController.deleteAvatar);
router.get('/me/avatar', verifyToken, authController.getAvatarFile);

module.exports = router;

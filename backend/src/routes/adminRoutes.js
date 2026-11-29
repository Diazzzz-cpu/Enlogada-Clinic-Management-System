const express = require('express');
const adminController = require('../controllers/adminController');
const cashCountController = require('../controllers/cashCountController');
const staffLicenseController = require('../controllers/staffLicenseController');
const twoStepController = require('../controllers/twoStepController');
const { verifyToken, authorizeStaff, authorizePermissions, authorizeRoles } = require('../middlewares/auth');

const router = express.Router();

// Module 12 (Admin Dashboard): staff account management, scoped to the 5 operational roles
// only. Admin/SuperAdmin account management is Module 13's responsibility.
// [1.162.0] How the clinic counts its cash. A setting of the clinic's, so SuperAdmin's.
router.get('/settings/cash-drawers', verifyToken, authorizeRoles('SuperAdmin'), cashCountController.getDrawers);
router.put('/settings/cash-drawers', verifyToken, authorizeRoles('SuperAdmin'), cashCountController.setDrawers);
router.get('/staff', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), adminController.getStaff);
router.post('/staff', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), adminController.createStaff);
router.patch('/staff/:id/status', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), adminController.updateStaffStatus);
// [1.129.0] One or more of the five front-line roles. Audited.
router.put('/staff/:id/roles', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), adminController.updateStaffRoles);

// UI/UX Modernization Phase 11: edits an existing staff member's own name/email/contact number
// (never role — that stays a separate, more sensitive surface). Previously the only recourse
// for a typo'd account was deactivating and recreating it from scratch.
router.patch('/staff/:id', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), adminController.updateStaffDetails);

// Feature Gap Plan Phase A: Admin sets a temporary password for a locked-out staff member —
// previously the only recourse was deactivating and recreating the account.
router.patch('/staff/:id/password', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), adminController.resetStaffPassword);
// [1.198.0] A lost phone: the account sets up two-step sign-in again at its next sign-in, and its sessions end.
// An Admin's or a Super Admin's needs a Super Admin, and never their own (twoStepService.resetFor).
router.delete('/staff/:id/two-step', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), twoStepController.reset);

// [1.184.0] PRC licences, on Staff Accounts. Each change audited.
router.get('/licenses', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), staffLicenseController.list);
router.post('/licenses', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), staffLicenseController.create);
router.put('/licenses/:id', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), staffLicenseController.update);
router.delete('/licenses/:id', verifyToken, authorizeStaff, authorizePermissions('staff:manage'), staffLicenseController.remove);

// Feature Gap Plan Phase D: recent activity across the sensitive actions this session's phases
// added logging for (payments, staff accounts, HMO providers, result corrections).
router.get('/activity', verifyToken, authorizeStaff, authorizePermissions('audit:view'), adminController.getActivity);

// [1.148.0] The nightly backup's last outcome, read from the Activity Log beside it.
router.get('/backups', verifyToken, authorizeStaff, authorizePermissions('audit:view'), adminController.getBackupStatus);

module.exports = router;

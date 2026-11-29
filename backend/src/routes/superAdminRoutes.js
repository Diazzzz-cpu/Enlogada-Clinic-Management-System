const express = require('express');
const superAdminController = require('../controllers/superAdminController');
const twoStepController = require('../controllers/twoStepController');
const { verifyToken, authorizeRoles } = require('../middlewares/auth');

const router = express.Router();

// Module 13 (Super Admin Management): elevated account management. SuperAdmin-only — Admin
// must not be able to create or manage Admin/SuperAdmin accounts, including its own.
router.get('/accounts', verifyToken, authorizeRoles('SuperAdmin'), superAdminController.getElevatedAccounts);
router.post('/accounts', verifyToken, authorizeRoles('SuperAdmin'), superAdminController.createElevatedAccount);
router.patch('/accounts/:id/status', verifyToken, authorizeRoles('SuperAdmin'), superAdminController.updateElevatedAccountStatus);
// [1.198.0] Two-step sign-in: an Admin's or another Super Admin's reset, and the per-role switch. By ROLE,
// like the rest of this file, so neither can be granted on the grid.
router.delete('/accounts/:id/two-step', verifyToken, authorizeRoles('SuperAdmin'), twoStepController.reset);
router.get('/two-step/roles', verifyToken, authorizeRoles('SuperAdmin'), twoStepController.listRoles);
router.put('/two-step/roles/:role', verifyToken, authorizeRoles('SuperAdmin'), twoStepController.setRole);

module.exports = router;

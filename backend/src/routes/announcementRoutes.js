const express = require('express');
const announcementController = require('../controllers/announcementController');
const { verifyToken, authorizeRoles } = require('../middlewares/auth');

const router = express.Router();

// [1.176.0] Announcements on the public home page.
//
// What shows now is public: the home page reads it before anyone signs in, and it carries only the
// words and when they stop showing.
router.get('/showing', announcementController.getShowing);

// Posting to the public site is the same tier as the clinic's hours, pricing and staffing, so it is
// Admin's and SuperAdmin's by ROLE, as Clinic Schedule is (no permission minted that nobody holds).
router.get('/', verifyToken, authorizeRoles('SuperAdmin', 'Admin'), announcementController.list);
router.post('/', verifyToken, authorizeRoles('SuperAdmin', 'Admin'), announcementController.create);
router.put('/:id', verifyToken, authorizeRoles('SuperAdmin', 'Admin'), announcementController.update);
router.post('/:id/end', verifyToken, authorizeRoles('SuperAdmin', 'Admin'), announcementController.endNow);

module.exports = router;

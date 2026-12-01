const express = require('express');
const resultController = require('../controllers/resultController');
const staffLicenseController = require('../controllers/staffLicenseController');
const { verifyToken, authorizeStaff, authorizeRoles, authorizePermissions } = require('../middlewares/auth');
const { uploadResultFileMiddleware } = require('../config/upload');

const router = express.Router();

// Role split on this router is deliberate and asymmetric: Admin READS everything here, but does
// not WRITE. A test_result records the clinician who authored and released it, so an Admin
// entering findings or releasing a result puts the clinic manager's name on a clinical record
// they did not produce — and that same role administers staff accounts and the audit log.
// SuperAdmin keeps the write routes as break-glass for an unstaffed department.
// The sidebar reflects the same boundary; see frontend/src/config/navigation.js.

// Department staff views pending tests by category (Laboratory, Xray, Ultrasound)
// [1.163.0] The banner: patients past the turnaround with no report, in this person's own departments.
router.get('/overdue', verifyToken, authorizeStaff, authorizePermissions('results:read'), resultController.getOverdue);
router.get('/pending/:category', verifyToken, authorizeStaff, authorizePermissions('results:read'), resultController.getPending);
// [1.184.0] Before a release: the department's signatories' licences and the releaser's own, if due. Warns only.
router.get('/licence-check/:category', verifyToken, authorizeStaff, authorizePermissions('results:release'), staffLicenseController.forRelease);

// UI/UX Phase 1: department staff review results they've already released, by category
router.get('/released/:category', verifyToken, authorizeStaff, authorizePermissions('results:read'), resultController.getReleased);

// Department staff updates a visit_test status (Processing, Completed, etc.)
router.put('/test-status/:visitTestId', verifyToken, authorizeStaff, authorizePermissions('results:write'), resultController.updateTestStatus);
router.patch('/test-status/:visitTestId', verifyToken, authorizeStaff, authorizePermissions('results:write'), resultController.updateTestStatus);

// Department staff uploads findings for a visit_test — multipart/form-data with an optional
// 'file' field (Feature Gap Plan Phase B); findings/remarks still arrive as regular text fields.
router.post('/:visitTestId', verifyToken, authorizeStaff, authorizePermissions('results:write'), uploadResultFileMiddleware, resultController.uploadResult);

// Download the uploaded result file — authenticated, ownership-checked inside the service (staff
// department match or Client-owns-this-patient), never a public static path (PHI).
router.get('/:visitTestId/file', verifyToken, resultController.downloadResultFile);

// [1.108.0] Saving a report happens in the browser, so the browser reports it here for the audit
// log. [1.206.0] Download only: the clinic prints its reports outside the system. Staff only: a patient's own copies are not logged, as with every other read of
// their own record.
router.post('/:visitTestId/copies', verifyToken, authorizeStaff, authorizePermissions('results:read'), resultController.recordReportCopy);

// Department staff releases result and triggers email notification
router.post('/:visitTestId/release', verifyToken, authorizeStaff, authorizePermissions('results:release'), resultController.releaseResult);

// [1.156.0] Pull a released report back: released on the wrong patient, or the wrong file. Whoever may
// authorise a report reaching a patient may take it back; the service keeps it to their department.
router.post('/:visitTestId/withdraw', verifyToken, authorizeStaff, authorizePermissions('results:release'), resultController.withdrawResult);

// Re-send a released report to the patient. Gated on `results:release` rather than a permission
// of its own: whoever may authorise a report reaching a patient may put it in front of them
// again, and a separate `results:email` would be held by nobody until somebody remembered to
// grant it — leaving the clinic with no way to answer "I never got it". The service refuses
// anything not already released, so this cannot become a side door around authorisation.
router.post('/:visitTestId/email', verifyToken, authorizeStaff, authorizePermissions('results:release'), resultController.emailResult);
// [1.202.0] Who collected the printed report, and that the receipt was shown: whoever may release it.
router.post('/:visitTestId/collected', verifyToken, authorizeStaff, authorizePermissions('results:release'), resultController.recordCollection);
// [1.204.0] Correcting that entry: the same people, a typed reason, the earlier entry kept in the Activity Log.
router.put('/:visitTestId/collected', verifyToken, authorizeStaff, authorizePermissions('results:release'), resultController.correctCollection);

// View patient result history (staff or client viewing own patient)
router.get('/history/:patientId', verifyToken, authorizeRoles('SuperAdmin', 'Admin', 'Laboratory Staff', 'Xray Staff', 'Ultrasound Staff', 'Client'), authorizePermissions('results:read'), resultController.getPatientHistory);

// The amendment history for a test — every version, newest first. Read-only, and gated like the
// other result reads: a superseded version is every bit as much PHI as the current one. Admin is
// included because reviewing what a report used to say is oversight, not clinical authorship.
router.get('/:visitTestId/versions', verifyToken, authorizeStaff, authorizePermissions('results:read'), resultController.getVersionHistory);

router.get('/:visitTestId', verifyToken, authorizeStaff, authorizePermissions('results:read'), resultController.getResult);

module.exports = router;

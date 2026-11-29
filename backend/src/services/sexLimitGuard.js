const visitRepository = require('../repositories/visitRepository');
const testRepository = require('../repositories/testRepository');
const auditService = require('./auditService');
const { ConflictError, ValidationError } = require('../errors');
const { isStaffUser } = require('../constants/roles');
const {
  blocks, packageSexLimit, reasonProblem, testsMessage, packageMessage, listNames,
} = require('../utils/sexLimit');

/**
 * A service for one sex only, checked where a test reaches a visit. [1.183.0]
 *
 * Called by BOTH ways onto a visit, testService.attachTests and packageService.attachPackages, inside
 * the caller's transaction once the visit exists. Every path that puts a test on a visit goes through
 * one of the two (booking, the same-slot merge, a walk-in, adding a test, a patient's own add), so
 * none of them can forget it.
 *
 * - A PACKAGE is never taken in part and never overridden: a package any of whose tests is limited
 *   to the other sex is refused, for staff and patients alike. The patient orders the tests they need
 *   one at a time.
 * - A single TEST is refused for a patient, who is sent to the desk. A member of staff may go ahead
 *   with a typed reason (`sexLimitReason`), which goes on the Activity Log under their name.
 *
 * The refusal carries `details` the screens act on: `sexLimitedTests` (and `reasonRequired`, for
 * staff) or `sexLimitedPackages`.
 */

const fullName = (v) => [v.first_name, v.last_name].filter(Boolean).join(' ');

/**
 * Packages first, because nothing overrides them.
 * @param {number} visitId
 * @param {Array<{ id:number, name:string, components:Array<{ testId:number, name:string, sexLimit?:string|null }> }>} packages
 */
async function assertPackagesAllowed(visitId, packages) {
  if (!packages || packages.length === 0) return;
  const visit = await visitRepository.findVisitById(visitId);
  if (!visit) return;
  const refused = [];
  for (const pkg of packages) {
    // [1.185.0] Its own limit as well as its tests'.
    const { limit } = packageSexLimit(pkg.components, pkg.ownSexLimit);
    if (blocks(limit, visit.patient_sex)) {
      refused.push({ pkg, limit, tests: pkg.components.filter((c) => blocks(c.sexLimit, visit.patient_sex)) });
    }
  }
  if (refused.length === 0) return;
  const first = refused[0];
  const error = new ConflictError(
    refused.length === 1
      ? packageMessage({ pkg: first.pkg, tests: first.tests, limit: first.limit, patientName: fullName(visit), sex: visit.patient_sex })
      : `${listNames(refused.map((r) => r.pkg.name))} are each for ${String(first.limit).toLowerCase()} patients only, and ${fullName(visit)}'s record says ${String(visit.patient_sex).toLowerCase()}. A package is taken whole or not at all: choose the tests you need one at a time instead.`
  );
  error.details = {
    sexLimitedPackages: refused.map((r) => ({
      packageId: r.pkg.id, packageName: r.pkg.name, sexLimit: r.limit, tests: r.tests.map((t) => t.name),
    })),
  };
  throw error;
}

/**
 * Single tests.
 * @param {number} visitId
 * @param {Array<{ id:number, name:string, sex_limit?:string|null }>} tests  catalogue rows
 * @param {{ requestingUser?: object, reason?: string }} options
 */
async function assertTestsAllowed(visitId, tests, { requestingUser = null, reason } = {}) {
  if (!tests || tests.length === 0) return;
  const limited = tests.filter((t) => t.sex_limit);
  if (limited.length === 0) return;

  const visit = await visitRepository.findVisitById(visitId);
  if (!visit) return;
  // A test already on the visit was allowed when it was added; sending it again asks nothing.
  const onVisit = new Set((await testRepository.findTestsByVisitId(visitId)).map((l) => l.test_id));
  const blocked = limited.filter((t) => blocks(t.sex_limit, visit.patient_sex) && !onVisit.has(t.id));
  if (blocked.length === 0) return;

  const staff = isStaffUser(requestingUser);
  if (staff && reason !== undefined && reason !== null && String(reason).trim() !== '') {
    const problem = reasonProblem(reason);
    if (problem) throw new ValidationError(problem);
    await auditService.log({
      actorId: requestingUser?.userId,
      action: 'visit_test.sex_limit_overridden',
      entityType: 'patient_visit',
      entityId: Number(visitId),
      description: `Added ${listNames(blocked.map((t) => t.name))} for ${fullName(visit)}, whose record says ${String(visit.patient_sex).toLowerCase()} (for ${String(blocked[0].sex_limit).toLowerCase()} patients only). Reason: "${String(reason).trim()}"`,
    });
    return;
  }

  const error = new ConflictError(testsMessage({
    tests: blocked.map((t) => ({ name: t.name, sexLimit: t.sex_limit })),
    patientName: fullName(visit),
    sex: visit.patient_sex,
    staff,
  }));
  error.details = {
    sexLimitedTests: blocked.map((t) => ({ testId: t.id, testName: t.name, sexLimit: t.sex_limit })),
    reasonRequired: staff,
  };
  throw error;
}

module.exports = { assertPackagesAllowed, assertTestsAllowed };

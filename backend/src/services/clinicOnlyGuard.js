const visitRepository = require('../repositories/visitRepository');
const { ConflictError } = require('../errors');
const { isStaffUser } = require('../constants/roles');
const { isAdult } = require('../utils/accountHolder');
const { listNames } = require('../utils/sexLimit');
const { ymd, today } = require('./accountHolderGuard');

/**
 * A result given at the clinic only (`tests.release_in_person_only`), for a patient under 18: booked at
 * the desk, never from a patient account. [1.188.0] The test's name is otherwise visible on the
 * guardian's account (the clinic's choice, docs/ASSUMED_CLINIC_ANSWERS.md). Every package holds HIV
 * Screening, so for a child no package can be booked online.
 *
 * Called by both ways onto a visit, after the sex-limit guard, inside the caller's transaction.
 */
async function minorPatient(visitId) {
  const visit = await visitRepository.findVisitById(visitId);
  if (!visit) return null;
  const birthdate = ymd(visit.patient_birthdate);
  return birthdate && !isAdult(birthdate, today()) ? visit : null;
}

const fullName = (v) => [v.first_name, v.last_name].filter(Boolean).join(' ');

/** Single tests: catalogue rows carrying `release_in_person_only`. */
async function assertTestsBookable(visitId, tests, requestingUser) {
  if (isStaffUser(requestingUser)) return;
  const clinicOnly = (tests || []).filter((t) => t.release_in_person_only);
  if (clinicOnly.length === 0) return;
  const minor = await minorPatient(visitId);
  if (!minor) return;
  const names = listNames(clinicOnly.map((t) => t.name));
  const error = new ConflictError(`${names} ${clinicOnly.length > 1 ? 'are' : 'is'} given at the clinic, and for a patient under 18 ${clinicOnly.length > 1 ? 'they are' : 'it is'} booked at the clinic's front desk. ${fullName(minor)}'s other tests can be booked here.`);
  error.details = { clinicOnlyTests: clinicOnly.map((t) => ({ testId: t.id, testName: t.name })) };
  throw error;
}

/** Packages: `{ name, components: [{ name, clinicOnly }] }`. */
async function assertPackagesBookable(visitId, packages, requestingUser) {
  if (isStaffUser(requestingUser)) return;
  const holding = (packages || []).filter((p) => p.components.some((c) => c.clinicOnly));
  if (holding.length === 0) return;
  const minor = await minorPatient(visitId);
  if (!minor) return;
  const inside = listNames([...new Set(holding.flatMap((p) => p.components.filter((c) => c.clinicOnly).map((c) => c.name)))]);
  const error = new ConflictError(`${listNames(holding.map((p) => p.name))} ${holding.length > 1 ? 'include' : 'includes'} ${inside}, whose result is given at the clinic, in person, so for a patient under 18 ${holding.length > 1 ? 'these packages are' : 'the package is'} booked at the clinic's front desk, not online. You can book ${holding.length > 1 ? 'them' : 'it'} there, or book ${fullName(minor)}'s other tests here one at a time.`);
  error.details = { clinicOnlyPackages: holding.map((p) => ({ packageId: p.id, packageName: p.name })) };
  throw error;
}

module.exports = { assertTestsBookable, assertPackagesBookable };

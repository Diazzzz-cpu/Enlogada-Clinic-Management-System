// Mirrors backend/src/controllers/patientController.js's authoritative required-field list
// (patientTypeId, firstName, lastName, birthdate, sex), which itself mirrors the NOT NULL
// columns on the `patients` table in database/schema.sql.
// [1.161.0] A patient is not asked for a type, so only the desk's forms pass `needsType`.
import { isPhMobile, MOBILE_FORMAT_MESSAGE } from '../lib/phone';

export function validatePatientProfile({ patientTypeId, firstName, lastName, birthdate, sex, email, emergencyContactNumber }, { needsType = true } = {}) {
  if (
    (needsType && !patientTypeId) ||
    !String(firstName ?? '').trim() ||
    !String(lastName ?? '').trim() ||
    !birthdate ||
    !sex
  ) {
    return `${needsType ? 'Patient type, first' : 'First'} name, last name, birthdate, and sex are required.`;
  }

  // Optional, and it stays optional — a patient entitled to their result is never turned away for
  // not having email. But when one IS given it is where a medical report will be sent, so a slip
  // at the counter is worth catching while the patient is still standing there.
  //
  // A MIRROR of normaliseEmail in backend/src/services/patientService.js, which is authoritative.
  // This exists to save a round-trip, not to be the check: the server refuses a bad address
  // whatever this file says.
  const trimmed = String(email ?? '').trim();
  if (trimmed && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return 'That email address does not look right. Check it, or leave it blank.';
  }

  // [1.174.0] Optional; when given, a Philippine mobile number. Mirrors patientFields.js.
  const emergency = String(emergencyContactNumber ?? '').trim();
  if (emergency && !isPhMobile(emergency)) return `Emergency contact number ${MOBILE_FORMAT_MESSAGE}`;

  return null;
}

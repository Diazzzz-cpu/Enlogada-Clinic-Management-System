/**
 * Which paper proves who a profile is. [1.208.0] Mirrors backend/src/utils/profileDocument.js, held to it by
 * tests/unit/profileDocument.test.js: a valid ID from the 18th birthday on, a parent or guardian's signed
 * consent form before it.
 */

const ADULT_AGE = 18;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function ageOn(birthdate, today) {
  if (!DATE_ONLY.test(String(birthdate)) || !DATE_ONLY.test(String(today))) return null;
  const [by, bm, bd] = birthdate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  return age;
}

/** 'valid_id', 'guardian_consent', or null while the birthdate is not filled in. */
export function documentKindFor(birthdate, today) {
  const age = ageOn(birthdate, today);
  if (age === null || age < 0) return null;
  return age >= ADULT_AGE ? 'valid_id' : 'guardian_consent';
}

export const DOCUMENT_LABEL = {
  valid_id: 'Valid ID',
  guardian_consent: 'Parent or guardian consent form',
};

export const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf';

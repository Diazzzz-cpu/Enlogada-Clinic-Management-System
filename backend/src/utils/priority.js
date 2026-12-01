/**
 * Whether a visit is a priority, and why. [1.194.0] Pure and unit-tested.
 *
 * Senior citizen: 60 or over on the day the visit joins the queue (RA 9994). PWD: a PWD ID on the
 * patient's record, set at the desk with its number (RA 10754). Pregnant: recorded by the desk on the
 * visit, for a female patient only, with no document. One reason is stamped, in that order, when the
 * visit joins the queue (registration for a walk-in, check-in for a booking).
 */

const { PRIORITY_REASONS } = require('../constants/queueOrder');

const SENIOR_AGE = 60;

/** Whole years from a YYYY-MM-DD birthdate to a YYYY-MM-DD day; null when either is missing. */
function ageOn(birthdate, day) {
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(birthdate || ''));
  const d = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  if (!b || !d) return null;
  let age = Number(d[1]) - Number(b[1]);
  if (Number(d[2]) < Number(b[2]) || (Number(d[2]) === Number(b[2]) && Number(d[3]) < Number(b[3]))) age -= 1;
  return age;
}

/**
 * [1.202.0] ASAP is the fourth reason ("we prioritize patients with asap request"): set by the desk on the
 * visit with a typed reason, after the three the record or the visit already says.
 *
 * @param {{ birthdate: string, day: string, pwdIdNumber?: string|null, pregnant?: boolean, sex?: string, asap?: boolean }} who
 * @returns {'senior'|'pwd'|'pregnant'|'asap'|null}
 */
function priorityReason({ birthdate, day, pwdIdNumber = null, pregnant = false, sex = null, asap = false }) {
  const age = ageOn(birthdate, day);
  if (age !== null && age >= SENIOR_AGE) return 'senior';
  if (pwdIdNumber && String(pwdIdNumber).trim()) return 'pwd';
  if (pregnant && sex === 'Female') return 'pregnant';
  if (asap) return 'asap';
  return null;
}

const WORDS = { senior: 'Senior citizen', pwd: 'PWD', pregnant: 'Pregnant', asap: 'ASAP' };
/** [1.204.0] Keyed from PRIORITY_REASONS, so a reason without words is a missing label, not a silent one. */
const REASON_LABEL = Object.fromEntries(PRIORITY_REASONS.map((r) => [r, WORDS[r]]));

/** [1.202.0] An ASAP request needs a typed reason of at least this many characters. */
const ASAP_REASON_MIN = 10;
const ASAP_REASON_MAX = 300;

module.exports = { SENIOR_AGE, ageOn, priorityReason, REASON_LABEL, ASAP_REASON_MIN, ASAP_REASON_MAX };

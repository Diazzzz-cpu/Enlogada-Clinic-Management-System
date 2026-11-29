/**
 * Tests for one sex only. [1.183.0] Pure: no database, no clock. Mirrored for the screens in
 * frontend/src/lib/sexLimit.js; tests/unit/sexLimit.test.js holds both to the same answers.
 *
 * `tests.sex_limit` is NULL (anyone), 'Female' or 'Male', and `patients.sex` is 'Male' or 'Female'
 * (chk_patients_sex). A package takes the limit of any test in it, and one holding a Female-only
 * AND a Male-only test could be booked by nobody, so it is refused when saved.
 *
 * At the desk a single test may still go ahead with a typed reason (a doctor's request, a record
 * whose sex is being corrected). A package never: it is taken whole or not at all, and the patient
 * orders its other tests one at a time.
 */

const SEX_LIMITS = ['Female', 'Male'];
const MIN_REASON_LENGTH = 10;
const MAX_REASON_LENGTH = 300;

/** NULL, 'Female' or 'Male' from whatever a request sent; `undefined` when it sent nothing. */
function parseSexLimit(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '' || value === 'Any') return null;
  const v = String(value).trim().toLowerCase();
  const found = SEX_LIMITS.find((s) => s.toLowerCase() === v);
  if (!found) {
    const error = new Error('A service is for female patients, male patients, or anyone.');
    error.statusCode = 400;
    throw error;
  }
  return found;
}

/** True when a test limited to `limit` may not be done for a patient recorded as `sex`. */
const blocks = (limit, sex) => Boolean(limit) && limit !== sex;

/**
 * The limit a package takes from its tests, and from its own `test_packages.sex_limit` when set
 * [1.185.0]. Mixed when the two (or two tests) disagree: nobody could book it.
 * @param {Array<{ sexLimit?: string|null, sex_limit?: string|null }>} tests
 * @param {'Female'|'Male'|null} [own]  the package's own limit
 * @returns {{ limit: 'Female'|'Male'|null, mixed: boolean }}
 */
function packageSexLimit(tests = [], own = null) {
  const limits = new Set([...tests.map((t) => t.sexLimit ?? t.sex_limit), own].filter(Boolean));
  if (limits.size > 1) return { limit: null, mixed: true };
  return { limit: limits.size ? [...limits][0] : null, mixed: false };
}

/** "female patients" / "male patients". */
const forWhom = (limit) => `${String(limit).toLowerCase()} patients`;

/** "A, B and C". */
function listNames(names) {
  const list = [...new Set(names)];
  if (list.length <= 1) return list.join('');
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** What is wrong with a reason the desk typed, or null. */
function reasonProblem(reason) {
  const text = String(reason ?? '').trim();
  if (text.length < MIN_REASON_LENGTH) return `Say why, in at least ${MIN_REASON_LENGTH} characters.`;
  if (text.length > MAX_REASON_LENGTH) return `Keep the reason under ${MAX_REASON_LENGTH} characters.`;
  return null;
}

/** A refusal for single tests. `staff` decides whether a reason is asked for. */
function testsMessage({ tests, patientName, sex, staff }) {
  const names = listNames(tests.map((t) => t.name));
  const limit = tests[0].sexLimit ?? tests[0].sex_limit;
  const verb = new Set(tests.map((t) => t.name)).size > 1 ? 'are' : 'is';
  const base = `${names} ${verb} for ${forWhom(limit)} only, and ${patientName}'s record says ${String(sex).toLowerCase()}.`;
  return staff
    ? `${base} If it should go ahead anyway, give the reason; it goes on the Activity Log under your name.`
    : `${base} If the record is wrong, the clinic's front desk can correct it.`;
}

/**
 * A refusal for a package. Never overridden. `tests` are the ones for the other sex; it is empty when
 * the limit is the package's own [1.185.0], and `limit` then says whose.
 */
function packageMessage({ pkg, tests, limit, patientName, sex }) {
  const whole = 'A package is taken whole or not at all: choose the tests you need one at a time instead.';
  const said = `${patientName}'s record says ${String(sex).toLowerCase()}`;
  if (!tests || tests.length === 0) return `${pkg.name} is for ${forWhom(limit)} only, and ${said}. ${whole}`;
  const names = listNames(tests.map((t) => t.name));
  const testLimit = tests[0].sexLimit ?? tests[0].sex_limit;
  return `${pkg.name} includes ${names}, which is for ${forWhom(testLimit)} only, and ${said}. ${whole}`;
}

/** A package that would hold a Female-only and a Male-only test. */
function mixedMessage({ female, male }) {
  return `A package cannot hold ${listNames(female)} (female patients only) together with ${listNames(male)} (male patients only): nobody could book it.`;
}

module.exports = {
  SEX_LIMITS,
  MIN_REASON_LENGTH,
  parseSexLimit,
  blocks,
  packageSexLimit,
  reasonProblem,
  testsMessage,
  packageMessage,
  mixedMessage,
  listNames,
};

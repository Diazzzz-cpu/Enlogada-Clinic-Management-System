/**
 * How long a visit's tests take, per department. [1.192.0]
 *
 * For booking capacity and for telling a patient how long their tests take; never for the queue's
 * wait, which keeps its measured rate (queueEstimateService, answer 10). Ultrasound and X-ray are the
 * sum of their tests. Laboratory is its largest test plus 2 minutes for each further lab test,
 * because blood tests share one draw.
 *
 * A test with no estimate on file counts the department's default, so a new test never books as
 * taking no time at all.
 */

const LAB_EXTRA_PER_TEST = 2;

/** Used for a test with no `estimated_minutes`; also docs/ASSUMED_CLINIC_ANSWERS.md. */
const DEFAULT_MINUTES = { Laboratory: 5, Xray: 8, Ultrasound: 15 };
const FALLBACK_MINUTES = 5;

const minutesOf = (test) => {
  const n = Number(test.minutes ?? test.estimated_minutes);
  if (Number.isFinite(n) && n > 0) return n;
  return DEFAULT_MINUTES[test.category] ?? FALLBACK_MINUTES;
};

/**
 * @param {{ category: string, minutes?: number, estimated_minutes?: number }[]} tests  one entry per
 *   test on the visit (a package's tests each count, as each reaches its own department)
 * @returns {Record<string, number>} minutes by department name, only departments the visit needs
 */
function departmentMinutes(tests = []) {
  const byDepartment = {};
  for (const test of tests) {
    if (!test || !test.category) continue;
    (byDepartment[test.category] ||= []).push(minutesOf(test));
  }
  const out = {};
  for (const [department, list] of Object.entries(byDepartment)) {
    out[department] = department === 'Laboratory'
      ? Math.max(...list) + LAB_EXTRA_PER_TEST * (list.length - 1)
      : list.reduce((a, b) => a + b, 0);
  }
  return out;
}

/** The whole visit, for the patient: the departments one after the other. */
const totalMinutes = (byDepartment) => Object.values(byDepartment).reduce((a, b) => a + b, 0);

/** "About 35 minutes", or "About 1 hour 10 minutes". */
function durationLabel(minutes) {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `About ${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `About ${h} hour${h === 1 ? '' : 's'}${rest ? ` ${rest} minute${rest === 1 ? '' : 's'}` : ''}`;
}

module.exports = { departmentMinutes, totalMinutes, durationLabel, DEFAULT_MINUTES, LAB_EXTRA_PER_TEST };

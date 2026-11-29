/**
 * The queue's order, written once. [1.194.0]
 *
 * RA 9994 and RA 10754 give senior citizens and PWDs priority, and the clinic adds pregnant patients
 * (CHANGE 3). The rule: a priority patient is next as soon as the department is free, ahead of every
 * regular patient waiting; among priority patients, arrival order; a test already under way is never
 * interrupted. Arrival (patient_visits.created_at) stays server-set, and nobody can set a position.
 *
 * Every reader of a queue's order uses QUEUE_ORDER: the Desk's queue and its positions, the till, the
 * department worklists and the patient's own "people ahead". Before this the order was written
 * separately in visitRepository (twice), appointmentRepository and resultRepository, and re-sorted in
 * the browser. To change the rule later, change it here (and `compareQueue` with it, which the unit
 * tests hold to the same order).
 */

const PRIORITY_REASONS = ['senior', 'pwd', 'pregnant'];

/** The ORDER BY terms, for a visit aliased `alias`: priority first, then arrival, then id. */
const QUEUE_ORDER = (alias = 'pv') => `(${alias}.priority_reason IS NULL), ${alias}.created_at, ${alias}.id`;

/** The same order as a row value, for "who is ahead of me": `${QUEUE_KEY('ahead')} < ${QUEUE_KEY('pv')}`. */
const QUEUE_KEY = (alias = 'pv') => `((${alias}.priority_reason IS NULL), ${alias}.created_at, ${alias}.id)`;

/** The same order in JavaScript, for anything that holds rows already read (and for the tests). */
function compareQueue(a, b) {
  const pa = a.priority_reason ? 0 : 1;
  const pb = b.priority_reason ? 0 : 1;
  if (pa !== pb) return pa - pb;
  const ta = new Date(a.created_at).getTime();
  const tb = new Date(b.created_at).getTime();
  if (ta !== tb) return ta - tb;
  return Number(a.id) - Number(b.id);
}

module.exports = { PRIORITY_REASONS, QUEUE_ORDER, QUEUE_KEY, compareQueue };

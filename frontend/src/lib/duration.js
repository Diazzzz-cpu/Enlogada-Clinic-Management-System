/**
 * Minutes into something a person can read at a glance.
 *
 * Lived in wait-badge.jsx, which was fine while a queue badge was the only thing that needed it.
 * The operations report needs the same formatting for turnaround and wait times, and a second
 * copy would eventually disagree with the first about where the hour boundary sits — so it moved
 * here rather than being duplicated. (It also silences the fast-refresh warning you get from
 * exporting a plain function next to components.)
 *
 * Past an hour it reads as hours and minutes, and past a day as days. The billing queue used to
 * render raw minutes, which is fine at "12m" and useless by "294m" — nobody converts that to just
 * under five hours while a patient is standing in front of them.
 */
export function formatDuration(totalMinutes) {
  const minutes = Math.max(0, Math.floor(totalMinutes || 0));
  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (hours < 24) return remainder === 0 ? `${hours}h` : `${hours}h ${remainder}m`;

  const days = Math.floor(hours / 24);
  const leftoverHours = hours % 24;
  return leftoverHours === 0 ? `${days}d` : `${days}d ${leftoverHours}h`;
}

/**
 * [1.202.0] A test's time until its result, in words: "1 hour", "2 hours", "90 minutes". Whole hours read
 * as hours (the clinic gives 1 to 3 hours); anything else as minutes. Empty for nothing.
 */
export function resultTimeWords(minutes) {
  const m = Math.floor(Number(minutes));
  if (!Number.isFinite(m) || m <= 0) return '';
  if (m % 60 === 0) return `${m / 60} hour${m === 60 ? '' : 's'}`;
  return `${m} minutes`;
}

/** "Usually in about 2 hours", for one test; empty when it has no result time. Never a promise. */
export const resultReadyWords = (minutes) => (resultTimeWords(minutes) ? `Usually in about ${resultTimeWords(minutes)}` : '');

/**
 * [1.202.0] The one line a confirmation and a pass carry, from the visit's LONGEST result time:
 * "Results are usually ready about 3 hours after your tests." Empty when no test has one.
 */
export function resultsReadySentence(tests = []) {
  const longest = Math.max(0, ...tests.map((t) => Number(t?.result_minutes ?? t?.resultMinutes) || 0));
  return longest > 0 ? `Results are usually ready about ${resultTimeWords(longest)} after your tests.` : '';
}

export function minutesSince(timestamp) {
  const parsed = new Date(timestamp).getTime();
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, Math.floor((Date.now() - parsed) / 60000));
}

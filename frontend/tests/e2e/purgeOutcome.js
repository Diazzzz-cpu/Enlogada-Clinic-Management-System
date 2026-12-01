// Whether a run's purge finished, and which run windows are still owed one. [1.204.0] Pure, so the unit
// tier holds it (tests/unit/purgeOutcome.test.js); globalTeardown.js does the I/O.
//
// The teardown used to print the first "E2E purge" line it found and call that done. A purge that stopped
// after its first line (killed, crashed, or exited outside its own catch) therefore read as a success, and
// nothing ever came back for that run's window: the next run's window begins later. Everything another
// handle finds (the test email domain, the fixture number) was cleaned by the next run anyway; what only
// the window finds stayed for good. That is how three unpaid HMO-held bookings on the seeded patient, two
// walk-ins with no fixture number and a whole run's Activity Log outlived a batch of reruns.

/** Kept beside package.json, not in test-results/, which Playwright empties at the start of every run. */
export const PENDING_FILE_NAME = '.e2e-purge-pending.json';

/** The line the purge prints last, and only when every step ran (both of its endings print it). */
export const COMPLETE_MARK = 'E2E purge complete.';

const strip = (line) => String(line).replace(/\x1b\[[0-9;]*m/g, '').trim(); // eslint-disable-line no-control-regex

/**
 * @param {{ error?: Error|null, status?: number|null, signal?: string|null, output?: string }} result  spawnSync's, with stdout+stderr joined
 * @returns {{ finished: boolean, reason: string|null, summary: string|null }}
 */
export function purgeFinished({ error = null, status = null, signal = null, output = '' } = {}) {
  const lines = String(output).split('\n').map(strip).filter(Boolean);
  const failure = lines.find((l) => l.includes('purge failed'));
  const summary = failure || lines.find((l) => l.includes('E2E purge')) || null;
  let reason = null;
  if (error) reason = `could not run: ${error.code || error.message}`;
  else if (signal) reason = `was stopped (${signal})`;
  else if (status !== 0) reason = `exited with status ${status}`;
  else if (failure) reason = failure.replace(/^.*?E2E purge failed/, 'failed');
  else if (!lines.some((l) => l.includes(COMPLETE_MARK))) reason = `stopped before it finished (no "${COMPLETE_MARK}" line)`;
  return { finished: reason === null, reason, summary };
}

/** The windows still owed a purge, from the file's text. Anything unreadable is dropped, never guessed at. */
export function readPending(text) {
  let list;
  try { list = JSON.parse(text || '[]'); } catch { return []; }
  if (!Array.isArray(list)) return [];
  return list.filter((w) => w && typeof w.since === 'string' && typeof w.until === 'string'
    && !Number.isNaN(Date.parse(w.since)) && Date.parse(w.until) > Date.parse(w.since))
    .map((w) => ({ since: w.since, until: w.until }));
}

/**
 * What the file should hold after this teardown: the older windows whose retry did not finish, then this
 * run's window if its own purge did not finish. Its end is the moment the teardown began, so it covers
 * everything the run made and nothing made after it.
 *
 * @param {{ since: string, until: string, finished: boolean }[]} retried
 * @param {{ since: string, until: string, finished: boolean }} current
 */
export function stillPending(retried, current) {
  const left = retried.filter((w) => !w.finished).map(({ since, until }) => ({ since, until }));
  if (!current.finished) left.push({ since: current.since, until: current.until });
  return left;
}

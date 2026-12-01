// Deletes what the run created. See backend/src/scripts/purgeE2eData.js for how test data is
// recognised and why the run window matters.
//
// The purge runs in the backend process rather than here because the database credentials and the
// `pg` client live there; the frontend has neither, and giving it either — or exposing a
// delete-everything endpoint on the API for tests to call — would be a worse trade than shelling
// out once at the end of a run.
//
// Cleanup never fails the run. A suite that reports red because tidying up did not work sends
// people hunting for a bug in the feature they just wrote, so failures here are logged and
// swallowed. Set E2E_SKIP_PURGE=1 to keep the data for debugging a failure.
//
// [1.204.0] A purge counts as done only when it says so ("E2E purge complete.") and exits cleanly
// (purgeOutcome.js). One that did not is not forgotten: its window goes to .e2e-purge-pending.json,
// and the next teardown cleans that window first, bounded to it (--until), before its own.
// purge-window.spec.js drives retryPending/writePending the way this does.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { RUN_STAMP_FILE } from './globalSetup.js';
import { PENDING_FILE_NAME, purgeFinished, readPending, stillPending } from './purgeOutcome.js';

export const PENDING_FILE = path.join(process.cwd(), PENDING_FILE_NAME);

function runPurge(args) {
  const result = spawnSync(process.execPath, [path.join('src', 'scripts', 'purgeE2eData.js'), ...args], {
    cwd: path.resolve(process.cwd(), '..', 'backend'),
    encoding: 'utf8',
  });
  return purgeFinished({ ...result, output: `${result.stdout || ''}${result.stderr || ''}` });
}

function report(outcome, label) {
  if (outcome.summary) console.log(`[e2e] ${outcome.summary}`);
  if (!outcome.finished) {
    console.warn(`[e2e] The purge${label} ${outcome.reason}. Its window is kept in ${PENDING_FILE_NAME} and cleaned by the next run's teardown.`);
  }
}

/** Cleans each window an earlier run still owes, bounded to it. Returns each with whether it finished. */
export function retryPending(pendingPath = PENDING_FILE) {
  let text = '';
  try { text = fs.readFileSync(pendingPath, 'utf8'); } catch { return []; }
  return readPending(text).map((w) => {
    const outcome = runPurge([`--since=${w.since}`, `--until=${w.until}`]);
    report(outcome, ` of an earlier run (${w.since} to ${w.until})`);
    return { ...w, finished: outcome.finished };
  });
}

/** Writes what is still owed, or removes the file when nothing is. */
export function writePending(left, pendingPath = PENDING_FILE) {
  try {
    if (left.length) fs.writeFileSync(pendingPath, `${JSON.stringify(left, null, 2)}\n`, 'utf8');
    else fs.rmSync(pendingPath, { force: true });
  } catch (err) {
    console.warn(`[e2e] Could not update ${PENDING_FILE_NAME}: ${err.message}`);
  }
}

export default function globalTeardown() {
  if (process.env.E2E_SKIP_PURGE === '1') {
    console.log('[e2e] E2E_SKIP_PURGE=1 — leaving test data in place.');
    return;
  }

  let since;
  try {
    since = fs.readFileSync(RUN_STAMP_FILE, 'utf8').trim();
  } catch {
    console.warn('[e2e] No run stamp found; skipping purge.');
    return;
  }
  // The end of this run's window: everything it made is older than its teardown.
  const until = new Date().toISOString();

  const retried = retryPending();
  const outcome = runPurge([`--since=${since}`]);
  report(outcome, '');
  writePending(stillPending(retried, { since, until, finished: outcome.finished }));
}

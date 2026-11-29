/**
 * Purges ONE fixture's released report, so a spec can see the purged state. [1.196.0]
 *
 * Retention is built switched off (no period is set), so a real purge never happens in the suite,
 * and `pruneResults.js --confirm` is never run by it. This applies the same per-version purge the
 * retention pass uses (resultRepository.purgeVersion: file and text cleared, the row and its
 * verification code kept, `purged_at` stamped), to one report a spec has just made.
 *
 * Guards, each about what it may touch:
 *   - NODE_ENV must not be 'production'
 *   - the patient is a fixture: the reserved contact number 09000000000, or a record on an
 *     @enlogada-e2e.test account
 *   - released versions only, as the retention pass
 *
 *   node src/scripts/e2ePurgeResult.js --visit-test-id=123
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const resultRepository = require('../repositories/resultRepository');
const { UPLOAD_ROOT } = require('../config/upload');

const FIXTURE_CONTACT = '09000000000';

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('purge refused: NODE_ENV=production');
    process.exit(1);
  }
  const visitTestId = Number(arg('visit-test-id'));
  if (!Number.isInteger(visitTestId) || visitTestId < 1) {
    console.error('purge refused: --visit-test-id is required');
    process.exit(1);
  }
  const { rows: owner } = await db.query(
    `SELECT p.contact_number, u.email
       FROM visit_tests vt
       JOIN patient_visits pv ON pv.id = vt.patient_visit_id
       JOIN patients p ON p.id = pv.patient_id
       LEFT JOIN users u ON u.id = p.user_id
      WHERE vt.id = $1`,
    [visitTestId]
  );
  const o = owner[0];
  const fixture = o && (o.contact_number === FIXTURE_CONTACT || String(o.email || '').toLowerCase().endsWith('@enlogada-e2e.test'));
  if (!fixture) {
    console.error(`purge refused: visit test ${visitTestId} is not a fixture patient's`);
    process.exit(1);
  }
  const { rows } = await db.query(
    'SELECT id, file_path FROM test_results WHERE visit_test_id = $1 AND authorised_at IS NOT NULL AND purged_at IS NULL',
    [visitTestId]
  );
  let purged = 0;
  for (const r of rows) {
    if (!(await resultRepository.purgeVersion(r.id))) continue;
    purged += 1;
    if (r.file_path && !(await resultRepository.isFileStillReferenced(r.file_path, r.id))) {
      await fs.promises.unlink(path.resolve(UPLOAD_ROOT, path.basename(r.file_path))).catch(() => {});
    }
  }
  process.stdout.write(`${JSON.stringify({ purged })}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`purge failed: ${err.message}`);
    process.exit(1);
  });

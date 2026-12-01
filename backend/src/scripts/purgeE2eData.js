/**
 * Removes the data an E2E run created, so the suite stops silting up the database.
 *
 * The suite builds a throwaway client, patient, visit and payment on nearly every spec and never
 * cleaned up after itself. Left running for a few days that reached thousands of visits, and —
 * because notification_reads fans out one row per recipient per event — a quarter of a million
 * notification rows. Slow tests and unusable demos were the visible symptoms; the real problem is
 * that nobody notices until the numbers are absurd.
 *
 * Two ways of recognising test data, because the suite creates two kinds:
 *
 *   1. Client accounts, which always use the @enlogada-e2e.test email domain. Everything hanging
 *      off those users goes with them.
 *   2. Walk-in patients, which reception creates with no user account at all and so carry no
 *      marker. These are matched by creation time instead — anything created since the run began.
 *      That window is why --since is required rather than defaulted: without it this would delete
 *      every walk-in in the database, including ones seeded for a demo.
 *
 * Invoked automatically by the Playwright global teardown. Also runnable by hand:
 *   node src/scripts/purgeE2eData.js --since=2026-08-14T09:00:00.000Z
 *   node src/scripts/purgeE2eData.js --since=... --dry-run
 *   node src/scripts/purgeE2eData.js --since=... --until=...     a PAST run's window, and nothing outside it
 *
 * [1.204.0] --until bounds every time test to [since, until). The teardown uses it for a run whose own
 * purge did not finish: that run's window is kept (frontend/.e2e-purge-pending.json) and cleaned by the
 * next teardown. Without it a run whose purge stopped part way left, for good, everything only the window
 * can find: bookings made for the SEEDED patient and walk-ins without the fixture number. Every other
 * handle (the test email domain, the fixture number, fixture names) is found again by the next run; the
 * window is not, because the next run's begins later. Found as three unpaid HMO-held bookings on the
 * seeded patient, two walk-ins and that run's whole Activity Log, all from one batch of reruns.
 * Bounded, the purge uses the window ALONE (no email, number or name handle), so it touches nothing
 * created outside it.
 */
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const logger = require('../config/logger');

// The reserved contact number every suite fixture carries (frontend tests/e2e/helpers/people.js); no real
// or demo patient has it. A constant, not input, so it is written into the SQL.
const FIXTURE_CONTACT = '09000000000';

const E2E_EMAIL_PATTERN = '%@enlogada-e2e.test';

function arg(name) {
  const raw = process.argv.find((a) => a.startsWith(`--${name}=`));
  return raw ? raw.split('=')[1] : null;
}

/**
 * [1.204.0] "Created in the run": `col` inside [since, until). `until` is 'infinity' unless the purge is
 * bounded, so an unbounded purge reads exactly as `col >= since` did. Placeholders, never values.
 */
const inRun = (col, since, until) => `(${col} >= ${since}::timestamptz AND ${col} < ${until}::timestamptz)`;

/**
 * Deletes upload files the run left behind, once their rows are gone.
 *
 * Every DELETE above removes rows that point at files on disk — `test_results.file_path`,
 * `hmo_requests.card_file_path`, and since [1.86.0] `payment_submissions.proof_file_path` and
 * `users.avatar_path` — and nothing was removing the files themselves. That went
 * unnoticed while the only spec touching uploads was asserting a *rejection*, and became a real
 * leak the moment a spec started attaching an HMO card on every run: the claim row is purged, the
 * image is not, and the directory grows by a few files per run forever. Same shape as the
 * notification fan-out, just quieter, because nothing ever lists this directory.
 *
 * Two conditions, both required. Nothing in the database references it — so a file belonging to a
 * surviving record is never touched — and it was written inside the run window, so a demo dataset
 * seeded beforehand is out of scope even if a row is later removed by hand.
 *
 * The mtime test is what lets this skip the 30-minute grace period that resetDemoData's equivalent
 * sweep needs. That one runs against a live system where a card can legitimately be on disk before
 * the transaction referencing it commits; this one runs after every test has finished, so an
 * unreferenced file from inside the window has nothing still coming for it.
 */
// Walk-in patients left parentless by the visit deletion, created in the run's window or carrying the
// fixture number. [1.173.0] A function, because the early return for "no visits, no accounts" skipped
// it, and an aged record (e2eAgeRecord) has neither.
const fixturePatientsSql = (bounded) => `
  FROM patients p
  WHERE p.user_id IS NULL
    -- Or carrying the fixture number, whatever date it claims: a spec ages a record ten years
    -- (e2eAgeRecord) to test the archive rule, which put it outside the window for good.
    -- [1.204.0] Not when bounded: a past window is cleaned by its window alone.
    AND (${inRun('p.created_at', '$1', '$2')}${bounded ? '' : ` OR p.contact_number = '${FIXTURE_CONTACT}'`})
    AND NOT EXISTS (SELECT 1 FROM patient_visits pv WHERE pv.patient_id = p.id)`;

async function purgeFixturePatients(run, dryRun = false) {
  const sql = fixturePatientsSql(run.bounded);
  if (dryRun) {
    const { rows } = await db.query(`SELECT COUNT(*)::int AS n ${sql}`, [run.since, run.until]);
    logger.info(`E2E purge: ${rows[0].n} parentless fixture patient(s) (DRY RUN)`);
    return;
  }
  await db.query(`DELETE ${sql}`, [run.since, run.until]);
}

async function purgeOrphanedUploads({ since, until }, dryRun) {
  const targets = [
    { dir: 'hmo-cards', sql: 'SELECT card_file_path AS p FROM hmo_requests WHERE card_file_path IS NOT NULL' },
    // [1.106.0] Every booking the suite makes as a patient now uploads one.
    {
      dir: 'doctor-requests',
      sql: 'SELECT doctor_request_file_path AS p FROM patient_visits WHERE doctor_request_file_path IS NOT NULL',
    },
    // [1.146.0] A Senior Citizen / PWD discount declared with a booking carries a photo of the ID.
    {
      dir: 'discount-ids',
      sql: 'SELECT discount_id_file_path AS p FROM patient_visits WHERE discount_id_file_path IS NOT NULL',
    },
    { dir: 'results', sql: 'SELECT file_path AS p FROM test_results WHERE file_path IS NOT NULL' },
    // Proofs of payment, which share their folder with the clinic's own QR images. [1.86.0] The
    // QRs have to be in the referenced set: one published during a run is still in use afterwards,
    // and leaving it out would delete a payment channel's picture. This folder was never swept,
    // and 406 proofs had built up in it, every one the suite's 70-byte test image.
    {
      dir: 'payments',
      sql: `SELECT proof_file_path AS p FROM payment_submissions WHERE proof_file_path IS NOT NULL
            UNION ALL
            SELECT qr_file_path FROM payment_methods WHERE qr_file_path IS NOT NULL`,
    },
    // The purge deletes the throwaway accounts, and with them any photo one uploaded. [1.86.0]
    { dir: 'avatars', sql: 'SELECT avatar_path AS p FROM users WHERE avatar_path IS NOT NULL' },
  ];
  const cutoff = Date.parse(since);
  const ceiling = until === 'infinity' ? Infinity : Date.parse(until);
  let removed = 0;

  for (const { dir, sql } of targets) {
    const root = path.resolve(__dirname, '..', '..', 'uploads', dir);
    if (!fs.existsSync(root)) continue;

    const referenced = new Set((await db.query(sql)).rows.map((r) => path.basename(r.p)));
    for (const name of fs.readdirSync(root)) {
      if (referenced.has(name)) continue;
      const full = path.join(root, name);
      try {
        const { mtimeMs } = fs.statSync(full);
        if (mtimeMs < cutoff || mtimeMs >= ceiling) continue; // outside the run; not ours to delete
        if (!dryRun) fs.unlinkSync(full);
        removed += 1;
      } catch (err) {
        logger.warn(`  could not remove orphaned upload ${dir}/${name}: ${err.message}`);
      }
    }
  }

  if (removed) logger.info(`E2E purge: ${removed} orphaned upload file(s)${dryRun ? ' (DRY RUN)' : ''}`);
}

/**
 * Fixtures recognised by NAME rather than by the run window. [1.93.0]
 *
 * Pulled out of main() because the early return above skipped every one of them. A run that
 * created no visits and no throwaway accounts — a catalogue-only spec, or a suite stopped part
 * way — logged "Nothing to purge" and left its catalogue tests, packages, payment channels and
 * result formats behind permanently. That is the same accumulation the comments below already
 * describe three separate times (21 catalogue rows, 64 payment channels); the sweep was written
 * but could not always reach.
 *
 * Everything here is scoped by an `E2E %` / `e2e_%` name and guarded on nothing referencing it,
 * so it is safe to run unconditionally and never depends on `since`.
 */
async function purgeNameScopedFixtures() {
    // Catalogue fixtures the run created. `catalogue-partial-update.spec.js` mints a throwaway test
    // to prove a status toggle does not wipe its preparation text, and DEACTIVATES it rather than
    // deleting — so one row was left behind on every single run, forever.
    //
    // They are not invisible either: they sit in the admin Services Catalogue as
    // "E2E Preparation Guard 1787594770405", which is what somebody sees when they open the screen
    // to change a price. Twenty-one had accumulated before this was noticed.
    //
    // Only ever removes rows nothing references — a fixture that a surviving visit still points at
    // stays, because deleting it would orphan that visit's line and change what a past bill says
    // it was for.
    // Removed further down, once the fixture packages holding them are gone. [1.158.0]

    // Feedback questions a spec added. [1.112.0] Answered ones went with their visits above (the
    // answers cascade), so only a question nothing answers is removed — the same rule as the
    // catalogue, and the reason it runs after the visits.
    await db.query(
      `DELETE FROM feedback_questions q
        WHERE q.prompt_en LIKE 'E2E %'
          AND NOT EXISTS (SELECT 1 FROM visit_feedback_answers a WHERE a.question_id = q.id)`
    );

    // Package fixtures, for the same reason and with the same rule: only ones nothing references.
    // packages.spec.js creates a bundle to prove who may price one, and a package left behind is a
    // fake deal sitting in the admin catalogue and, if it were still active, on the public price
    // list. Items go first — they are the child rows.
    await db.query(
      `DELETE FROM test_package_items
        WHERE package_id IN (
          SELECT p.id FROM test_packages p
           WHERE p.name LIKE 'E2E %'
             AND NOT EXISTS (SELECT 1 FROM visit_tests vt WHERE vt.package_id = p.id))`
    );
    await db.query(
      `DELETE FROM test_packages p
        WHERE p.name LIKE 'E2E %'
          AND NOT EXISTS (SELECT 1 FROM visit_tests vt WHERE vt.package_id = p.id)`
    );

    // After the packages: a fixture test still in a fixture package was skipped, and stayed in the
    // Services Catalog. [1.158.0]
    await db.query(
      `DELETE FROM tests t
        WHERE t.name LIKE 'E2E %'
          AND NOT EXISTS (SELECT 1 FROM visit_tests vt WHERE vt.test_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM test_package_items pi WHERE pi.test_id = t.id)`
    );

    // Payment channel fixtures, by the same rule. [1.89.0] manual-payment and proof-review publish an
    // "E2E GCash channel" and an "E2E Bank channel" on every run, then hide them, because a channel
    // is retired rather than deleted. 64 had built up on SuperAdmin's Payment Methods, the screen
    // where the clinic's real account number is typed. A channel any surviving proof names stays.
    await db.query(
      `DELETE FROM payment_methods pm
        WHERE pm.label LIKE 'E2E %'
          AND NOT EXISTS (SELECT 1 FROM payment_submissions ps WHERE ps.payment_method_id = pm.id)`
    );

    // [1.176.0] Announcements a spec posted, by the reference every one carries. The spec ends its
    // own as it finishes, so none stays on the public home page; this keeps them off Ended too.
    await db.query(`DELETE FROM announcements WHERE message LIKE '%E2E-ANN-%'`);

    // [1.184.0] PRC licences a spec recorded, by the reserved number prefix every one carries. A
    // fixture licence left behind would warn every department about a signatory who does not exist.
    await db.query(`DELETE FROM staff_licenses WHERE license_number LIKE 'E2E-%'`);
}

async function main() {
  const since = arg('since');
  const untilArg = arg('until');
  const dryRun = process.argv.includes('--dry-run');

  if (process.env.NODE_ENV === 'production') {
    logger.error('Refusing to run against NODE_ENV=production.');
    process.exit(1);
  }
  if (!since || Number.isNaN(Date.parse(since))) {
    logger.error('--since=<ISO timestamp> is required (the moment the test run started).');
    process.exit(1);
  }
  if (untilArg !== null && (Number.isNaN(Date.parse(untilArg)) || Date.parse(untilArg) <= Date.parse(since))) {
    logger.error('--until=<ISO timestamp> must be a moment after --since (the end of the run being cleaned).');
    process.exit(1);
  }
  // [1.204.0] One window for every time test below; unbounded unless --until was given.
  const run = { since, until: untilArg || 'infinity', bounded: untilArg !== null };
  const span = run.bounded ? ` from ${since} to ${untilArg}` : '';

  // Visits in scope: anything owned by a throwaway account, plus anything at all created since
  // the run began.
  //
  // The run window has to cover more than walk-ins. Several specs book against the *seeded*
  // client account (client@enlogada.com) rather than registering their own, so scoping by owner
  // alone left their visits and appointments behind — the count crept up by three per run, which
  // is exactly the kind of slow leak that produced the original mess. Anything created after the
  // run started is the run's doing; a demo dataset seeded beforehand falls outside the window and
  // survives untouched.
  //
  // The trade-off: using the app by hand while the suite runs will lose that work. Acceptable on
  // a development database, and E2E_SKIP_PURGE=1 opts out.
  const visitScope = `
    SELECT pv.id FROM patient_visits pv
    JOIN patients p ON p.id = pv.patient_id
    LEFT JOIN users u ON u.id = p.user_id
    WHERE ${inRun('pv.created_at', '$1', '$2')}
       -- [1.173.0] A visit a spec moved to an earlier day (e2eBackdateVisit) falls outside the
       -- window, and kept its patient with it: a fixture left over from an earlier run then shared
       -- a name with the next run's, and visit-needs-tests found two. A patient the run created is
       -- the run's, whatever day its visit now claims.
       OR ${inRun('p.created_at', '$1', '$2')}
       ${run.bounded ? '' : `OR u.email LIKE $3 OR p.contact_number = '${FIXTURE_CONTACT}'`}
  `;
  // Each query takes only the parameters it uses: Postgres cannot type one it never sees.
  const byWindow = [run.since, run.until];
  const byWindowOrAddress = run.bounded ? byWindow : [...byWindow, E2E_EMAIL_PATTERN];
  const visitIds = (await db.query(visitScope, byWindowOrAddress)).rows.map((r) => r.id);
  // [1.204.0] Bounded, only the accounts made inside the window: a past run's, never the current run's.
  const userIds = (await db.query(
    `SELECT id FROM users WHERE email LIKE $1${run.bounded ? ` AND ${inRun('created_at', '$2', '$3')}` : ''}`,
    run.bounded ? [E2E_EMAIL_PATTERN, run.since, run.until] : [E2E_EMAIL_PATTERN]
  )).rows.map((r) => r.id);

  logger.info(`E2E purge${span}: ${visitIds.length} visit(s), ${userIds.length} throwaway account(s)${dryRun ? ' (DRY RUN)' : ''}`);
  if (dryRun) {
    await purgeFixturePatients(run, true);
    await purgeOrphanedUploads(run, true);
    process.exit(0);
  }
  // Portal invitations the run sent [1.136.0], before anything they point at. By address and by
  // window, and ahead of the early return below: an invitation is often all a spec leaves.
  await db.query(
    `DELETE FROM patient_invitations WHERE ${inRun('created_at', '$1', '$2')}${run.bounded ? '' : ' OR email LIKE $3'}`,
    byWindowOrAddress
  );

  if (visitIds.length === 0 && userIds.length === 0) {
    // Still sweep the uploads. A file can be stranded with no row to match on: multer writes the
    // card before the booking transaction opens, so a booking the run deliberately made fail
    // leaves one behind with nothing in the database pointing at it.
    // The name-scoped fixtures still have to go. They are not tied to a visit or an account, so
    // "no visits" never meant "nothing was created" — it only meant nothing the window can see.
    await purgeFixturePatients(run);
    // [1.204.0] Name-scoped fixtures carry no date; a past window leaves them to the current run.
    if (!run.bounded) await purgeNameScopedFixtures();
    await purgeOrphanedUploads(run, false);
    // [1.204.0] The teardown reads this line as the purge having finished; nothing else counts.
    logger.info(`Nothing to purge beyond fixtures. E2E purge complete.${run.bounded ? ` (${span.trim()})` : ''}`);
    process.exit(0);
  }

  // Child-to-parent. Several foreign keys are not ON DELETE CASCADE, so order is load-bearing.
  //
  // hmo_requests does NOT carry a patient_visit_id — it reaches a visit only through
  // hmo_request_tests.visit_test_id. So the join rows go first, then any request left with no
  // tests attached to it.
  const v = [visitIds];
  await db.query(
    `DELETE FROM hmo_request_tests
     WHERE visit_test_id IN (SELECT id FROM visit_tests WHERE patient_visit_id = ANY($1))`, v
  );
  await db.query(
    `DELETE FROM hmo_requests hr
     WHERE NOT EXISTS (SELECT 1 FROM hmo_request_tests hrt WHERE hrt.hmo_request_id = hr.id)`
  );
  await db.query(`DELETE FROM test_results WHERE visit_test_id IN (SELECT id FROM visit_tests WHERE patient_visit_id = ANY($1))`, v);
  // Before payments: payment_submissions.payment_id references it, so deleting the payment first
  // fails the constraint and aborts the entire purge — which is how this was found, as a
  // "purge failed (non-fatal)" line after a green spec run. [1.48.0]
  await db.query('DELETE FROM payment_submissions WHERE patient_visit_id = ANY($1)', v);
  await db.query('DELETE FROM payments WHERE patient_visit_id = ANY($1)', v);
  await db.query('DELETE FROM visit_tests WHERE patient_visit_id = ANY($1)', v);
  await db.query('DELETE FROM appointments WHERE patient_visit_id = ANY($1)', v);
  await db.query('DELETE FROM patient_visits WHERE id = ANY($1)', v);

  // Emailed codes for test addresses. By ADDRESS rather than by account, because a pending sign-up
  // has no account yet — it is exactly the row the run made and never finished. [1.73.0]
  await db.query(
    `DELETE FROM auth_codes WHERE email LIKE $1${run.bounded ? ` AND ${inRun('created_at', '$2', '$3')}` : ''}`,
    run.bounded ? [E2E_EMAIL_PATTERN, run.since, run.until] : [E2E_EMAIL_PATTERN]
  );

  if (userIds.length) {
    const u = [userIds];
    // A record a throwaway account accepted by invitation [1.136.0] may hold visits from before
    // the run. It goes back to being a walk-in rather than taking those visits with it.
    await db.query(
      `UPDATE patients SET user_id = NULL, account_relationship = NULL
        WHERE user_id = ANY($1) AND EXISTS (SELECT 1 FROM patient_visits pv WHERE pv.patient_id = patients.id)`,
      u
    );
    await db.query('DELETE FROM patients WHERE user_id = ANY($1)', u);
    await db.query('DELETE FROM notification_reads WHERE user_id = ANY($1)', u);
    await db.query('DELETE FROM auth_codes WHERE user_id = ANY($1)', u);
    await db.query('DELETE FROM user_roles WHERE user_id = ANY($1)', u);
    await db.query('DELETE FROM users WHERE id = ANY($1)', u);
  }

  await purgeFixturePatients(run);

  if (!run.bounded) await purgeNameScopedFixtures();

  // Notifications the run itself generated. These are addressed to the seeded STAFF accounts —
  // a test payment notifies the real cashier and superadmin — so deleting the throwaway client
  // accounts above leaves them behind entirely. That was the last remaining leak: ~200 rows per
  // run, invisible because no test ever looks at them, and this is the fan-out table that reached
  // a quarter of a million rows in the first place. notification_reads cascades from the event.
  await db.query(`DELETE FROM notification_events WHERE ${inRun('created_at', '$1', '$2')}`, [run.since, run.until]);
  if (!run.bounded) {
    await db.query('DELETE FROM notification_events ne WHERE NOT EXISTS (SELECT 1 FROM notification_reads nr WHERE nr.event_id = ne.id)');
  }

  // Cash counts the run made. [1.150.0] A recount in the run superseded whatever was there, so what
  // it replaced becomes current again: the day reads as it did before the run.
  await db.query(`DELETE FROM cash_counts WHERE ${inRun('counted_at', '$1', '$2')}`, [run.since, run.until]);
  await db.query(
    `UPDATE cash_counts c SET is_current = TRUE
      WHERE NOT EXISTS (SELECT 1 FROM cash_counts x WHERE x.business_date = c.business_date AND x.is_current)
        AND c.id = (SELECT y.id FROM cash_counts y WHERE y.business_date = c.business_date
                     ORDER BY y.counted_at DESC, y.id DESC LIMIT 1)`
  );

  // Audit entries written by the run, for the same reason: the actor is a seeded staff account.
  await db.query(`DELETE FROM audit_log WHERE ${inRun('created_at', '$1', '$2')}`, [run.since, run.until]);

  // Last, so it sees the post-delete state: a file is orphaned only once its row is gone.
  await purgeOrphanedUploads(run, false);

  // [1.204.0] The teardown reads this line as the purge having finished; nothing else counts.
  // The mark first and whole, whatever follows it: purgeOutcome.js looks for it verbatim.
  logger.info(`E2E purge complete.${run.bounded ? ` (${span.trim()})` : ''}`);
  process.exit(0);
}

main().catch((err) => {
  // Never fail the test run over cleanup — report and move on.
  logger.error(`E2E purge failed (non-fatal): ${err.message}`);
  process.exit(0);
});

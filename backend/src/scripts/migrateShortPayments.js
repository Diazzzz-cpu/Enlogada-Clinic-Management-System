/**
 * [1.175.0] A payment proof can be Short: a real transfer that does not cover the bill.
 *
 * A patient who sent ₱1,350.00 of a ₱1,450.00 bill sends the missing ₱100.00 as a second transfer,
 * and the two are counted together; one who sent too much gets the difference back at the counter.
 * The only schema change is the status: `chk_paysub_status` admits 'Short'. Everything else is logic
 * over the columns that exist: `amount_claimed` becomes the amount the cashier CONFIRMED for that
 * transfer once the row is reviewed, and a visit with a confirmed Short row and no paid receipt is
 * payment-locked (never removed, its bill frozen). No new table, column or index.
 *
 *   node src/scripts/migrateShortPayments.js
 *   node src/scripts/migrateShortPayments.js --rollback   (REFUSES while any Short row exists)
 */

require('dotenv').config();
const db = require('../config/database');

const CHECK = (statuses) => `CHECK (status IN (${statuses.map((s) => `'${s}'`).join(', ')}))`;

async function setStatuses(statuses) {
  await db.withTransaction(async () => {
    await db.query('ALTER TABLE payment_submissions DROP CONSTRAINT IF EXISTS chk_paysub_status');
    await db.query(`ALTER TABLE payment_submissions ADD CONSTRAINT chk_paysub_status ${CHECK(statuses)}`);
  });
}

async function apply() {
  await setStatuses(['Pending', 'Verified', 'Rejected', 'Short']);
  console.log("\n  payment_submissions accepts 'Short'.\n");
}

async function rollback() {
  const { rows } = await db.query(
    `SELECT ps.id, ps.patient_visit_id, ps.reference_number, ps.amount_claimed, ps.reviewed_by IS NOT NULL AS confirmed
       FROM payment_submissions ps WHERE ps.status = 'Short' ORDER BY ps.id`
  );
  if (rows.length > 0) {
    console.error(`\n  Refused: ${rows.length} Short payment(s) exist. Each is real money on a visit that is not yet paid:`);
    for (const r of rows) {
      console.error(`    submission ${r.id}, visit ${r.patient_visit_id}, ref ${r.reference_number}, ₱${r.amount_claimed}${r.confirmed ? '' : ' (not yet confirmed)'}`);
    }
    console.error('  Settle them (verify the top-up, or Undo short on Online Payments) first.\n');
    process.exitCode = 1;
    return;
  }
  await setStatuses(['Pending', 'Verified', 'Rejected']);
  console.log("\n  Rolled back: payment_submissions no longer accepts 'Short'.\n");
}

(async () => {
  try {
    if (process.argv.includes('--rollback')) await rollback();
    else await apply();
  } catch (err) {
    console.error('\n  Failed:', err.message, '\n');
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
})();

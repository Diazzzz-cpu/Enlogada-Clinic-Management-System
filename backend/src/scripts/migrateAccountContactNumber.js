/**
 * [1.174.0] A contact number can belong to only one account.
 *
 * `users.contact_number` had no uniqueness and no normalisation, so "0917 123 4567" and
 * "+63 917 123 4567" were two numbers and two accounts. Sign-up, My Account and Staff Accounts now
 * refuse a number another account holds (409), compared and stored normalised
 * (validations/phone.js `normaliseAccountContact`), and a blank one is NULL, never ''.
 *
 * Only the ACCOUNT's number. `patients.contact_number` (a parent's dependents share the parent's
 * number) and `patients.emergency_contact_number` stay free to repeat.
 *
 * In order:
 *   1. Every existing number is normalised ('' becomes NULL), each change printed.
 *   2. Duplicates are looked for AMONG THE NORMALISED NUMBERS. If any, they are listed, those rows
 *      are left exactly as they are, the index is NOT created, and the script exits 1: two accounts
 *      claiming one number is for a person to settle (which one is the patient's?), not a script.
 *   3. Otherwise the partial unique index uq_users_contact_number (WHERE contact_number IS NOT NULL).
 *
 *   node src/scripts/migrateAccountContactNumber.js
 *   node src/scripts/migrateAccountContactNumber.js --rollback   (drops the index; the normalised
 *                                                                 numbers stay normalised)
 */

require('dotenv').config();
const db = require('../config/database');
const { normalisePhoneNumber } = require('../validations/phone');

const INDEX = 'uq_users_contact_number';

async function apply() {
  const { rows } = await db.query('SELECT id, email, contact_number FROM users WHERE contact_number IS NOT NULL ORDER BY id');

  const normalised = rows.map((r) => ({ ...r, to: normalisePhoneNumber(r.contact_number) || null }));
  const byNumber = new Map();
  for (const r of normalised) {
    if (!r.to) continue;
    byNumber.set(r.to, [...(byNumber.get(r.to) || []), r]);
  }
  const duplicates = [...byNumber.entries()].filter(([, list]) => list.length > 1);
  const clashing = new Set(duplicates.flatMap(([, list]) => list.map((r) => r.id)));

  let changed = 0;
  await db.withTransaction(async () => {
    for (const r of normalised) {
      if (clashing.has(r.id) || r.to === r.contact_number) continue;
      await db.query('UPDATE users SET contact_number = $2 WHERE id = $1', [r.id, r.to]);
      console.log(`  user ${r.id} (${r.email}): ${JSON.stringify(r.contact_number)} → ${JSON.stringify(r.to)}`);
      changed += 1;
    }
  });
  console.log(`\n  Normalised ${changed} contact number(s).`);

  if (duplicates.length > 0) {
    console.error(`\n  STOPPED: ${duplicates.length} contact number(s) belong to more than one account.`);
    for (const [number, list] of duplicates) {
      console.error(`    ${number}: ${list.map((r) => `user ${r.id} ${r.email} (${JSON.stringify(r.contact_number)})`).join(', ')}`);
    }
    console.error(`  Those rows were not changed and ${INDEX} was NOT created. Give each account its own number`);
    console.error('  (or clear one), then run this again.\n');
    process.exitCode = 1;
    return;
  }

  await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${INDEX} ON users (contact_number) WHERE contact_number IS NOT NULL`);
  console.log(`  ${INDEX} is in place: one account per contact number.\n`);
}

async function rollback() {
  await db.query(`DROP INDEX IF EXISTS ${INDEX}`);
  console.log(`\n  Rolled back: ${INDEX} dropped. The numbers stay normalised.\n`);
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

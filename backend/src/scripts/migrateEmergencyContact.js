/**
 * [1.174.0] The emergency contact becomes two fields: a name and a mobile number.
 *
 * `patients.emergency_contact` was one free-text box whose placeholder said "Name and contact
 * number", so it held "Maria Santos 0917 123 4567", a bare number, a bare name, or anything else. The
 * number is now its own column, held to the Philippine mobile format (09XXXXXXXXX) by
 * `validations/patientFields.js`.
 *
 * Backfill, losing nothing: where the old text contains a recognisable mobile number (0917…, +63 917…,
 * 63917…, with or without spaces and dashes), the number moves to `emergency_contact_number` and the
 * rest of the text to `emergency_contact_name`; otherwise the whole text goes to the name. Then the
 * old column goes. Every row is printed as it is split, so the result can be checked by eye.
 *
 *   node src/scripts/migrateEmergencyContact.js
 *   node src/scripts/migrateEmergencyContact.js --rollback   (recombines "name number" into the old
 *                                                             column; refuses if any would exceed its 100 characters)
 */

require('dotenv').config();
const db = require('../config/database');
const { splitEmergencyContact } = require('../validations/phone');

async function columns() {
  const { rows } = await db.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_name = 'patients'
        AND column_name IN ('emergency_contact', 'emergency_contact_name', 'emergency_contact_number')`
  );
  return new Set(rows.map((r) => r.column_name));
}

async function apply() {
  const have = await columns();
  if (!have.has('emergency_contact') && have.has('emergency_contact_name') && have.has('emergency_contact_number')) {
    console.log('\n  Already applied: patients has emergency_contact_name and emergency_contact_number.\n');
    return;
  }

  await db.withTransaction(async () => {
    await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_name VARCHAR(100)');
    await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_number VARCHAR(11)');

    if (have.has('emergency_contact')) {
      const { rows } = await db.query(
        `SELECT id, emergency_contact FROM patients
          WHERE emergency_contact IS NOT NULL AND TRIM(emergency_contact) <> ''
            AND emergency_contact_name IS NULL AND emergency_contact_number IS NULL
          ORDER BY id`
      );
      let numbers = 0;
      for (const row of rows) {
        const { name, number } = splitEmergencyContact(row.emergency_contact);
        if (number) numbers += 1;
        await db.query(
          'UPDATE patients SET emergency_contact_name = $2, emergency_contact_number = $3 WHERE id = $1',
          [row.id, name, number]
        );
        console.log(`  PT-${row.id}: ${JSON.stringify(row.emergency_contact)} → name ${JSON.stringify(name)}, number ${JSON.stringify(number)}`);
      }
      console.log(`\n  Split ${rows.length} emergency contact(s); ${numbers} had a mobile number.`);
      await db.query('ALTER TABLE patients DROP COLUMN emergency_contact');
    }
  });
  console.log('  patients.emergency_contact is now emergency_contact_name + emergency_contact_number.\n');
}

async function rollback() {
  const have = await columns();
  if (have.has('emergency_contact') && !have.has('emergency_contact_name')) {
    console.log('\n  Nothing to roll back: patients still has emergency_contact.\n');
    return;
  }
  const { rows: tooLong } = await db.query(
    `SELECT id, LENGTH(CONCAT_WS(' ', emergency_contact_name, emergency_contact_number)) AS length
       FROM patients
      WHERE LENGTH(CONCAT_WS(' ', emergency_contact_name, emergency_contact_number)) > 100
      ORDER BY id`
  );
  if (tooLong.length > 0) {
    console.error('\n  Refused: these records would not fit the old 100-character column, and would lose text:');
    for (const r of tooLong) console.error(`    PT-${r.id}: ${r.length} characters`);
    console.error('  Shorten their emergency contact name first.\n');
    process.exitCode = 1;
    return;
  }
  await db.withTransaction(async () => {
    await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact VARCHAR(100)');
    await db.query(
      `UPDATE patients
          SET emergency_contact = NULLIF(TRIM(CONCAT_WS(' ', emergency_contact_name, emergency_contact_number)), '')
        WHERE emergency_contact_name IS NOT NULL OR emergency_contact_number IS NOT NULL`
    );
    await db.query('ALTER TABLE patients DROP COLUMN IF EXISTS emergency_contact_name');
    await db.query('ALTER TABLE patients DROP COLUMN IF EXISTS emergency_contact_number');
  });
  console.log('\n  Rolled back: name and number are one emergency_contact again.\n');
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

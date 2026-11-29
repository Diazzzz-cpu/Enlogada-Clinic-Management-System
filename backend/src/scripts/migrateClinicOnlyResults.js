/**
 * [1.188.0] tests.release_in_person_only: a result given at the clinic only, never in the portal and
 * never by email. Seeded TRUE for HIV Screening (RA 11166), matched by exact name in Laboratory; a name
 * it cannot find is reported, not guessed. For a patient under 18 such a test is booked at the desk only.
 *
 *   node src/scripts/migrateClinicOnlyResults.js
 *   node src/scripts/migrateClinicOnlyResults.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

const SEED = [['Laboratory', 'HIV Screening']];

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.query('ALTER TABLE tests DROP COLUMN IF EXISTS release_in_person_only');
      console.log('\n  Rolled back: tests.release_in_person_only is gone.\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query('ALTER TABLE tests ADD COLUMN IF NOT EXISTS release_in_person_only BOOLEAN NOT NULL DEFAULT FALSE');
      for (const [category, name] of SEED) {
        const { rowCount } = await db.query(
          `UPDATE tests t SET release_in_person_only = TRUE FROM test_categories tc
            WHERE tc.id = t.category_id AND tc.name = $1 AND t.name = $2`,
          [category, name]
        );
        console.log(rowCount ? `\n  ${name}: given at the clinic only.` : `\n  NOT FOUND, left as it is: ${category} · ${name}`);
      }
    });
    console.log('');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

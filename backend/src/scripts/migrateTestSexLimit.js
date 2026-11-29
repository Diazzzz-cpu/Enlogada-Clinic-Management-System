/**
 * [1.183.0] tests.sex_limit: a service for female patients only, male patients only, or anyone (NULL).
 * Enforced in services/sexLimitGuard.js, the one check both ways onto a visit call (testService.
 * attachTests and packageService.attachPackages). A package takes the limit of any test in it.
 *
 * Seeds the clinic's four, matched by exact name in Ultrasound. A name it cannot find is reported and
 * left alone; nothing is guessed. Everything else stays NULL. Safe to re-run.
 *
 *   node src/scripts/migrateTestSexLimit.js
 *   node src/scripts/migrateTestSexLimit.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

const SEED = [
  ['Ultrasound', 'Trans-vaginal (TVS)', 'Female'],
  ['Ultrasound', 'BPS', 'Female'],
  ['Ultrasound', 'BPS w/ NST', 'Female'],
  ['Ultrasound', 'Scrotum', 'Male'],
];

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_sex_limit');
      await db.query('ALTER TABLE tests DROP COLUMN IF EXISTS sex_limit');
      console.log('\n  Rolled back: tests.sex_limit is gone.\n');
      process.exit(0);
    }

    await db.withTransaction(async () => {
      await db.query('ALTER TABLE tests ADD COLUMN IF NOT EXISTS sex_limit VARCHAR(6)');
      await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_sex_limit');
      await db.query("ALTER TABLE tests ADD CONSTRAINT chk_tests_sex_limit CHECK (sex_limit IN ('Female', 'Male'))");

      const missing = [];
      for (const [category, name, limit] of SEED) {
        const { rowCount } = await db.query(
          `UPDATE tests t SET sex_limit = $3
             FROM test_categories tc
            WHERE tc.id = t.category_id AND tc.name = $1 AND t.name = $2`,
          [category, name, limit]
        );
        if (rowCount === 0) missing.push(`${category} · ${name}`);
      }

      const { rows } = await db.query(
        `SELECT t.name, t.sex_limit FROM tests t WHERE t.sex_limit IS NOT NULL ORDER BY t.sex_limit, t.name`
      );
      console.log('\n  Services for one sex only:');
      rows.forEach((r) => console.log(`    ${r.sex_limit.padEnd(7)} ${r.name}`));

      const { rows: limited } = await db.query(
        `SELECT p.code, p.name, array_agg(DISTINCT t.sex_limit) AS limits
           FROM test_packages p
           JOIN test_package_items i ON i.package_id = p.id
           JOIN tests t ON t.id = i.test_id AND t.sex_limit IS NOT NULL
          GROUP BY p.id ORDER BY p.code`
      );
      console.log('\n  Packages that now take a limit from their tests:');
      if (limited.length === 0) console.log('    none');
      limited.forEach((p) => console.log(`    ${p.name.padEnd(12)} ${p.limits.join(' + ')}${p.limits.length > 1 ? '   !! MIXED: nobody could book it' : ''}`));

      if (missing.length) {
        console.log('\n  NOT FOUND, left as they are (check the name on Services Catalog):');
        missing.forEach((m) => console.log(`    ${m}`));
      }
    });
    console.log('\n  Done.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

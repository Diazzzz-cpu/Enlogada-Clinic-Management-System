/**
 * [1.185.0] test_packages.sex_limit: a package's OWN limit, in addition to the one it takes from its
 * tests ([1.183.0]). NULL (the default) adds nothing. Built and left unset, an assumption to be
 * confirmed with the clinic (docs/ASSUMED_CLINIC_ANSWERS.md): no package is given one here.
 *
 *   node src/scripts/migratePackageSexLimit.js
 *   node src/scripts/migratePackageSexLimit.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.query('ALTER TABLE test_packages DROP CONSTRAINT IF EXISTS chk_test_packages_sex_limit');
      await db.query('ALTER TABLE test_packages DROP COLUMN IF EXISTS sex_limit');
      console.log('\n  Rolled back: test_packages.sex_limit is gone.\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query('ALTER TABLE test_packages ADD COLUMN IF NOT EXISTS sex_limit VARCHAR(6)');
      await db.query('ALTER TABLE test_packages DROP CONSTRAINT IF EXISTS chk_test_packages_sex_limit');
      await db.query("ALTER TABLE test_packages ADD CONSTRAINT chk_test_packages_sex_limit CHECK (sex_limit IN ('Female', 'Male'))");
    });
    const { rows } = await db.query('SELECT code, sex_limit FROM test_packages ORDER BY code');
    console.log('\n  A package may carry a limit of its own. Set now:');
    rows.forEach((r) => console.log(`    ${r.code.padEnd(6)} ${r.sex_limit || '(none)'}`));
    console.log('');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

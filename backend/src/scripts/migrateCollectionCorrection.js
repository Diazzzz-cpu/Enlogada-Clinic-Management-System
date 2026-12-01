/**
 * [1.204.0] Correcting who collected a printed report. Schema only:
 *
 *   test_results.collected_corrected_at / collected_corrected_by   the latest correction of the collection
 *                                                                  entry, and who made it. NULL until one is
 *                                                                  made. Each correction also writes a
 *                                                                  result.collection_corrected line to the
 *                                                                  Activity Log holding the entry it replaced
 *                                                                  and the reason, so no earlier entry is lost.
 *
 *   node src/scripts/migrateCollectionCorrection.js
 *   node src/scripts/migrateCollectionCorrection.js --rollback   (the columns go; the Activity Log lines stay)
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS fk_test_results_collected_corrected_by');
        await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS chk_test_results_collection_corrected');
        await db.query('ALTER TABLE test_results DROP COLUMN IF EXISTS collected_corrected_at, DROP COLUMN IF EXISTS collected_corrected_by');
      });
      console.log('\n  Rolled back [1.204.0]: the correction stamp is gone. Each correction is still in the Activity Log.\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query(`ALTER TABLE test_results ADD COLUMN IF NOT EXISTS collected_corrected_at TIMESTAMP,
                      ADD COLUMN IF NOT EXISTS collected_corrected_by INT`);
      await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS fk_test_results_collected_corrected_by');
      await db.query(`ALTER TABLE test_results ADD CONSTRAINT fk_test_results_collected_corrected_by
                      FOREIGN KEY (collected_corrected_by) REFERENCES users(id) ON DELETE SET NULL`);
      // A correction is of an entry: never on a report nobody has recorded as collected.
      await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS chk_test_results_collection_corrected');
      await db.query(`ALTER TABLE test_results ADD CONSTRAINT chk_test_results_collection_corrected
                      CHECK (collected_corrected_at IS NULL OR collected_at IS NOT NULL)`);
    });
    console.log('\n  [1.204.0] Schema in place: test_results.collected_corrected_at / collected_corrected_by.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

/**
 * [1.196.0] Result retention, built switched off. Phase 5.1 of the panel's feedback.
 *
 *   test_results.purged_at   when a released report's file and text were removed after the clinic's
 *                            retention period. The row stays as the log: its dates, who recorded and
 *                            released it, its verification code. NULL: not purged.
 *
 * The period is `clinic_settings.result_retention_days`, which this script does NOT set: with no
 * period, nothing is ever purged, and the 10-year rule in CLAUDE.md stands. Set it only when the clinic
 * has said how long it keeps results; the daily retention pass then purges what is older.
 *
 *   node src/scripts/migrateResultRetention.js
 *   node src/scripts/migrateResultRetention.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      const { rows } = await db.query('SELECT COUNT(*)::int AS n FROM test_results WHERE purged_at IS NOT NULL');
      if (rows[0].n > 0) {
        throw new Error(`${rows[0].n} report(s) are purged; their files are gone, and dropping purged_at would make them read as reports with no file. Refusing.`);
      }
      await db.query('DROP INDEX IF EXISTS idx_test_results_purgeable');
      await db.query('ALTER TABLE test_results DROP COLUMN IF EXISTS purged_at');
      console.log('\n  Rolled back: test_results.purged_at is gone.\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query('ALTER TABLE test_results ADD COLUMN IF NOT EXISTS purged_at TIMESTAMP');
      // The daily pass reads released, unpurged versions by release date.
      await db.query(`CREATE INDEX IF NOT EXISTS idx_test_results_purgeable
                        ON test_results (authorised_at) WHERE purged_at IS NULL AND authorised_at IS NOT NULL`);
    });
    console.log('\n  Result retention: test_results.purged_at in place. No period is set, so nothing is purged.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

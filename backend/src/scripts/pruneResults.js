/**
 * [1.196.0] Result retention, by hand. DRY RUN unless --confirm.
 *
 *   node src/scripts/pruneResults.js               # with the clinic's period: what would be purged
 *   node src/scripts/pruneResults.js --days=1825   # as if the period were 5 years (dry run)
 *   node src/scripts/pruneResults.js --confirm     # purges, with the clinic's period only
 *
 * With no period set (clinic_settings.result_retention_days), it says so and purges nothing, whatever
 * is asked: the 10-year rule stands until the clinic sets one. --confirm never takes --days: a purge is
 * only ever the clinic's own period. Only RELEASED versions are purged; a draft and a withdrawn report
 * keep their only copy. The nightly backups keep a purged file for the backup period (30 days); the
 * Activity Log keeps any typed values archived when the forms were removed ([1.109.0]).
 */

require('dotenv').config();
const retentionService = require('../services/retentionService');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1];

(async () => {
  try {
    const confirm = process.argv.includes('--confirm');
    if (confirm && arg('days')) throw new Error('--confirm purges with the clinic\'s own period only; leave out --days.');
    if (confirm && process.env.NODE_ENV === 'production' && !process.argv.includes('--confirm-production')) {
      throw new Error('NODE_ENV=production: add --confirm-production as well, after reading the dry run.');
    }
    const days = arg('days') ? Number(arg('days')) : undefined;
    if (days !== undefined && (!Number.isInteger(days) || days < 1)) throw new Error('--days is a whole number of days.');
    const result = await retentionService.purgeReleasedResults({ days, dryRun: !confirm });
    if (result.off) {
      console.log('\n  No retention period is set (clinic_settings.result_retention_days), so nothing is purged.\n');
      process.exit(0);
    }
    console.log(`\n  Result retention, ${confirm ? 'APPLIED' : 'DRY RUN'}: period ${result.period} days.`);
    console.log(`  Released reports past the period: ${result.candidates.length}${confirm ? `; purged ${result.purged}` : ''}.`);
    for (const c of result.candidates.slice(0, 50)) {
      console.log(`    result ${c.id} v${c.version} · ${c.test_name} · released ${new Date(c.authorised_at).toISOString().slice(0, 10)}${c.file_path ? '' : ' (text only)'}`);
    }
    if (result.candidates.length > 50) console.log(`    ... and ${result.candidates.length - 50} more`);
    console.log('');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

/**
 * [1.203.0] Part B of the round-2 brief (docs/ROUND2_BRIEF.md): four fixes. Schema only:
 *
 *   patients.email_recorded_by / email_recorded_at   who put the record's own email address on it. A member of
 *                                                    staff (registration, the correction dialog) stamps it; a
 *                                                    patient editing their own profile clears it. The system
 *                                                    invites a new adult to their own account only to an address
 *                                                    staff recorded (B3). Not backfilled: who typed an address
 *                                                    before today is not known, so none is assumed.
 *   patients.adult_soon_notice_sent_at               the email 30 days before an 18th birthday, sent once.
 *   patients.adult_unlinked_at                       when the system took the record out of an account at 18;
 *                                                    cleared when it joins an account again. "Now 18, no
 *                                                    account yet" reads it.
 *
 *   node src/scripts/migrateRound2Fixes.js
 *   node src/scripts/migrateRound2Fixes.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_email_recorded_by');
        await db.query(`ALTER TABLE patients DROP COLUMN IF EXISTS email_recorded_by, DROP COLUMN IF EXISTS email_recorded_at,
                        DROP COLUMN IF EXISTS adult_soon_notice_sent_at, DROP COLUMN IF EXISTS adult_unlinked_at`);
        await db.query('DROP INDEX IF EXISTS idx_patients_adult_unlinked');
      });
      console.log('\n  Rolled back [1.203.0]: who recorded an email, the 30-day notice stamp and the taken-out-at-18 stamp are gone.\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS email_recorded_by INT,
                      ADD COLUMN IF NOT EXISTS email_recorded_at TIMESTAMP,
                      ADD COLUMN IF NOT EXISTS adult_soon_notice_sent_at TIMESTAMP,
                      ADD COLUMN IF NOT EXISTS adult_unlinked_at TIMESTAMP`);
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_email_recorded_by');
      await db.query('ALTER TABLE patients ADD CONSTRAINT fk_patients_email_recorded_by FOREIGN KEY (email_recorded_by) REFERENCES users(id) ON DELETE SET NULL');
      await db.query('CREATE INDEX IF NOT EXISTS idx_patients_adult_unlinked ON patients (adult_unlinked_at) WHERE adult_unlinked_at IS NOT NULL');
    });
    console.log('\n  [1.203.0] Schema in place: patients.email_recorded_by/_at, adult_soon_notice_sent_at, adult_unlinked_at.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

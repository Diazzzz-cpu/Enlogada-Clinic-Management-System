/**
 * [1.187.0] One adult per patient account: its owner. Schema only; the one-time transition for
 * accounts that already hold other adults is accountTransition.js (dry-run by default).
 *
 *   patients.account_consent_basis   copied from the invitation when a record is linked, so the
 *                                    "cannot decide" exception can be read from the record itself.
 *                                    Backfilled from accepted invitations.
 *   patients.adult_unlink_due_on     when an adult who is not the account's owner is taken out of it
 *                                    (the 18th birthday, or the end of the notice for one already
 *                                    there). The daily job unlinks once it is due and nothing is open.
 *   patients.adult_notice_sent_at    when the account was told, so it is told once.
 *   clinic_settings                  account_owner_min_age = 18, adult_unlink_notice_days = 30
 *                                    (docs/ASSUMED_CLINIC_ANSWERS.md); read with those defaults.
 *
 *   node src/scripts/migrateOneAdultPerAccount.js
 *   node src/scripts/migrateOneAdultPerAccount.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

const CONSENTS = "('own_address', 'patient_in_person', 'patient_by_phone', 'guardian_of_minor', 'responsible_for_patient')";

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('DROP INDEX IF EXISTS idx_patients_adult_unlink_due');
        await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS chk_patients_account_consent_basis');
        await db.query('ALTER TABLE patients DROP COLUMN IF EXISTS account_consent_basis, DROP COLUMN IF EXISTS adult_unlink_due_on, DROP COLUMN IF EXISTS adult_notice_sent_at');
        await db.query("DELETE FROM clinic_settings WHERE key IN ('account_owner_min_age', 'adult_unlink_notice_days')");
      });
      console.log('\n  Rolled back: the one-adult columns and settings are gone.\n');
      process.exit(0);
    }

    await db.withTransaction(async () => {
      await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS account_consent_basis VARCHAR(30)');
      await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS adult_unlink_due_on DATE');
      await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS adult_notice_sent_at TIMESTAMP');
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS chk_patients_account_consent_basis');
      await db.query(`ALTER TABLE patients ADD CONSTRAINT chk_patients_account_consent_basis CHECK (account_consent_basis IN ${CONSENTS})`);
      await db.query('CREATE INDEX IF NOT EXISTS idx_patients_adult_unlink_due ON patients (adult_unlink_due_on) WHERE adult_unlink_due_on IS NOT NULL');

      // The record's consent, from the invitation its account accepted.
      const { rowCount } = await db.query(
        `UPDATE patients p SET account_consent_basis = i.consent_basis
           FROM (SELECT DISTINCT ON (patient_id) patient_id, accepted_by, consent_basis
                   FROM patient_invitations WHERE accepted_at IS NOT NULL
                  ORDER BY patient_id, accepted_at DESC) i
          WHERE i.patient_id = p.id AND i.accepted_by = p.user_id AND p.account_consent_basis IS NULL`
      );
      console.log(`\n  Consent copied onto ${rowCount} linked record(s).`);

      await db.query(
        `INSERT INTO clinic_settings (key, value) VALUES ('account_owner_min_age', '18'), ('adult_unlink_notice_days', '30')
         ON CONFLICT (key) DO NOTHING`
      );
    });
    console.log('  Schema ready. Run accountTransition.js (dry run first) for accounts already holding other adults.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

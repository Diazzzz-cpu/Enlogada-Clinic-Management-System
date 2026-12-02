/**
 * [1.208.0] Who a profile is, on paper. Schema only:
 *
 *   patients.identity_doc_kind          'valid_id' (an adult's own government or school ID) or 'guardian_consent'
 *                                       (a minor's signed parent or guardian consent form)
 *   patients.identity_doc_path          the stored file's name in uploads/profile-documents (never served statically)
 *   patients.identity_doc_mime_type
 *   patients.identity_doc_uploaded_at / identity_doc_uploaded_by
 *   patients.identity_verified_at / identity_verified_by
 *                                       a member of staff compared the document with the person; cleared when a new
 *                                       document replaces it
 *
 * A patient adding a profile online must attach the one that fits the person's age (patientService); the desk
 * may. Profiles made before this have none and are asked for one, never blocked. Not backfilled.
 *
 *   node src/scripts/migrateProfileDocuments.js
 *   node src/scripts/migrateProfileDocuments.js --rollback   (drops the columns; the files stay in uploads)
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_identity_doc_uploaded_by');
        await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_identity_verified_by');
        await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS chk_patients_identity_doc');
        await db.query(`ALTER TABLE patients DROP COLUMN IF EXISTS identity_doc_kind, DROP COLUMN IF EXISTS identity_doc_path,
                        DROP COLUMN IF EXISTS identity_doc_mime_type, DROP COLUMN IF EXISTS identity_doc_uploaded_at,
                        DROP COLUMN IF EXISTS identity_doc_uploaded_by, DROP COLUMN IF EXISTS identity_verified_at,
                        DROP COLUMN IF EXISTS identity_verified_by`);
      });
      console.log('\n  Rolled back [1.208.0]: the profile document columns are gone (the files stay in uploads/profile-documents).\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS identity_doc_kind VARCHAR(20),
                      ADD COLUMN IF NOT EXISTS identity_doc_path VARCHAR(255),
                      ADD COLUMN IF NOT EXISTS identity_doc_mime_type VARCHAR(100),
                      ADD COLUMN IF NOT EXISTS identity_doc_uploaded_at TIMESTAMP,
                      ADD COLUMN IF NOT EXISTS identity_doc_uploaded_by INT,
                      ADD COLUMN IF NOT EXISTS identity_verified_at TIMESTAMP,
                      ADD COLUMN IF NOT EXISTS identity_verified_by INT`);
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS chk_patients_identity_doc');
      await db.query(`ALTER TABLE patients ADD CONSTRAINT chk_patients_identity_doc CHECK (
                        (identity_doc_kind IS NULL AND identity_doc_path IS NULL)
                        OR (identity_doc_kind IN ('valid_id', 'guardian_consent') AND identity_doc_path IS NOT NULL))`);
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_identity_doc_uploaded_by');
      await db.query('ALTER TABLE patients ADD CONSTRAINT fk_patients_identity_doc_uploaded_by FOREIGN KEY (identity_doc_uploaded_by) REFERENCES users(id) ON DELETE SET NULL');
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_identity_verified_by');
      await db.query('ALTER TABLE patients ADD CONSTRAINT fk_patients_identity_verified_by FOREIGN KEY (identity_verified_by) REFERENCES users(id) ON DELETE SET NULL');
    });
    console.log('\n  [1.208.0] Schema in place: a profile\'s valid ID or guardian consent form, and who checked it.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

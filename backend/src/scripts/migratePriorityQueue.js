/**
 * [1.194.0] Priority in the queue (RA 9994, RA 10754, and pregnant patients, CHANGE 3).
 *
 *   patients.pwd_id_number, pwd_id_set_by, pwd_id_set_at   a PWD ID recorded once on the record at the
 *                                                            desk, with its number, and who set it
 *   patient_visits.pregnant_recorded_by, pregnant_recorded_at  the desk recorded this visit's patient as
 *                                                            pregnant (female patients only, no document)
 *   patient_visits.priority_reason, priority_set_by, priority_set_at  stamped when the visit joins the
 *                                                            queue: 'senior', 'pwd' or 'pregnant'
 *
 * Visits already in the queue get no stamp: their order stays as it was.
 *
 *   node src/scripts/migratePriorityQueue.js
 *   node src/scripts/migratePriorityQueue.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS chk_visits_priority_reason');
        await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS fk_visits_priority_set_by');
        await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS fk_visits_pregnant_recorded_by');
        await db.query(`ALTER TABLE patient_visits DROP COLUMN IF EXISTS priority_reason, DROP COLUMN IF EXISTS priority_set_by,
          DROP COLUMN IF EXISTS priority_set_at, DROP COLUMN IF EXISTS pregnant_recorded_by, DROP COLUMN IF EXISTS pregnant_recorded_at`);
        await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_pwd_id_set_by');
        await db.query('ALTER TABLE patients DROP COLUMN IF EXISTS pwd_id_number, DROP COLUMN IF EXISTS pwd_id_set_by, DROP COLUMN IF EXISTS pwd_id_set_at');
      });
      console.log('\n  Rolled back: the PWD ID, pregnant and priority columns are gone.\n');
      process.exit(0);
    }
    await db.withTransaction(async () => {
      await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS pwd_id_number VARCHAR(50)');
      await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS pwd_id_set_by INT');
      await db.query('ALTER TABLE patients ADD COLUMN IF NOT EXISTS pwd_id_set_at TIMESTAMP');
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_pwd_id_set_by');
      await db.query('ALTER TABLE patients ADD CONSTRAINT fk_patients_pwd_id_set_by FOREIGN KEY (pwd_id_set_by) REFERENCES users(id) ON DELETE SET NULL');

      await db.query('ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS pregnant_recorded_by INT');
      await db.query('ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS pregnant_recorded_at TIMESTAMP');
      await db.query('ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS priority_reason VARCHAR(10)');
      await db.query('ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS priority_set_by INT');
      await db.query('ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS priority_set_at TIMESTAMP');
      await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS chk_visits_priority_reason');
      await db.query("ALTER TABLE patient_visits ADD CONSTRAINT chk_visits_priority_reason CHECK (priority_reason IS NULL OR priority_reason IN ('senior', 'pwd', 'pregnant'))");
      await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS fk_visits_priority_set_by');
      await db.query('ALTER TABLE patient_visits ADD CONSTRAINT fk_visits_priority_set_by FOREIGN KEY (priority_set_by) REFERENCES users(id) ON DELETE SET NULL');
      await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS fk_visits_pregnant_recorded_by');
      await db.query('ALTER TABLE patient_visits ADD CONSTRAINT fk_visits_pregnant_recorded_by FOREIGN KEY (pregnant_recorded_by) REFERENCES users(id) ON DELETE SET NULL');
    });
    console.log('\n  Priority in the queue: the PWD ID, pregnant and priority columns are in place.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

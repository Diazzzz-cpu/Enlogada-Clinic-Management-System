/**
 * [1.184.0] staff_licenses: the PRC licence of each person whose licence the clinic's reports rest on,
 * with its expiry date as typed from the card. staff_license_departments: which departments' reports
 * that person signs (the radiologist signs X-ray and ultrasound). user_id is NULL for a signatory with
 * no account here, which is the pathologist and the radiologist.
 *
 * Nothing is seeded: an expiry date is read off the card, never computed, so the Admin enters each one
 * on Staff Accounts. Admin's Today warns 90 and 30 days ahead and once expired; releasing a report
 * shows the same warning. Warn only: nothing is ever blocked.
 *
 *   node src/scripts/migrateStaffLicenses.js
 *   node src/scripts/migrateStaffLicenses.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('DROP TABLE IF EXISTS staff_license_departments');
        await db.query('DROP TABLE IF EXISTS staff_licenses');
      });
      console.log('\n  Rolled back: staff_licenses and staff_license_departments are gone.\n');
      process.exit(0);
    }

    await db.withTransaction(async () => {
      await db.query(`
        CREATE TABLE IF NOT EXISTS staff_licenses (
          id SERIAL PRIMARY KEY,
          user_id INT,
          holder_name VARCHAR(150) NOT NULL,
          profession VARCHAR(100) NOT NULL,
          license_number VARCHAR(30) NOT NULL,
          expires_on DATE NOT NULL,
          checked_by INT,
          checked_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_staff_licenses_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
          CONSTRAINT fk_staff_licenses_checked_by FOREIGN KEY (checked_by) REFERENCES users(id) ON DELETE SET NULL,
          CONSTRAINT chk_staff_licenses_holder CHECK (BTRIM(holder_name) <> ''),
          CONSTRAINT chk_staff_licenses_profession CHECK (BTRIM(profession) <> ''),
          CONSTRAINT chk_staff_licenses_number CHECK (BTRIM(license_number) <> ''),
          CONSTRAINT uq_staff_licenses_number UNIQUE (profession, license_number)
        )`);
      await db.query('CREATE INDEX IF NOT EXISTS idx_staff_licenses_user ON staff_licenses (user_id)');
      await db.query('CREATE INDEX IF NOT EXISTS idx_staff_licenses_checked_by ON staff_licenses (checked_by)');
      await db.query('CREATE INDEX IF NOT EXISTS idx_staff_licenses_expires ON staff_licenses (expires_on)');
      await db.query(`
        CREATE TABLE IF NOT EXISTS staff_license_departments (
          license_id INT NOT NULL,
          category_id INT NOT NULL,
          CONSTRAINT pk_staff_license_departments PRIMARY KEY (license_id, category_id),
          CONSTRAINT fk_staff_license_departments_license FOREIGN KEY (license_id) REFERENCES staff_licenses(id) ON DELETE CASCADE,
          CONSTRAINT fk_staff_license_departments_category FOREIGN KEY (category_id) REFERENCES test_categories(id)
        )`);
      await db.query('CREATE INDEX IF NOT EXISTS idx_staff_license_departments_category ON staff_license_departments (category_id)');
    });
    console.log('\n  Licences can be recorded on Staff Accounts.\n');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

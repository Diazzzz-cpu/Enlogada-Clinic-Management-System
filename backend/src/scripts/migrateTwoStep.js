/**
 * [1.198.0] Two-step sign-in for staff.
 *
 *   roles.requires_two_step          the per-role switch (Super Admin, Access Control), seeded ON for
 *                                    SuperAdmin, Admin and the three departments, OFF for the desk and till
 *   users.two_step_secret            the authenticator secret, AES-256-GCM sealed (utils/secretBox.js)
 *   users.two_step_pending_secret    a secret being set up, until its first code is confirmed
 *   users.two_step_enabled_at        when it was set up
 *   user_recovery_codes              one-time recovery codes, stored as keyed hashes
 *
 *   node src/scripts/migrateTwoStep.js
 *   node src/scripts/migrateTwoStep.js --rollback   (every enrolment is lost; everyone enrols again)
 */

require('dotenv').config();
const db = require('../config/database');

const ON_BY_DEFAULT = ['SuperAdmin', 'Admin', 'Laboratory Staff', 'Xray Staff', 'Ultrasound Staff'];

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('DROP TABLE IF EXISTS user_recovery_codes');
        await db.query(`ALTER TABLE users
          DROP COLUMN IF EXISTS two_step_secret,
          DROP COLUMN IF EXISTS two_step_pending_secret,
          DROP COLUMN IF EXISTS two_step_enabled_at`);
        await db.query('ALTER TABLE roles DROP COLUMN IF EXISTS requires_two_step');
      });
      console.log('\n  Rolled back: two-step sign-in is gone, and every enrolment with it.\n');
      process.exit(0);
    }

    await db.withTransaction(async () => {
      const had = await db.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'roles' AND column_name = 'requires_two_step'`
      );
      await db.query('ALTER TABLE roles ADD COLUMN IF NOT EXISTS requires_two_step BOOLEAN NOT NULL DEFAULT FALSE');
      // Seeded once, the first time only: a re-run never undoes a Super Admin's later choice.
      if (had.rows.length === 0) {
        await db.query('UPDATE roles SET requires_two_step = TRUE WHERE name = ANY($1::text[])', [ON_BY_DEFAULT]);
      }
      await db.query(`ALTER TABLE users
        ADD COLUMN IF NOT EXISTS two_step_secret TEXT,
        ADD COLUMN IF NOT EXISTS two_step_pending_secret TEXT,
        ADD COLUMN IF NOT EXISTS two_step_enabled_at TIMESTAMP`);
      await db.query(`CREATE TABLE IF NOT EXISTS user_recovery_codes (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        code_hash CHAR(64) NOT NULL,
        used_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT uq_recovery_codes_user_hash UNIQUE (user_id, code_hash)
      )`);
    });
    const { rows } = await db.query('SELECT name, requires_two_step FROM roles ORDER BY id');
    console.log('\n  Two-step sign-in is in place. Each role:');
    for (const r of rows) console.log(`    ${r.requires_two_step ? 'ON ' : 'off'}  ${r.name}`);
    console.log('');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

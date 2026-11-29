/**
 * [1.200.0] users.two_step_last_step: the last authenticator time step an account signed in with, so a
 * code works once (RFC 6238 section 5.2). NULL until the next sign-in, which then spends its step.
 *
 *   node src/scripts/migrateTwoStepReplay.js
 *   node src/scripts/migrateTwoStepReplay.js --rollback   (codes may be reused again inside their 90 seconds)
 */
require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.query('ALTER TABLE users DROP COLUMN IF EXISTS two_step_last_step');
      console.log('\n  Rolled back: users.two_step_last_step is gone.\n');
    } else {
      await db.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS two_step_last_step BIGINT');
      console.log('\n  A two-step code now works once.\n');
    }
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

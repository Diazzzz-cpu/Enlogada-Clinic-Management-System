/**
 * [1.201.0] users.two_step_pending_ticket: which sign-in ticket a half-finished two-step setup belongs
 * to (a hash of the ticket's random id). Starting setup again with the same ticket returns the same
 * secret; any other ticket gets a new one.
 *
 *   node src/scripts/migrateTwoStepEnrolTicket.js
 *   node src/scripts/migrateTwoStepEnrolTicket.js --rollback
 */
require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.query('ALTER TABLE users DROP COLUMN IF EXISTS two_step_pending_ticket');
      console.log('\n  Rolled back: users.two_step_pending_ticket is gone.\n');
    } else {
      await db.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS two_step_pending_ticket CHAR(64)');
      // A setup half-finished before this has no ticket, so it can never be confirmed: clear it.
      await db.query('UPDATE users SET two_step_pending_secret = NULL WHERE two_step_pending_secret IS NOT NULL AND two_step_pending_ticket IS NULL');
      console.log('\n  A two-step setup now belongs to the sign-in that started it.\n');
    }
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

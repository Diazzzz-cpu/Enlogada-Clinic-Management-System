/**
 * [1.189.0] users.tour_seen_at: when a patient finished or dismissed the portal's guided tour, so it
 * starts by itself only on their first sign-in. "Show me around" in the account menu replays it.
 *
 *   node src/scripts/migratePortalTour.js
 *   node src/scripts/migratePortalTour.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.query('ALTER TABLE users DROP COLUMN IF EXISTS tour_seen_at');
      console.log('\n  Rolled back: users.tour_seen_at is gone.\n');
    } else {
      await db.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS tour_seen_at TIMESTAMP');
      console.log('\n  The portal tour can remember who has seen it.\n');
    }
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

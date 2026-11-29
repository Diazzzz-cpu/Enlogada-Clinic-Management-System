/**
 * [1.176.0] Announcements on the public home page.
 *
 * The paper's public site gives "summary information about clinic services and announcements", and
 * the clinic had no way to post one: closing for the holidays meant nobody visiting the site knew.
 * An Admin or SuperAdmin now writes a message and says how many days it lasts (from now, or from a
 * later moment); the home page shows it at the top of its hero until then, and it goes by itself.
 * Ending one early keeps it, with when and by whom. Every change is in the Activity Log.
 *
 *   node src/scripts/migrateAnnouncements.js
 *   node src/scripts/migrateAnnouncements.js --rollback   (copies every announcement into the
 *                                                          Activity Log as an archive, then drops the table)
 */

require('dotenv').config();
const db = require('../config/database');

async function apply() {
  await db.withTransaction(async () => {
    await db.query(`
      CREATE TABLE IF NOT EXISTS announcements (
        id SERIAL PRIMARY KEY,
        message TEXT NOT NULL,
        starts_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ends_at TIMESTAMP NOT NULL,
        created_by INT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ended_early_at TIMESTAMP,
        ended_by INT,
        CONSTRAINT fk_announcements_created_by FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT fk_announcements_ended_by FOREIGN KEY (ended_by) REFERENCES users(id) ON DELETE SET NULL,
        CONSTRAINT chk_announcements_window CHECK (ends_at > starts_at),
        CONSTRAINT chk_announcements_message CHECK (char_length(btrim(message)) BETWEEN 1 AND 500)
      )
    `);
    await db.query('CREATE INDEX IF NOT EXISTS idx_announcements_window ON announcements (ends_at, starts_at)');
    await db.query('CREATE INDEX IF NOT EXISTS idx_announcements_created_by ON announcements (created_by)');
    await db.query('CREATE INDEX IF NOT EXISTS idx_announcements_ended_by ON announcements (ended_by)');
  });
  console.log('\n  announcements is in place.\n');
}

async function rollback() {
  const { rows: exists } = await db.query("SELECT to_regclass('announcements') AS t");
  if (!exists[0].t) {
    console.log('\n  Nothing to roll back: there is no announcements table.\n');
    return;
  }
  await db.withTransaction(async () => {
    const { rows } = await db.query('SELECT * FROM announcements ORDER BY id');
    for (const a of rows) {
      await db.query(
        `INSERT INTO audit_log (actor_id, actor_name, action, entity_type, entity_id, description)
         VALUES (NULL, 'Migration (rollback)', 'announcement.archived', 'announcement', $1, $2)`,
        [a.id, `Announcement from ${a.starts_at.toISOString()} to ${a.ends_at.toISOString()}${a.ended_early_at ? ' (ended early)' : ''}: ${a.message}`]
      );
    }
    await db.query('DROP TABLE announcements');
    console.log(`\n  Rolled back: ${rows.length} announcement(s) copied into the Activity Log as archives, and the table dropped.\n`);
  });
}

(async () => {
  try {
    if (process.argv.includes('--rollback')) await rollback();
    else await apply();
  } catch (err) {
    console.error('\n  Failed:', err.message, '\n');
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
})();

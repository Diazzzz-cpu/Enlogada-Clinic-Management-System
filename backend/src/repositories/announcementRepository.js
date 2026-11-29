const db = require('../config/database');

/** All SQL for announcements on the public home page. [1.176.0] */
const COLUMNS = `a.id, a.message, a.starts_at, a.ends_at, a.created_at, a.updated_at, a.ended_early_at,
  NULLIF(TRIM(CONCAT(c.first_name, ' ', c.last_name)), '') AS created_by_name,
  NULLIF(TRIM(CONCAT(e.first_name, ' ', e.last_name)), '') AS ended_by_name`;
const FROM = `FROM announcements a
  LEFT JOIN users c ON c.id = a.created_by
  LEFT JOIN users e ON e.id = a.ended_by`;

class AnnouncementRepository {
  /** What the home page shows right now: started, not yet ended, oldest first. Public. */
  async findShowing() {
    const { rows } = await db.query(
      `SELECT a.id, a.message, a.starts_at, a.ends_at FROM announcements a
        WHERE a.starts_at <= CURRENT_TIMESTAMP AND a.ends_at > CURRENT_TIMESTAMP
        ORDER BY a.starts_at, a.id`
    );
    return rows;
  }

  /** Showing and scheduled ones, soonest first, then the last `endedLimit` that ended, newest first. */
  async findForManagement(endedLimit = 20) {
    const { rows: current } = await db.query(
      `SELECT ${COLUMNS} ${FROM} WHERE a.ends_at > CURRENT_TIMESTAMP ORDER BY a.starts_at, a.id`
    );
    const { rows: ended } = await db.query(
      `SELECT ${COLUMNS} ${FROM} WHERE a.ends_at <= CURRENT_TIMESTAMP ORDER BY a.ends_at DESC, a.id DESC LIMIT $1`,
      [endedLimit]
    );
    return { current, ended };
  }

  /** One announcement, locked for the rest of the transaction. */
  async lockById(id) {
    const { rows } = await db.query('SELECT * FROM announcements WHERE id = $1 FOR UPDATE', [id]);
    return rows[0];
  }

  async create({ message, startsAt, endsAt, createdBy }) {
    const { rows } = await db.query(
      `INSERT INTO announcements (message, starts_at, ends_at, created_by)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [message, startsAt, endsAt, createdBy || null]
    );
    return rows[0];
  }

  async update(id, { message, startsAt, endsAt }) {
    const { rows } = await db.query(
      `UPDATE announcements SET message = $2, starts_at = $3, ends_at = $4, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 RETURNING *`,
      [id, message, startsAt, endsAt]
    );
    return rows[0];
  }

  /**
   * Taken off the home page now. A scheduled one that never showed starts and ends now, so the
   * record still holds its window (ends_at > starts_at by a moment).
   */
  async endNow(id, endedBy) {
    const { rows } = await db.query(
      `UPDATE announcements
          SET starts_at = LEAST(starts_at, CURRENT_TIMESTAMP - INTERVAL '1 second'),
              ends_at = CURRENT_TIMESTAMP, ended_early_at = CURRENT_TIMESTAMP, ended_by = $2,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND ends_at > CURRENT_TIMESTAMP
      RETURNING *`,
      [id, endedBy || null]
    );
    return rows[0];
  }
}

module.exports = new AnnouncementRepository();

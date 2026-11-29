const db = require('../config/database');
const { OCCUPIES_SLOT } = require('../constants/slotHold');

/**
 * What arrival windows are measured with. [1.192.0] All SQL for them is here.
 */
class ArrivalWindowRepository {
  /** The minutes of a full window open to bookings, per department the clinic has set one for. */
  async findBookingMinutes() {
    const { rows } = await db.query(
      `SELECT tc.name AS category, w.minutes_per_window, w.updated_at,
              NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), '') AS updated_by_name
         FROM window_booking_minutes w
         JOIN test_categories tc ON tc.id = w.category_id
         LEFT JOIN users u ON u.id = w.updated_by`
    );
    return rows;
  }

  async setBookingMinutes(categoryName, minutes, updatedBy) {
    const { rows } = await db.query(
      `INSERT INTO window_booking_minutes (category_id, minutes_per_window, updated_by, updated_at)
       SELECT id, $2, $3, CURRENT_TIMESTAMP FROM test_categories WHERE name = $1
       ON CONFLICT (category_id) DO UPDATE SET minutes_per_window = EXCLUDED.minutes_per_window,
         updated_by = EXCLUDED.updated_by, updated_at = CURRENT_TIMESTAMP
       RETURNING category_id`,
      [categoryName, minutes, updatedBy]
    );
    return rows[0] || null;
  }

  async clearBookingMinutes(categoryName) {
    await db.query(
      'DELETE FROM window_booking_minutes WHERE category_id = (SELECT id FROM test_categories WHERE name = $1)',
      [categoryName]
    );
  }

  /** The departments bookings are measured in: the active categories with an active test. */
  async findDepartments() {
    const { rows } = await db.query(
      `SELECT DISTINCT tc.name FROM test_categories tc
         JOIN tests t ON t.category_id = tc.id AND t.is_active
        ORDER BY tc.name`
    );
    return rows.map((r) => r.name);
  }

  /**
   * One row per test on each booking that holds a place on the date: which window (its
   * scheduled_time) and which department, with the test's minutes. `excludeAppointmentId` leaves
   * out a booking being moved, so it never competes with itself.
   */
  async findBookedTests(date, excludeAppointmentId = null) {
    const { rows } = await db.query(
      `SELECT a.id AS appointment_id, to_char(a.scheduled_time, 'HH24:MI') AS time, tc.name AS category,
              t.estimated_minutes AS minutes
         FROM appointments a
         JOIN visit_tests vt ON vt.patient_visit_id = a.patient_visit_id AND vt.status <> 'Cancelled'
         JOIN tests t ON t.id = vt.test_id
         JOIN test_categories tc ON tc.id = t.category_id
        WHERE a.scheduled_date = $1::date AND ${OCCUPIES_SLOT('a')}
          AND ($2::int IS NULL OR a.id <> $2::int)`,
      [date, excludeAppointmentId]
    );
    return rows;
  }

  /**
   * The tests a booking asks for, each once: its loose tests and its packages' tests, with what
   * capacity and the window rules need. A test in a package and picked as well counts once, as it
   * is on the visit once.
   */
  async findRequestedTests(testIds = [], packageIds = []) {
    const { rows } = await db.query(
      `SELECT DISTINCT ON (t.id) t.id, t.name, tc.name AS category, t.estimated_minutes AS minutes, t.window_limit
         FROM tests t
         JOIN test_categories tc ON tc.id = t.category_id
        WHERE t.id = ANY($1::int[])
           OR t.id IN (SELECT pi.test_id FROM test_package_items pi WHERE pi.package_id = ANY($2::int[]))
        ORDER BY t.id`,
      [testIds.map(Number).filter(Number.isInteger), packageIds.map(Number).filter(Number.isInteger)]
    );
    return rows;
  }

  /** The tests already on a booking's visit, for moving it. */
  async findVisitTests(visitId) {
    const { rows } = await db.query(
      `SELECT t.id, t.name, tc.name AS category, t.estimated_minutes AS minutes, t.window_limit
         FROM visit_tests vt
         JOIN tests t ON t.id = vt.test_id
         JOIN test_categories tc ON tc.id = t.category_id
        WHERE vt.patient_visit_id = $1 AND vt.status <> 'Cancelled'`,
      [visitId]
    );
    return rows;
  }

  /**
   * Every booking from today on that holds a place, for moving the bookings made at an exact time
   * onto their window's start (moveBookingsToWindows.js).
   */
  async findUpcomingBookings() {
    const { rows } = await db.query(
      `SELECT a.id, a.appointment_reference, to_char(a.scheduled_date, 'YYYY-MM-DD') AS date,
              to_char(a.scheduled_time, 'HH24:MI') AS time, a.status, pv.patient_id
         FROM appointments a
         JOIN patient_visits pv ON pv.id = a.patient_visit_id
        WHERE a.scheduled_date >= CURRENT_DATE AND a.status IN ('Pending', 'Confirmed')
        ORDER BY a.scheduled_date, a.scheduled_time, a.id`
    );
    return rows;
  }

  /** Moves one booking to its window's start. held_until and every deadline stay as they were (answer 6). */
  async moveToWindowStart(id, time) {
    const { rowCount } = await db.query('UPDATE appointments SET scheduled_time = $2::time WHERE id = $1', [id, time]);
    return rowCount === 1;
  }

  /** The audit lines moveBookingsToWindows.js wrote, newest first, for --rollback. */
  async findMoveRecords() {
    const { rows } = await db.query(
      `SELECT id, entity_id, description FROM audit_log
        WHERE action = 'appointment.moved_to_window' ORDER BY id DESC`
    );
    return rows;
  }
}

module.exports = new ArrivalWindowRepository();

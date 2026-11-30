const db = require('../config/database');
const { CAME_IN_AS } = require('../constants/visits');

/**
 * The logbook: one line per test performed, from the clinic's own records. [1.203.0]
 *
 * What an inspector reads at a diagnostic clinic is a logbook, not a report: each test done, for whom,
 * who asked for it, who released it and who collected it. A test is "performed" once it has a first
 * authorised report (the moment it was released, as the reports count it) or, for an X-ray marked done
 * while X-ray reported elsewhere [1.129.0], its `performed_at`. Bucketed by the VISIT's date, the day the
 * patient was here. No findings and no file: a logbook line is not the report.
 *
 * `$1` from, `$2` to (YYYY-MM-DD, half-open on the raw column), `$3` departments (text[], NULL for all),
 * `$4` one patient (NULL for all).
 */
const LOGBOOK_FROM = `
  FROM visit_tests vt
  JOIN tests t            ON t.id = vt.test_id
  JOIN test_categories tc ON tc.id = t.category_id
  JOIN patient_visits pv  ON pv.id = vt.patient_visit_id
  JOIN patients p         ON p.id = pv.patient_id
  LEFT JOIN LATERAL (
    SELECT tr.authorised_at, tr.released_by
      FROM test_results tr
     WHERE tr.visit_test_id = vt.id AND tr.authorised_at IS NOT NULL
     ORDER BY tr.authorised_at
     LIMIT 1
  ) first_release ON TRUE
  LEFT JOIN LATERAL (
    SELECT tr.collected_at, tr.collected_by_patient, tr.collected_by_name, tr.collected_receipt_shown
      FROM test_results tr
     WHERE tr.visit_test_id = vt.id AND tr.collected_at IS NOT NULL
     ORDER BY tr.collected_at DESC
     LIMIT 1
  ) collected ON TRUE
  LEFT JOIN users rel  ON rel.id  = first_release.released_by
  LEFT JOIN users perf ON perf.id = vt.performed_by
 WHERE pv.created_at >= $1::date AND pv.created_at < ($2::date + 1)
   AND ($3::text[] IS NULL OR tc.name = ANY($3::text[]))
   AND ($4::int IS NULL OR pv.patient_id = $4::int)
   AND (first_release.authorised_at IS NOT NULL OR vt.performed_at IS NOT NULL)`;

const LOGBOOK_COLUMNS = `
  vt.id AS visit_test_id, pv.id AS visit_id, pv.created_at AS visit_at, pv.queue_number,
  p.id AS patient_id, p.first_name, p.last_name, p.sex,
  DATE_PART('year', AGE(pv.created_at::date, p.birthdate))::int AS age,
  t.name AS test_name, tc.name AS category_name,
  pv.referring_physician, pv.referring_physician_prc,
  ${CAME_IN_AS('pv')} AS came_in_as,
  first_release.authorised_at AS released_at,
  NULLIF(CONCAT_WS(' ', rel.first_name, rel.last_name), '') AS released_by_name,
  vt.performed_at,
  NULLIF(CONCAT_WS(' ', perf.first_name, perf.last_name), '') AS performed_by_name,
  collected.collected_at, collected.collected_by_patient, collected.collected_by_name, collected.collected_receipt_shown`;

class LogbookRepository {
  /** One page of the logbook, oldest first (a logbook is read in the order it was written), with the total. */
  async findPage({ from, to, departments = null, patientId = null, limit = 50, offset = 0 }) {
    const { rows } = await db.query(
      `SELECT ${LOGBOOK_COLUMNS}, COUNT(*) OVER()::int AS total_count
         ${LOGBOOK_FROM}
        ORDER BY pv.created_at, pv.id, tc.name, t.name
        LIMIT $5 OFFSET $6`,
      [from, to, departments, patientId, limit, offset]
    );
    return rows;
  }

  /** Every line in the range, for a print or an export (capped by the caller's range). */
  async findAll({ from, to, departments = null, patientId = null }) {
    const { rows } = await db.query(
      `SELECT ${LOGBOOK_COLUMNS}
         ${LOGBOOK_FROM}
        ORDER BY pv.created_at, pv.id, tc.name, t.name`,
      [from, to, departments, patientId]
    );
    return rows;
  }
}

module.exports = new LogbookRepository();

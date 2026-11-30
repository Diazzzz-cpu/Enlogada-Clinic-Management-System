const db = require('../config/database');
const { hmoEffectiveStatus } = require('../constants/hmoEffectiveStatus');

/**
 * One adult per patient account. [1.187.0] The queries behind the daily job and the one-time
 * transition (services/adultAccountService.js). "Adult" here is the SQL form of
 * accountHolder.isAdult: 18 or over on CURRENT_DATE (the clinic's date; the connection's zone is
 * pinned). Whoever acts on a row asks the pure rule again first.
 */
const ADULT = (p) => `${p}.birthdate <= (CURRENT_DATE - INTERVAL '18 years')::date`;
const NOT_OWNER = (p) => `${p}.account_relationship IS DISTINCT FROM 'self'
  AND ${p}.account_consent_basis IS DISTINCT FROM 'responsible_for_patient'`;
/** A name compared as a person reads it: case and spacing ignored. */
const NAME = (first, last) => `LOWER(REGEXP_REPLACE(BTRIM(${first} || ' ' || ${last}), '\\s+', ' ', 'g'))`;

class AdultAccountRepository {
  /**
   * Adult profiles that are plainly the account holder's own: the only adult on the account carrying
   * the account's name, on an account with no owner yet. `apply` marks them 'self'.
   */
  async ownersByName({ apply = false } = {}) {
    const candidates = `
      SELECT p.id, p.user_id, u.email, p.first_name, p.last_name
        FROM patients p JOIN users u ON u.id = p.user_id
       WHERE p.account_relationship IS NULL AND p.archived_at IS NULL AND ${ADULT('p')}
         AND ${NAME('p.first_name', 'p.last_name')} = ${NAME('u.first_name', 'u.last_name')}
         AND NOT EXISTS (SELECT 1 FROM patients s WHERE s.user_id = p.user_id AND s.account_relationship = 'self')
         AND (SELECT COUNT(*) FROM patients o WHERE o.user_id = p.user_id AND o.archived_at IS NULL AND ${ADULT('o')}
                AND ${NAME('o.first_name', 'o.last_name')} = ${NAME('u.first_name', 'u.last_name')}) = 1`;
    if (!apply) return (await db.query(candidates)).rows;
    const { rows } = await db.query(
      `UPDATE patients SET account_relationship = 'self', updated_at = CURRENT_TIMESTAMP
        WHERE id IN (SELECT id FROM (${candidates}) c)
        RETURNING id, user_id, first_name, last_name`
    );
    return rows;
  }

  /** Accounts holding profiles and no owner's own profile. */
  async accountsWithoutOwner() {
    const { rows } = await db.query(
      `SELECT u.id, u.email, u.first_name, u.last_name,
              COUNT(p.*)::int AS profiles,
              COUNT(p.*) FILTER (WHERE ${ADULT('p')})::int AS adults
         FROM users u JOIN patients p ON p.user_id = u.id AND p.archived_at IS NULL
        GROUP BY u.id
       HAVING BOOL_AND(p.account_relationship IS DISTINCT FROM 'self')
        ORDER BY u.email`
    );
    return rows;
  }

  /**
   * Adults on an account that are not its owner (and not held as a patient who cannot decide), each
   * with what is still open for them: bookings to come, money owed, HMO decisions owed.
   */
  async adultDependents() {
    const { rows } = await db.query(
      `SELECT p.id, p.user_id, p.first_name, p.last_name, TO_CHAR(p.birthdate, 'YYYY-MM-DD') AS birthdate,
              p.email AS record_email, TO_CHAR(p.adult_unlink_due_on, 'YYYY-MM-DD') AS due_on, p.adult_notice_sent_at,
              u.email AS account_email, u.first_name AS account_first_name, u.last_name AS account_last_name,
              (SELECT COUNT(*)::int FROM appointments a JOIN patient_visits pv ON pv.id = a.patient_visit_id
                WHERE pv.patient_id = p.id AND a.status IN ('Pending', 'Confirmed') AND a.scheduled_date >= CURRENT_DATE
                  AND (a.held_until IS NULL OR a.held_until > CURRENT_TIMESTAMP)) AS open_bookings,
              (SELECT COALESCE(SUM(vt.price_at_time), 0) FROM visit_tests vt JOIN patient_visits pv ON pv.id = vt.patient_visit_id
                WHERE pv.patient_id = p.id AND pv.status IN ('Pending', 'Processing') AND vt.status <> 'Cancelled'
                  AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.patient_visit_id = pv.id
                                   AND pay.payment_status = 'Paid')) AS unpaid_total,
              (SELECT COUNT(*)::int FROM hmo_request_tests hrt
                 JOIN visit_tests vt ON vt.id = hrt.visit_test_id
                 JOIN patient_visits pv ON pv.id = vt.patient_visit_id
                 JOIN hmo_requests hr ON hr.id = hrt.hmo_request_id
                WHERE pv.patient_id = p.id AND ${hmoEffectiveStatus('hr', 'hrt')} = 'Pending') AS hmo_pending
         FROM patients p JOIN users u ON u.id = p.user_id
        WHERE p.archived_at IS NULL AND ${ADULT('p')} AND ${NOT_OWNER('p')}
        ORDER BY u.email, p.last_name, p.first_name`
    );
    return rows;
  }

  /** Someone turning 18 on or after the rule began: taken out on their 18th birthday. */
  async scheduleNewAdults(ruleSince) {
    const { rows } = await db.query(
      `UPDATE patients p SET adult_unlink_due_on = (p.birthdate + INTERVAL '18 years')::date, updated_at = CURRENT_TIMESTAMP
        WHERE p.user_id IS NOT NULL AND p.archived_at IS NULL AND p.adult_unlink_due_on IS NULL
          AND ${ADULT('p')} AND ${NOT_OWNER('p')}
          AND (p.birthdate + INTERVAL '18 years')::date >= $1::date
        RETURNING p.id`,
      [ruleSince]
    );
    return rows;
  }

  /** The notice for one already there: removed on `dueOn`. */
  async setNotice(patientId, dueOn) {
    await db.query(
      `UPDATE patients SET adult_unlink_due_on = $2::date, adult_notice_sent_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [patientId, dueOn]
    );
  }

  /**
   * [1.203.0] Records on an account turning 18 within `days` days (not today), not told yet: the account is
   * emailed once, with no name. The account's own profile is never one of them.
   */
  async comingAdults(days = 30) {
    const { rows } = await db.query(
      `SELECT p.id, TO_CHAR((p.birthdate + INTERVAL '18 years')::date, 'YYYY-MM-DD') AS turns_18_on,
              u.email AS account_email, u.first_name AS account_first_name
         FROM patients p JOIN users u ON u.id = p.user_id
        WHERE p.archived_at IS NULL AND p.adult_soon_notice_sent_at IS NULL
          AND (p.account_relationship IS DISTINCT FROM 'self')
          AND (p.birthdate + INTERVAL '18 years')::date > CURRENT_DATE
          AND (p.birthdate + INTERVAL '18 years')::date <= CURRENT_DATE + $1::int
        ORDER BY p.birthdate, p.id`,
      [days]
    );
    return rows;
  }

  /** [1.203.0] Claims the 30-day notice for one record, so two servers send it once. */
  async claimSoonNotice(patientId) {
    const { rowCount } = await db.query(
      `UPDATE patients SET adult_soon_notice_sent_at = CURRENT_TIMESTAMP WHERE id = $1 AND adult_soon_notice_sent_at IS NULL`,
      [patientId]
    );
    return rowCount === 1;
  }

  /** Gives a claim back when the send failed, so the next sweep tries again. */
  async releaseSoonNotice(patientId) {
    await db.query('UPDATE patients SET adult_soon_notice_sent_at = NULL WHERE id = $1', [patientId]);
  }

  /** Due now, still on an account. */
  async dueUnlinks() {
    const { rows } = await db.query(
      `SELECT p.*, TO_CHAR(p.birthdate, 'YYYY-MM-DD') AS birthdate_ymd,
              u.email AS account_email, u.first_name AS account_first_name
         FROM patients p JOIN users u ON u.id = p.user_id
        WHERE p.adult_unlink_due_on <= CURRENT_DATE AND p.archived_at IS NULL
        ORDER BY p.adult_unlink_due_on, p.id`
    );
    return rows;
  }
}

module.exports = new AdultAccountRepository();

const db = require('../config/database');

/**
 * All SQL for manual proof-of-payment claims. See migrations.md [1.48.0].
 *
 * A submission is EVIDENCE, not money. `payments` remains the only table any peso figure is
 * aggregated from — see the migration's header for why this is deliberately not a payment row
 * with an 'Unverified' status.
 */
class PaymentSubmissionRepository {
  async create({ patientVisitId, paymentMethodId, referenceNumber, amountClaimed, submittedBy, proof }) {
    const result = await db.query(
      `INSERT INTO payment_submissions
         (patient_visit_id, payment_method_id, reference_number, amount_claimed, submitted_by,
          proof_file_path, proof_original_name, proof_mime_type, proof_size_bytes, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Pending')
       RETURNING *`,
      [patientVisitId, paymentMethodId || null, referenceNumber, amountClaimed, submittedBy || null,
        proof?.filePath || null, proof?.originalName || null, proof?.mimeType || null,
        proof?.sizeBytes || null]
    );
    return result.rows[0];
  }

  async findById(id) {
    const result = await db.query('SELECT * FROM payment_submissions WHERE id = $1', [id]);
    return result.rows[0];
  }

  /**
   * What the visit owes, on the same basis the patient was shown it (`appointmentRepository`
   * `amount_due`) and the cashier's queue shows beside the claim (`findPending`). [1.105.0]
   */
  async findAmountDue(patientVisitId) {
    const result = await db.query(
      `SELECT COALESCE(SUM(price_at_time), 0) AS amount_due
         FROM visit_tests
        WHERE patient_visit_id = $1`,
      [patientVisitId]
    );
    return Number(result.rows[0].amount_due);
  }

  /**
   * A submission with everything needed to write to the patient about it.
   *
   * The address comes from the account that OWNS the patient profile, not from `submitted_by` —
   * reception can file a claim on a patient's behalf, and mailing the receptionist that their
   * payment was rejected helps nobody.
   */
  async findByIdWithContact(id) {
    const result = await db.query(
      `SELECT ps.*, pm.label AS method_label, pm.kind AS method_kind,
              p.first_name, p.last_name,
              u.email AS patient_email,
              a.appointment_reference
         FROM payment_submissions ps
         JOIN patient_visits pv ON pv.id = ps.patient_visit_id
         JOIN patients p        ON p.id = pv.patient_id
         LEFT JOIN users u      ON u.id = p.user_id
         LEFT JOIN payment_methods pm ON pm.id = ps.payment_method_id
         LEFT JOIN appointments a     ON a.patient_visit_id = pv.id
        WHERE ps.id = $1`,
      [id]
    );
    return result.rows[0];
  }

  /**
   * The PAYMENT LOCK on a visit, or null. [1.175.0] Derived, never stored: a cashier has confirmed a
   * Short transfer on it (reviewed_by) and it has no paid receipt. Only a cashier's confirmation
   * locks; a patient's upload or the screenshot reader never does. (`visitRepository.lockVisit` is a
   * row lock, and something else.)
   *
   * @returns {Promise<{received: number, transfers: number}|null>}
   */
  async findPaymentLock(patientVisitId) {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM(ps.amount_claimed) FILTER (WHERE ps.status = 'Short' AND ps.reviewed_by IS NOT NULL), 0) AS received,
              COUNT(*) FILTER (WHERE ps.status <> 'Rejected')::int AS transfers,
              BOOL_OR(ps.status = 'Short' AND ps.reviewed_by IS NOT NULL) AS locked
         FROM payment_submissions ps
        WHERE ps.patient_visit_id = $1
          AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.patient_visit_id = $1 AND pay.payment_status = 'Paid')`,
      [patientVisitId]
    );
    const row = rows[0];
    return row?.locked ? { received: Number(row.received), transfers: row.transfers } : null;
  }

  /** The live claim on a visit, if there is one. At most one by uq_paysub_one_live_per_visit. */
  async findPendingForVisit(patientVisitId) {
    const result = await db.query(
      `SELECT * FROM payment_submissions WHERE patient_visit_id = $1 AND status = 'Pending'`,
      [patientVisitId]
    );
    return result.rows[0];
  }

  /** Everything a patient has claimed for one visit, newest first, so they can see a rejection. */
  async findAllForVisit(patientVisitId) {
    const result = await db.query(
      `SELECT ps.*, pm.label AS method_label, pm.kind AS method_kind
         FROM payment_submissions ps
         LEFT JOIN payment_methods pm ON pm.id = ps.payment_method_id
        WHERE ps.patient_visit_id = $1
        -- id breaks a tie: a patient's two transfers [1.175.0] are written in one transaction.
        ORDER BY ps.submitted_at DESC, ps.id DESC`,
      [patientVisitId]
    );
    return result.rows;
  }

  /**
   * The cashier's review queue — everything awaiting a decision, oldest first.
   *
   * Oldest first because it is a queue: the patient who has been waiting longest for their booking
   * pass is the one to deal with next. Carries enough patient and visit context that the cashier
   * does not have to open another screen to decide.
   */
  async findPending() {
    const result = await db.query(
      `SELECT ps.id, ps.patient_visit_id, ps.reference_number, ps.amount_claimed,
              ps.submitted_at, ps.status,
              (ps.proof_file_path IS NOT NULL) AS has_proof,
              -- What the visit actually owes, so the cashier can compare it with what the patient
              -- says they sent WITHOUT opening another screen.
              --
              -- This matters more than it looks. Approval bills the visit's real total, not the
              -- claimed figure — so approving a screenshot that says 50 on a 1450 visit records
              -- 1450 as received and the clinic is short 1400 with nothing on screen to say so.
              -- The cashier is the control, and a control needs both numbers side by side.
              (SELECT COALESCE(SUM(vt.price_at_time), 0)
                 FROM visit_tests vt
                WHERE vt.patient_visit_id = pv.id) AS amount_due,
              -- Has this reference been seen before? [1.63.0]
              --
              -- A reference number is the clinic's only handle on a transfer that happened inside
              -- GCash or a bank — money it can see the evidence of but not the ledger for. The
              -- same screenshot arriving twice, on two visits, is indistinguishable from two
              -- genuine payments unless somebody checks, and checking meant reading a number off
              -- an image and searching for it.
              --
              -- Counted here rather than fetched per row: the cashier's queue is the ONE screen
              -- where this matters, and a second request per submission to answer it would be an
              -- N+1 on a screen that polls.
              --
              -- Both tables, and the union is the point: a duplicate may be another pending claim
              -- OR a receipt already settled at the counter. Checking only submissions would miss
              -- the case that actually costs money.
              (
                SELECT COUNT(*)
                  FROM payment_submissions other
                 WHERE other.id <> ps.id
                   AND UPPER(TRIM(other.reference_number)) = UPPER(TRIM(ps.reference_number))
              ) + (
                SELECT COUNT(*)
                  FROM payments pay
                 WHERE pay.reference_number IS NOT NULL
                   AND UPPER(TRIM(pay.reference_number)) = UPPER(TRIM(ps.reference_number))
              ) AS duplicate_count,
              pm.label AS method_label, pm.kind AS method_kind,
              -- [1.175.0] Whose: the queue groups one patient's payments under one row.
              pv.patient_id, p.first_name, p.last_name,
              pv.queue_number, pv.visit_type,
              a.appointment_reference, a.scheduled_date, a.scheduled_time,
              -- When the appointment starts, and how long until then. [1.146.0] A booking's time
              -- to pay ends at its start, so a proof checked after it can only be turned down:
              -- the queue puts the soonest first and the screen counts down to each.
              (a.scheduled_date + a.scheduled_time) AS starts_at,
              FLOOR(EXTRACT(EPOCH FROM ((a.scheduled_date + a.scheduled_time) - CURRENT_TIMESTAMP)) / 60)::int AS minutes_to_start,
              -- The discount on the bill, so "Visit owes" is what approving records. [1.146.0]
              dt.name AS discount_name, dt.percentage AS discount_percentage,
              dt.is_statutory AS discount_is_statutory, pv.discount_id_number,
              -- Declared by the patient with a photo of the ID, not yet checked. [1.146.0]
              (pv.discount_id_file_path IS NOT NULL AND pv.discount_granted_by IS NULL) AS discount_declared
         FROM payment_submissions ps
         JOIN patient_visits pv ON pv.id = ps.patient_visit_id
         JOIN patients p        ON p.id = pv.patient_id
         LEFT JOIN payment_methods pm ON pm.id = ps.payment_method_id
         LEFT JOIN appointments a     ON a.patient_visit_id = pv.id
         LEFT JOIN discount_types dt  ON dt.id = pv.discount_type_id
        WHERE ps.status = 'Pending'
        ORDER BY (a.scheduled_date + a.scheduled_time) ASC NULLS LAST, ps.submitted_at ASC`
    );
    return result.rows;
  }

  /**
   * Decisions already made, newest first.
   *
   * A settled submission left the system entirely — verified or rejected, it dropped out of the
   * only screen that showed it. So a cashier asked "did we take that GCash payment yesterday?"
   * had nowhere to look, and could not re-open the screenshot behind a decision somebody else
   * made. The receipt exists in Transaction History, but the EVIDENCE for it did not.
   *
   * Bounded rather than paged: this answers "what happened recently", and anything older is a
   * question for the transaction history, which is built for it.
   */
  async findRecentlyReviewed(limit = 20) {
    const result = await db.query(
      `SELECT ps.id, ps.patient_visit_id, ps.reference_number, ps.amount_claimed,
              ps.status, ps.reviewed_at, ps.review_note, ps.payment_id, pay.amount AS payment_amount,
              (ps.proof_file_path IS NOT NULL) AS has_proof,
              pm.label AS method_label, pm.kind AS method_kind,
              p.first_name, p.last_name,
              pay.receipt_number,
              reviewer.first_name AS reviewed_by_first_name,
              reviewer.last_name  AS reviewed_by_last_name
         FROM payment_submissions ps
         JOIN patient_visits pv ON pv.id = ps.patient_visit_id
         JOIN patients p        ON p.id = pv.patient_id
         LEFT JOIN payment_methods pm ON pm.id = ps.payment_method_id
         LEFT JOIN payments pay       ON pay.id = ps.payment_id
         LEFT JOIN users reviewer     ON reviewer.id = ps.reviewed_by
        -- [1.175.0] Decided by a cashier: a patient's first transfer, sent Short with its top-up, is
        -- not a decision until a cashier confirms it.
        WHERE ps.status <> 'Pending' AND ps.reviewed_at IS NOT NULL
        ORDER BY ps.reviewed_at DESC NULLS LAST
        LIMIT $1`,
      [limit]
    );
    return result.rows;
  }

  /**
   * Settle a claim.
   *
   * `WHERE status = 'Pending'` is the concurrency guard, not decoration: two cashiers opening the
   * queue together would otherwise both approve the same claim, and the second approval would try
   * to take the money twice. The second UPDATE matches nothing and the caller sees no row back.
   */
  async settle(id, { status, reviewedBy, reviewNote, paymentId }) {
    const result = await db.query(
      `UPDATE payment_submissions
          SET status = $2, reviewed_by = $3, reviewed_at = CURRENT_TIMESTAMP,
              review_note = $4, payment_id = $5
        WHERE id = $1 AND status = 'Pending'
      RETURNING *`,
      [id, status, reviewedBy, reviewNote || null, paymentId || null]
    );
    return result.rows[0];
  }

  /**
   * [1.175.0] The transfers on one visit that still count: every row but a rejected one, oldest
   * first (the first transfer decides the account a top-up goes to). Read inside the visit's lock.
   */
  async findTransfersForVisit(patientVisitId) {
    const result = await db.query(
      `SELECT ps.*, pm.label AS method_label, pm.kind AS method_kind, pm.is_active AS method_active,
              (ps.proof_file_path IS NOT NULL) AS has_proof
         FROM payment_submissions ps
         LEFT JOIN payment_methods pm ON pm.id = ps.payment_method_id
        WHERE ps.patient_visit_id = $1 AND ps.status <> 'Rejected'
        ORDER BY ps.submitted_at ASC, ps.id ASC`,
      [patientVisitId]
    );
    return result.rows;
  }

  /**
   * Writes a transfer that is not a plain Pending proof: the first of a patient's two transfers
   * ('Short', not yet confirmed). [1.175.0] Same columns as `create`.
   */
  async createWithStatus(status, fields) {
    const { patientVisitId, paymentMethodId, referenceNumber, amountClaimed, submittedBy, proof } = fields;
    const result = await db.query(
      `INSERT INTO payment_submissions
         (patient_visit_id, payment_method_id, reference_number, amount_claimed, submitted_by,
          proof_file_path, proof_original_name, proof_mime_type, proof_size_bytes, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [patientVisitId, paymentMethodId || null, referenceNumber, amountClaimed, submittedBy || null,
        proof?.filePath || null, proof?.originalName || null, proof?.mimeType || null,
        proof?.sizeBytes || null, status]
    );
    return result.rows[0];
  }

  /**
   * A cashier's decision on one transfer, with the amount they CONFIRMED. [1.175.0] Guarded on the
   * status it was read in (`from`), so two cashiers cannot both decide it.
   */
  async confirmTransfer(id, { from, to, amount, reviewedBy, paymentId = null, keepReviewer = false }) {
    const result = await db.query(
      `UPDATE payment_submissions
          SET status = $3,
              amount_claimed = COALESCE($4::numeric, amount_claimed),
              reviewed_by = CASE WHEN $7::boolean AND reviewed_by IS NOT NULL THEN reviewed_by ELSE $5 END,
              reviewed_at = CASE WHEN $7::boolean AND reviewed_at IS NOT NULL THEN reviewed_at ELSE CURRENT_TIMESTAMP END,
              payment_id = $6
        WHERE id = $1 AND status = $2
      RETURNING *`,
      [id, from, to, amount ?? null, reviewedBy, paymentId, keepReviewer]
    );
    return result.rows[0];
  }

  /**
   * Undo short: a confirmed Short row goes back to Pending, unreviewed. [1.175.0] Any Short row the
   * same cashier confirmed in the same decision (the patient's first transfer, sent with it) goes
   * back to unconfirmed with it, so the undo is a true undo.
   */
  async reopenShort(id) {
    const { rows } = await db.query(
      `WITH target AS (
         SELECT id, patient_visit_id, reviewed_by, reviewed_at FROM payment_submissions
          WHERE id = $1 AND status = 'Short' AND reviewed_by IS NOT NULL
       ), siblings AS (
         UPDATE payment_submissions s
            SET reviewed_by = NULL, reviewed_at = NULL
           FROM target t
          WHERE s.patient_visit_id = t.patient_visit_id AND s.id <> t.id AND s.status = 'Short'
            AND s.reviewed_by = t.reviewed_by AND s.reviewed_at = t.reviewed_at
          RETURNING s.id
       )
       UPDATE payment_submissions s
          SET status = 'Pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL
         FROM target t
        WHERE s.id = t.id
       RETURNING s.*, (SELECT COUNT(*) FROM siblings)::int AS reopened_siblings`,
      [id]
    );
    return rows[0];
  }

  /** The patient's first transfer, sent Short with a top-up, turned down with it. [1.175.0] */
  async rejectUnconfirmedShort(patientVisitId, { reviewedBy, reviewNote }) {
    const { rows } = await db.query(
      `UPDATE payment_submissions
          SET status = 'Rejected', reviewed_by = $2, reviewed_at = CURRENT_TIMESTAMP, review_note = $3
        WHERE patient_visit_id = $1 AND status = 'Short' AND reviewed_by IS NULL
      RETURNING *`,
      [patientVisitId, reviewedBy, reviewNote]
    );
    return rows;
  }

  /**
   * Visits with part of their bill confirmed and the rest owed: Online Payments' "Balance owed". [1.175.0]
   * A confirmed Short row and no paid receipt. The figures owed are worked out by the service from
   * the bill; this is who, when, and what was received.
   */
  async findBalanceOwed() {
    const { rows } = await db.query(
      `SELECT pv.id AS patient_visit_id, p.first_name, p.last_name, pv.queue_number,
              a.appointment_reference, a.scheduled_date, a.scheduled_time,
              (a.scheduled_date + a.scheduled_time) < CURRENT_TIMESTAMP AS time_passed,
              COUNT(ps.id) FILTER (WHERE ps.status <> 'Rejected')::int AS transfers,
              COALESCE(SUM(ps.amount_claimed) FILTER (WHERE ps.status = 'Short' AND ps.reviewed_by IS NOT NULL), 0) AS received,
              BOOL_OR(ps.status = 'Pending') AS topup_waiting,
              JSON_AGG(JSON_BUILD_OBJECT('id', ps.id, 'reference', ps.reference_number, 'amount', ps.amount_claimed,
                         'status', ps.status, 'confirmed', ps.reviewed_by IS NOT NULL, 'submitted_at', ps.submitted_at,
                         'has_proof', ps.proof_file_path IS NOT NULL, 'method', COALESCE(pm.label, pm.kind))
                       ORDER BY ps.submitted_at, ps.id) FILTER (WHERE ps.status <> 'Rejected') AS transfer_rows
         FROM patient_visits pv
         JOIN patients p ON p.id = pv.patient_id
         JOIN payment_submissions ps ON ps.patient_visit_id = pv.id
         LEFT JOIN payment_methods pm ON pm.id = ps.payment_method_id
         LEFT JOIN appointments a ON a.patient_visit_id = pv.id
        WHERE EXISTS (SELECT 1 FROM payment_submissions s
                       WHERE s.patient_visit_id = pv.id AND s.status = 'Short' AND s.reviewed_by IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM payments pay WHERE pay.patient_visit_id = pv.id AND pay.payment_status = 'Paid')
        GROUP BY pv.id, p.first_name, p.last_name, pv.queue_number, a.appointment_reference, a.scheduled_date, a.scheduled_time
        ORDER BY (a.scheduled_date + a.scheduled_time) ASC NULLS LAST, pv.id`
    );
    return rows;
  }

  /**
   * Paid receipts that took more than the bill, and how much: the confirmed total of the transfers
   * behind each receipt less what it recorded. [1.175.0] Only a receipt whose verification wrote a
   * `payment.overpaid` line counts, so a verified proof from before this release is never read as
   * overpaid; `returned` says whether a `payment.overpayment_returned` line followed it.
   *
   * @param {{paymentId?: number, open?: boolean}} [filter]  one receipt, or only those still to return
   */
  async findOverpayments({ paymentId = null, open = false } = {}) {
    const { rows } = await db.query(
      `SELECT pay.id AS payment_id, pay.receipt_number, pay.amount AS recorded, pay.patient_visit_id,
              pay.payment_method,
              (SELECT SUM(ps.amount_claimed) FROM payment_submissions ps
                WHERE ps.payment_id = pay.id AND ps.status = 'Verified') AS received,
              p.first_name, p.last_name,
              a.appointment_reference, a.scheduled_date, a.scheduled_time,
              (a.scheduled_date = CURRENT_DATE) AS appointment_today,
              ret.created_at AS returned_at, ret.actor_name AS returned_by
         FROM payments pay
         JOIN audit_log o ON o.entity_type = 'payment' AND o.entity_id = pay.id AND o.action = 'payment.overpaid'
         JOIN patient_visits pv ON pv.id = pay.patient_visit_id
         JOIN patients p ON p.id = pv.patient_id
         LEFT JOIN appointments a ON a.patient_visit_id = pv.id
         LEFT JOIN LATERAL (
           SELECT r.created_at, r.actor_name FROM audit_log r
            WHERE r.entity_type = 'payment' AND r.entity_id = pay.id AND r.action = 'payment.overpayment_returned'
            ORDER BY r.created_at LIMIT 1
         ) ret ON TRUE
        WHERE pay.payment_status = 'Paid'
          AND ($1::int IS NULL OR pay.id = $1)
          AND (NOT $2::boolean OR ret.created_at IS NULL)
        ORDER BY (a.scheduled_date + a.scheduled_time) ASC NULLS LAST, pay.id`,
      [paymentId, open]
    );
    return rows;
  }

  /**
   * Has this reference number been seen before, in either table? [1.62.0]
   *
   * A reference number is the clinic's only handle on a transfer that happened inside GCash or a
   * bank — money it can see the evidence of but not the ledger for. The same screenshot arriving
   * twice, on two visits, is indistinguishable from two genuine payments unless somebody checks.
   *
   * BOTH tables, and the union is the point:
   *
   *   payment_submissions   a claim already queued, already verified, or already rejected
   *   payments              a receipt a cashier settled at the counter, reference typed in by hand
   *
   * Searching only submissions would miss the case that actually costs money — a patient whose
   * transfer was already accepted at the desk submitting it again online.
   *
   * A REJECTED submission still counts as a match and is reported as such. The caller decides what
   * to do about it: re-submitting a reference the clinic previously turned down is a legitimate
   * thing to do after a correction, and silently hiding it would leave the cashier deciding the
   * same evidence twice with no idea they had seen it before. What the answer must not do is
   * DECIDE — it is shown to a person.
   *
   * Trimmed and upper-cased on both sides: a reference read off a screenshot arrives with the
   * casing and spacing OCR happened to produce, and 'GC1234' typed by a cashier must match
   * 'gc1234 ' read from an image.
   */
  async findByReferenceNumber(referenceNumber) {
    const result = await db.query(
      `SELECT source, id, status, amount, reference_number, occurred_at, patient_visit_id
         FROM (
           SELECT 'submission'      AS source,
                  ps.id,
                  ps.status,
                  ps.amount_claimed AS amount,
                  ps.reference_number,
                  ps.submitted_at   AS occurred_at,
                  ps.patient_visit_id
             FROM payment_submissions ps
            WHERE UPPER(TRIM(ps.reference_number)) = UPPER(TRIM($1))
           UNION ALL
           SELECT 'payment'         AS source,
                  pay.id,
                  pay.payment_status AS status,
                  pay.amount,
                  pay.reference_number,
                  pay.paid_at        AS occurred_at,
                  pay.patient_visit_id
             FROM payments pay
            WHERE pay.reference_number IS NOT NULL
              AND UPPER(TRIM(pay.reference_number)) = UPPER(TRIM($1))
         ) matches
        -- The most recent match is the one a person needs to see first; an older duplicate of the
        -- same reference adds nothing to the decision.
        ORDER BY occurred_at DESC
        LIMIT 1`,
      [referenceNumber]
    );
    return result.rows[0] || null;
  }
}

module.exports = new PaymentSubmissionRepository();

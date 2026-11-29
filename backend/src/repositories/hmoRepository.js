const db = require('../config/database');
const { hmoEffectiveStatus } = require('../constants/hmoEffectiveStatus');

class HmoRepository {
  // UI/UX Modernization Phase 12: previously a caller-supplied approvalCode auto-approved the
  // request in this same call (status/approved_date set from the code's mere presence) — the
  // create step is Reception logging what the patient's HMO card/LOA shows, not an actual
  // verification, so a request always starts Pending regardless of whether a code was typed.
  // approval_code is still stored (Admin sees exactly what was submitted when reviewing), it just
  // no longer self-approves. Only hmoRepository.approveRequest (Admin/SuperAdmin-only route, see
  // hmoRoutes.js) can move a request to Approved. That matters more now that Clients can file
  // their own requests from the booking flow: a client states a claim, staff still grant it.
  //
  // The request and its linked tests are written together. Previously the parent row was
  // inserted first and each link appended in a loop from the service, so a failure partway
  // through left an orphaned hmo_requests row carrying a partial test set — visible to Admin on
  // the Service Requests screen as a claim covering fewer tests than the patient actually asked
  // for, which is a billing error rather than a cosmetic one.
  //
  // Atomicity is the caller's: hmoService wraps this in db.withTransaction, which joins the
  // booking transaction when there is one and opens its own when there is not. This method holds
  // no connection of its own, per the note in CLAUDE.md — a self-managed client inside an ambient
  // transaction is a second, independently-committing transaction, and with a bounded pool it
  // deadlocks once every connection is held by a transaction waiting for another connection.
  async createRequestWithTests({ hmoProviderId, approvalCode = null, memberNumber = null, visitTestIds, card = null }) {
    // card is either an uploaded image or a staff attestation; chk_hmo_request_card_evidence
    // requires one of them, so a caller that supplies neither is refused by the database.
    const requestResult = await db.query(
      `INSERT INTO hmo_requests (
         hmo_provider_id, approval_code, member_number, status,
         card_file_path, card_original_name, card_mime_type, card_size_bytes, card_uploaded_at,
         card_verified_by, card_verified_at
       )
       VALUES ($1, $2, $3, 'Pending', $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        hmoProviderId,
        approvalCode,
        memberNumber,
        card?.filePath ?? null,
        card?.originalName ?? null,
        card?.mimeType ?? null,
        card?.sizeBytes ?? null,
        card?.filePath ? new Date() : null,
        card?.verifiedBy ?? null,
        card?.verifiedBy ? new Date() : null
      ]
    );
    const request = requestResult.rows[0];

    const testsResult = await db.query(
      `INSERT INTO hmo_request_tests (hmo_request_id, visit_test_id)
       SELECT $1, unnest($2::int[])
       RETURNING *`,
      [request.id, visitTestIds]
    );

    return { ...request, tests: testsResult.rows };
  }

  // Resolves a set of visit_test ids to the user account that owns each one, for the ownership
  // check in hmoService. Returns one row per id that actually exists, so a caller can detect
  // unknown ids by what is missing from the result. patients.user_id is nullable — a walk-in
  // registered at the front desk has no web account — so the comparison is deliberately left to
  // the caller in JS rather than filtered in SQL, where NULL would compare as UNKNOWN and drop
  // the row silently instead of denying it.
  async findOwnershipInfoByVisitTestIds(visitTestIds) {
    const queryText = `
      SELECT vt.id AS visit_test_id,
             pv.id AS visit_id,
             p.user_id AS patient_user_id,
             -- [1.187.0] For one adult per account.
             p.id AS patient_id, p.first_name, p.last_name, p.birthdate, p.account_relationship, p.account_consent_basis
      FROM visit_tests vt
      JOIN patient_visits pv ON vt.patient_visit_id = pv.id
      JOIN patients p ON pv.patient_id = p.id
      WHERE vt.id = ANY($1::int[])
    `;
    const result = await db.query(queryText, [visitTestIds]);
    return result.rows;
  }

  // The single visit a set of visit_tests belongs to, or null.
  //
  // Safe to treat as single because hmoService already refuses a claim spanning more than one
  // visit — this is the read that the referral rule then hangs off, and it returns the lowest id
  // so a legacy multi-visit row resolves deterministically rather than at the planner's whim.
  async findVisitIdByVisitTestIds(visitTestIds) {
    const queryText = `
      SELECT MIN(vt.patient_visit_id)::int AS visit_id
      FROM visit_tests vt
      WHERE vt.id = ANY($1::int[])
    `;
    const result = await db.query(queryText, [visitTestIds]);
    return result.rows[0]?.visit_id ?? null;
  }

  // Everything the card route needs in one read: the file metadata, plus the accounts that own
  // the patients the claim was filed for, so ownership can be checked without a second query.
  //
  // Every owner, not one of them. A claim covers a single visit and therefore a single patient —
  // hmoService enforces that — but rows predating the rule can span two, and an aggregate that
  // picks one owner out of several (MIN) hands the card to whichever of them happens to sort
  // first. Returning the set lets the caller insist on exactly one owner and refuse anything else.
  //
  // patients.user_id is nullable (a walk-in has no web account) and ARRAY_REMOVE drops those, so
  // a claim filed for a deskside patient comes back with no owner at all — which denies a Client,
  // correctly, instead of matching NULL against something.
  async findCardByRequestId(id) {
    const queryText = `
      SELECT hr.id,
             hr.card_file_path, hr.card_original_name, hr.card_mime_type, hr.card_purged_at,
             ARRAY_REMOVE(ARRAY_AGG(DISTINCT p.user_id), NULL) AS patient_user_ids
      FROM hmo_requests hr
      LEFT JOIN hmo_request_tests hrt ON hrt.hmo_request_id = hr.id
      LEFT JOIN visit_tests vt ON hrt.visit_test_id = vt.id
      LEFT JOIN patient_visits pv ON vt.patient_visit_id = pv.id
      LEFT JOIN patients p ON pv.patient_id = p.id
      WHERE hr.id = $1
      GROUP BY hr.id
    `;
    const result = await db.query(queryText, [id]);
    return result.rows[0];
  }

  // The referring physician is reached through the claim's tests, since hmo_requests has no
  // patient_visit_id of its own. Admin reviewing a claim needs it on screen: it is the doctor the
  // LOA is issued against, and a claim that cannot name one is the thing the HMO will send back.
  // MIN for the same reason as findCardByRequestId — one visit per claim by rule, deterministic
  // for the legacy rows that predate it.
  async findRequestById(id) {
    const queryText = `
      SELECT hr.*, hp.name as provider_name,
             MIN(pv.referring_physician) AS referring_physician,
             MIN(pv.referring_physician_prc) AS referring_physician_prc,
             -- Who the claim is for and which visit it bills against. Needed by the handoff
             -- notification [1.28.0]: "Maria Santos — MediCard approved" is actionable at the
             -- cashier's counter, where "HMO request #482 approved" is a lookup they have to go
             -- and do. MIN() because the GROUP BY is over one claim whose tests all belong to the
             -- same visit; it picks the only value there is.
             MIN(pv.id) AS patient_visit_id,
             MIN(p.first_name) AS patient_first_name,
             MIN(p.last_name) AS patient_last_name,
             MIN(d.first_name) AS decided_by_first_name,
             MIN(d.last_name) AS decided_by_last_name,
             -- Whether the visit carries the doctor's signed request [1.106.0], which the review
             -- then fetches from GET /visits/:id/doctor-request. A flag, not the path.
             BOOL_OR(pv.doctor_request_file_path IS NOT NULL) AS has_doctor_request
      FROM hmo_requests hr
      JOIN hmo_providers hp ON hr.hmo_provider_id = hp.id
      LEFT JOIN hmo_request_tests hrt ON hrt.hmo_request_id = hr.id
      LEFT JOIN visit_tests vt ON hrt.visit_test_id = vt.id
      LEFT JOIN patient_visits pv ON vt.patient_visit_id = pv.id
      LEFT JOIN patients p ON p.id = pv.patient_id
      LEFT JOIN users d ON d.id = hr.decided_by
      WHERE hr.id = $1
      GROUP BY hr.id, hp.name
    `;
    const result = await db.query(queryText, [id]);
    return result.rows[0];
  }

  async approveRequest(id, { approvalCode, decidedBy = null }) {
    const queryText = `
      UPDATE hmo_requests
      SET status = 'Approved', approval_code = $1, approved_date = CURRENT_TIMESTAMP,
          decided_by = $2, decision_reason = NULL, updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING *
    `;
    const result = await db.query(queryText, [approvalCode, decidedBy, id]);
    return result.rows[0];
  }

  /**
   * Turn a whole claim down. [1.28.0]
   *
   * `chk_hmo_status` has allowed 'Rejected' since [1.0.0] and nothing could set it, so a claim
   * the provider refused stayed Pending forever — sitting at the top of a worklist that filters
   * on exactly that, being reopened by every coordinator who scans it.
   *
   * approved_date is stamped here too, despite the name: it is the date the claim was decided,
   * and leaving it NULL on a rejection would make "when did we hear back?" unanswerable for
   * precisely the outcome somebody chases up.
   */
  async rejectRequest(id, { decisionReason, decidedBy = null }) {
    const queryText = `
      UPDATE hmo_requests
      SET status = 'Rejected', decision_reason = $1, decided_by = $2,
          approved_date = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
      WHERE id = $3
      RETURNING *
    `;
    const result = await db.query(queryText, [decisionReason, decidedBy, id]);
    // [1.160.0] Its tests too, or uq_hmo_one_live_claim_per_test reads them as a claim still open and a
    // corrected claim can never be raised: "That test already has an HMO claim open", for good.
    await db.query(
      `UPDATE hmo_request_tests
          SET approval_status = 'Rejected',
              decision_reason = COALESCE(decision_reason, $1),
              decided_by = $2,
              decided_at = CURRENT_TIMESTAMP
        WHERE hmo_request_id = $3 AND approval_status <> 'Rejected'`,
      [decisionReason, decidedBy, id]
    );
    return result.rows[0];
  }

  /**
   * The patient paid in full at the counter for tests still waiting on the HMO. [1.123.0]
   *
   * Each such line is closed as paid by the patient (approval_status 'Rejected', which every report
   * already reads as "the patient settles it", with the reason saying what really happened), and a
   * claim left with nothing approved on it is withdrawn ('Cancelled'), so it leaves the decision
   * queue. Without this, an approval landing later would bill the insurer for a test the patient
   * had already paid for, and a change of mind is not refunded [1.155.0].
   *
   * @returns {Promise<number>} how many lines were closed
   */
  async withdrawPendingForVisit(visitId, { decidedBy = null, reason }) {
    const lines = await db.query(
      `UPDATE hmo_request_tests hrt
          SET approval_status = 'Rejected', decision_reason = $2, decided_by = $3,
              decided_at = CURRENT_TIMESTAMP
         FROM visit_tests vt, hmo_requests hr
        WHERE vt.id = hrt.visit_test_id AND hr.id = hrt.hmo_request_id
          AND vt.patient_visit_id = $1
          AND hrt.approval_status = 'Pending'
          AND hr.status NOT IN ('Rejected', 'Cancelled')
        RETURNING hrt.hmo_request_id`,
      [visitId, reason, decidedBy]
    );
    const requestIds = [...new Set(lines.rows.map((r) => r.hmo_request_id))];
    if (requestIds.length) {
      await db.query(
        `UPDATE hmo_requests hr
            SET status = 'Cancelled', decision_reason = $2, decided_by = $3,
                approved_date = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
          WHERE hr.id = ANY($1::int[]) AND hr.status = 'Pending'
            AND NOT EXISTS (
              SELECT 1 FROM hmo_request_tests x
               WHERE x.hmo_request_id = hr.id AND x.approval_status = 'Approved'
            )`,
        [requestIds, reason, decidedBy]
      );
    }
    return lines.rowCount;
  }

  /** The visits some visit_tests belong to, each with its status and whether it is paid. [1.124.0] */
  async findVisitsForVisitTests(visitTestIds) {
    const { rows } = await db.query(
      `SELECT DISTINCT pv.id, pv.status,
              EXISTS (SELECT 1 FROM payments pay
                       WHERE pay.patient_visit_id = pv.id AND pay.payment_status = 'Paid') AS is_paid
         FROM visit_tests vt JOIN patient_visits pv ON pv.id = vt.patient_visit_id
        WHERE vt.id = ANY($1::int[])`,
      [visitTestIds]
    );
    return rows;
  }

  /**
   * Where the HMO claims on a visit stand, test by test, read as the bill reads them
   * (hmoEffectiveStatus). [1.132.0] What decides whether a booking waiting on its HMO is kept
   * (something approved, nothing still waiting) or has to be paid by the patient (all refused).
   */
  async findDecisionForVisit(visitId) {
    const { rows } = await db.query(
      `SELECT COUNT(*) FILTER (WHERE x.eff = 'Pending')::int AS pending,
              COUNT(*) FILTER (WHERE x.eff = 'Approved')::int AS approved,
              COUNT(*) FILTER (WHERE x.eff = 'Rejected')::int AS refused,
              COALESCE(ARRAY_AGG(x.name ORDER BY x.name) FILTER (WHERE x.eff = 'Rejected'), '{}') AS refused_tests,
              MIN(x.reason) FILTER (WHERE x.eff = 'Rejected') AS reason
         FROM (SELECT ${hmoEffectiveStatus('hr', 'hrt')} AS eff,
                      -- [1.188.0] Read only by the patient's email: a clinic-only test is "Laboratory test" there.
                      CASE WHEN t.release_in_person_only THEN 'Laboratory test' ELSE t.name END AS name,
                      COALESCE(hrt.decision_reason, hr.decision_reason) AS reason
                 FROM hmo_request_tests hrt
                 JOIN hmo_requests hr ON hr.id = hrt.hmo_request_id
                 JOIN visit_tests vt ON vt.id = hrt.visit_test_id
                 JOIN tests t ON t.id = vt.test_id
                WHERE vt.patient_visit_id = $1
                  -- The latest claim on each test, as the bill reads it. [1.160.0] A test refused and
                  -- then approved on a retry was emailed as "not covered".
                  AND NOT EXISTS (SELECT 1 FROM hmo_request_tests newer
                                   WHERE newer.visit_test_id = hrt.visit_test_id AND newer.created_at > hrt.created_at)) x`,
      [visitId]
    );
    return rows[0];
  }

  /** One claimed test, with its claim's visit, for deciding whether it may still be decided. */
  async findRequestTestContext(hmoRequestTestId) {
    const { rows } = await db.query(
      `SELECT hrt.id, hrt.approval_status, vt.patient_visit_id
         FROM hmo_request_tests hrt
         JOIN visit_tests vt ON vt.id = hrt.visit_test_id
        WHERE hrt.id = $1`,
      [hmoRequestTestId]
    );
    return rows[0];
  }

  async updateRequestStatus(id, status) {
    const queryText = `
      UPDATE hmo_requests
      SET status = $1, updated_at = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `;
    const result = await db.query(queryText, [status, id]);
    return result.rows[0];
  }

  async findTestsByRequestId(hmoRequestId) {
    const queryText = `
      SELECT hrt.*, vt.price_at_time, t.name as test_name, tc.name as category_name,
             -- Who recorded the decision, so the screen can show a name rather than an id.
             -- LEFT JOIN: rows decided before [1.27.0] have no answer, and NULL says so honestly.
             d.first_name as decided_by_first_name, d.last_name as decided_by_last_name
      FROM hmo_request_tests hrt
      JOIN visit_tests vt ON hrt.visit_test_id = vt.id
      JOIN tests t ON vt.test_id = t.id
      JOIN test_categories tc ON t.category_id = tc.id
      LEFT JOIN users d ON d.id = hrt.decided_by
      WHERE hrt.hmo_request_id = $1
      ORDER BY tc.name, t.name
    `;
    const result = await db.query(queryText, [hmoRequestId]);
    return result.rows;
  }

  // decided_at is stamped from the database clock, not from JavaScript — the same reason every
  // other "when did this happen" in this codebase is derived in SQL.
  async updateTestApprovalStatus(hmoRequestTestId, approvalStatus, { decisionReason = null, decidedBy = null } = {}) {
    const queryText = `
      UPDATE hmo_request_tests
      SET approval_status = $1,
          decision_reason = $2,
          decided_by = $3,
          decided_at = CURRENT_TIMESTAMP
      WHERE id = $4
      RETURNING *
    `;
    const result = await db.query(queryText, [approvalStatus, decisionReason, decidedBy, hmoRequestTestId]);
    return result.rows[0];
  }

  // No "list requests" capability existed before — approval was only reachable if you already
  // knew a specific request ID, making the approval half of the HMO flow practically
  // undiscoverable through any UI.
  // Paged at the database. [1.29.0] The Admin approval worklist showed fifteen of these and the
  // endpoint returned every claim the clinic has ever filed.
  async findAllRequests({ status, limit = null, offset = 0 } = {}) {
    const params = [];
    let whereClause = '';
    if (status) {
      params.push(status);
      whereClause = 'WHERE hr.status = $1';
    }

    // Who the claim is FOR. [1.28.0] This list backs the Admin approval worklist and the front
    // desk's pending strip, and it carried the provider, the date and a count — so seven claims
    // from the same provider on the same day rendered as seven identical rows, and the only way
    // to find out whose insurance you were approving was to open each one. An approval worklist
    // that cannot tell you what you are approving is not a worklist.
    //
    // MIN() over the join chain: a claim's tests all belong to one visit, so it picks the only
    // value there is, and it satisfies the GROUP BY without a second aggregate pass.
    const queryText = `
      SELECT hr.*, hp.name as provider_name,
             COUNT(hrt.id) as test_count,
             -- [1.173.0] By the one rule (hmoEffectiveStatus), not the test's own column: a claim
             -- approved as a whole read "0 of 2" beside its green Approved.
             COUNT(hrt.id) FILTER (WHERE ${hmoEffectiveStatus('hr', 'hrt')} = 'Approved') as approved_test_count,
             COUNT(hrt.id) FILTER (WHERE ${hmoEffectiveStatus('hr', 'hrt')} = 'Rejected') as rejected_test_count,
             MIN(p.first_name) AS patient_first_name,
             MIN(p.last_name) AS patient_last_name,
             MIN(pv.queue_number) AS queue_number,
             MIN(pv.id) AS patient_visit_id,
             -- [1.132.0] A booking waiting on this claim holds its slot until its own start, and is
             -- released if the claim is still undecided then: the decision's deadline.
             MIN(a.held_until) FILTER (WHERE hr.status = 'Pending' AND a.status = 'Pending') AS decide_by,
             -- [1.148.0] Minutes left to decide it, on the server's clock (negative once passed),
             -- so Today and Service Requests count down alike, whatever the PC's clock says.
             FLOOR(EXTRACT(EPOCH FROM (
               MIN(a.held_until) FILTER (WHERE hr.status = 'Pending' AND a.status = 'Pending') - CURRENT_TIMESTAMP
             )) / 60)::int AS minutes_to_decide
      FROM hmo_requests hr
      JOIN hmo_providers hp ON hr.hmo_provider_id = hp.id
      LEFT JOIN hmo_request_tests hrt ON hrt.hmo_request_id = hr.id
      LEFT JOIN visit_tests vt ON hrt.visit_test_id = vt.id
      LEFT JOIN patient_visits pv ON vt.patient_visit_id = pv.id
      LEFT JOIN patients p ON p.id = pv.patient_id
      LEFT JOIN appointments a ON a.patient_visit_id = pv.id
      ${whereClause}
      GROUP BY hr.id, hp.name
      -- [1.148.0] A claim a booking is waiting on comes first, soonest deadline on top: that is the
      -- order they have to be decided in. Everything else newest first, as before.
      ORDER BY decide_by ASC NULLS LAST, hr.request_date DESC
    `;

    // COUNT over hmo_requests alone: the list GROUPs BY hr.id, so one row out is one claim, and
    // counting the grouped set would mean wrapping the whole aggregate in a subquery for the
    // same answer.
    const countRes = await db.query(
      `SELECT COUNT(*)::int AS total FROM hmo_requests hr ${whereClause}`,
      params
    );
    const total = countRes.rows[0].total;

    const listParams = [...params];
    let listQuery = queryText;
    if (limit != null) {
      listParams.push(limit);
      listQuery += ` LIMIT $${listParams.length}`;
      listParams.push(offset);
      listQuery += ` OFFSET $${listParams.length}`;
    }
    const result = await db.query(listQuery, listParams);
    return Object.assign(result.rows, { total });
  }

  /**
   * HMO card images past their retention window, by when the claim was filed. [1.148.0] Moved from
   * scripts/pruneHmoCards.js, which keeps its reasoning; the server's own retention pass reads it.
   */
  async findCardsPastRetention(days) {
    const { rows } = await db.query(
      `SELECT id, card_file_path, request_date
         FROM hmo_requests
        WHERE card_file_path IS NOT NULL
          AND card_purged_at IS NULL
          AND request_date < NOW() - ($1 || ' days')::interval
        ORDER BY request_date`,
      [String(days)]
    );
    return rows;
  }

  /** Forgets a card image: its file goes next, and card_purged_at says it existed. */
  async markCardPurged(id) {
    await db.query(
      `UPDATE hmo_requests
          SET card_file_path = NULL, card_original_name = NULL, card_mime_type = NULL,
              card_size_bytes = NULL, card_purged_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [id]
    );
  }

  async findAllProviders() {
    const queryText = 'SELECT * FROM hmo_providers ORDER BY name';
    const result = await db.query(queryText);
    return result.rows;
  }

  async findProviderById(id) {
    const result = await db.query('SELECT * FROM hmo_providers WHERE id = $1', [id]);
    return result.rows[0];
  }

  async createProvider(name) {
    const result = await db.query(
      'INSERT INTO hmo_providers (name, is_active) VALUES ($1, TRUE) RETURNING *',
      [name]
    );
    return result.rows[0];
  }

  async updateProvider(id, { name, isActive }) {
    const result = await db.query(
      'UPDATE hmo_providers SET name = COALESCE($1, name), is_active = COALESCE($2, is_active) WHERE id = $3 RETURNING *',
      [name ?? null, isActive ?? null, id]
    );
    return result.rows[0];
  }
}

module.exports = new HmoRepository();

const db = require('../config/database');
const { ISSUED_RECEIPT_CLAUSE } = require('../constants/moneyRange');
const { CASH_METHOD, BANK_METHOD, EWALLET_METHODS } = require('../constants/paymentMethods');

const COUNT_COLUMNS = `c.id, c.business_date, c.change_fund, c.expected_cash, c.expected_gcash, c.expected_bank,
  c.receipts, c.counted_cash, c.difference, c.pieces, c.note, c.counted_at, c.is_current,
  NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), '') AS counted_by_name`;

const sqlList = (values) => values.map((v) => `'${v}'`).join(', ');

/**
 * One row per day from a window of payments: the same receipts, on the same rule, as the cash book.
 * [1.162.0] With `perCashier`, one row per day and cashier: each cashier answers for the receipts they took,
 * and for cash handed back on those receipts.
 *
 * [1.191.0] `cash` is the cash receipts less cash refunds handed back; `returned` is the change given over
 * the counter on an overpaid transfer that day, kept apart because the service subtracts it
 * (utils/cashCount.js drawerCash), as the Cash Count screen always did. The days list left it out, and so
 * said that much more cash was "taken after this count" than was. Per cashier it is whoever handed it back
 * (the audit line's actor), as on the Cash Count screen.
 */
const takingsByDay = (perCashier) => {
  const drawer = perCashier ? 'pay.processed_by' : 'NULL::int';
  const returner = perCashier ? 'r.actor_id' : 'NULL::int';
  return `
  WITH paid AS (
    SELECT pay.paid_at::date AS day, ${drawer} AS drawer,
           COUNT(*)::int AS receipts,
           COALESCE(SUM(pay.amount) FILTER (WHERE pay.payment_method = '${CASH_METHOD}'), 0) AS cash,
           COALESCE(SUM(pay.amount) FILTER (WHERE pay.payment_method IN (${sqlList(EWALLET_METHODS)})), 0) AS gcash,
           COALESCE(SUM(pay.amount) FILTER (WHERE pay.payment_method = '${BANK_METHOD}'), 0) AS bank
      FROM payments pay
     WHERE ${ISSUED_RECEIPT_CLAUSE}
       AND pay.paid_at >= $1::date AND pay.paid_at < ($2::date + 1)
     GROUP BY 1, 2
  ),
  -- [1.155.0] Cash handed back left the drawer that day, whenever the receipt was taken. The drawer only
  -- answers for cash: money returned by GCash or bank never was in it.
  handed_back AS (
    SELECT r.refunded_at::date AS day, ${drawer} AS drawer, SUM(r.amount) AS cash
      FROM payment_refunds r
      JOIN payments pay ON pay.id = r.payment_id
     WHERE r.returned_via = '${CASH_METHOD}'
       AND r.refunded_at >= $1::date AND r.refunded_at < ($2::date + 1)
     GROUP BY 1, 2
  ),
  -- [1.175.0] The change on an overpaid transfer: the amount findReturnedCash gives the Cash Count screen.
  returned AS (
    SELECT r.created_at::date AS day, ${returner} AS drawer,
           SUM(GREATEST((SELECT COALESCE(SUM(ps.amount_claimed), 0) FROM payment_submissions ps
                          WHERE ps.payment_id = pay.id AND ps.status = 'Verified') - pay.amount, 0)) AS cash
      FROM audit_log r
      JOIN payments pay ON pay.id = r.entity_id
     WHERE r.entity_type = 'payment' AND r.action = 'payment.overpayment_returned'
       AND r.created_at >= $1::date AND r.created_at < ($2::date + 1)
     GROUP BY 1, 2
  )
  SELECT day, drawer,
         SUM(receipts)::int AS receipts,
         (SUM(cash) - SUM(back))::numeric(12,2) AS cash,
         SUM(returned)::numeric(12,2) AS returned,
         SUM(gcash)::numeric(12,2) AS gcash,
         SUM(bank)::numeric(12,2) AS bank
    FROM (
      SELECT day, drawer, receipts, cash, 0 AS back, 0 AS returned, gcash, bank FROM paid
      UNION ALL SELECT day, drawer, 0, 0, cash, 0, 0, 0 FROM handed_back
      UNION ALL SELECT day, drawer, 0, 0, 0, cash, 0, 0 FROM returned
    ) x
   GROUP BY day, drawer`;
};

class CashCountRepository {
  /** Every count of one day, newest first: the current one, and any it replaced. */
  async findVersions(date, drawerOf = null) {
    const { rows } = await db.query(
      `SELECT ${COUNT_COLUMNS}
         FROM cash_counts c
         LEFT JOIN users u ON u.id = c.counted_by
        WHERE c.business_date = $1::date AND c.drawer_of IS NOT DISTINCT FROM $2::int
        ORDER BY c.counted_at DESC, c.id DESC`,
      [date, drawerOf]
    );
    return rows;
  }

  /** The change fund on the latest count: what the drawer most likely starts with again. */
  async findLastChangeFund(drawerOf = null) {
    const { rows } = await db.query(
      `SELECT change_fund FROM cash_counts WHERE is_current AND drawer_of IS NOT DISTINCT FROM $1::int ORDER BY business_date DESC LIMIT 1`,
      [drawerOf]
    );
    return rows[0]?.change_fund ?? null;
  }

  async supersede(id) {
    await db.query('UPDATE cash_counts SET is_current = FALSE WHERE id = $1', [id]);
  }

  async create({ date, changeFund, expected, counted, pieces, note, countedBy, drawerOf = null }) {
    const { rows } = await db.query(
      `INSERT INTO cash_counts
         (business_date, change_fund, expected_cash, expected_gcash, expected_bank, receipts, counted_cash, pieces, note, counted_by, drawer_of)
       VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11)
       RETURNING id`,
      [date, changeFund, expected.cash, expected.gcash, expected.bank, expected.receipts, counted, JSON.stringify(pieces), note, countedBy, drawerOf]
    );
    return rows[0].id;
  }

  /**
   * Each day in the range that took money or was counted, newest first, with its current count.
   * `returned_now` is the overpayment change handed back that day; the service works out the drawer's cash
   * and what was taken after the count from it (utils/cashCount.js), as the Cash Count screen does. [1.191.0]
   * Taken after the count is what the till has now beyond what the count was measured against: a payment
   * taken after the drawer was counted. `before_counting`: the day is earlier than the first count
   * this clinic ever made (or none has been made), so nobody failed to count it. Paged, because a
   * list that grows with the clinic pages at the server; the money totals are `findDaysSummary`,
   * never the rows on a page.
   */
  async findDays({ startDate, endDate, limit, offset, perCashier = false }) {
    const { rows } = await db.query(
      `WITH takings AS (${takingsByDay(perCashier)}),
            days AS (
              SELECT day, drawer FROM takings
              UNION
              SELECT business_date, drawer_of FROM cash_counts WHERE is_current AND business_date >= $1::date AND business_date <= $2::date
            )
       SELECT to_char(d.day, 'YYYY-MM-DD') AS day,
              d.drawer,
              NULLIF(TRIM(CONCAT(dr.first_name, ' ', dr.last_name)), '') AS drawer_name,
              COALESCE(t.receipts, 0) AS receipts_now,
              COALESCE(t.cash, 0)::numeric(12,2) AS cash_now,
              COALESCE(t.gcash, 0)::numeric(12,2) AS gcash_now,
              COALESCE(t.bank, 0)::numeric(12,2) AS bank_now,
              COALESCE(t.returned, 0)::numeric(12,2) AS returned_now,
              COALESCE(d.day < (SELECT MIN(f.business_date) FROM cash_counts f), TRUE) AS before_counting,
              ${COUNT_COLUMNS},
              (SELECT COUNT(*)::int - 1 FROM cash_counts v WHERE v.business_date = d.day AND v.drawer_of IS NOT DISTINCT FROM d.drawer) AS recounts
         FROM days d
         LEFT JOIN takings t ON t.day = d.day AND t.drawer IS NOT DISTINCT FROM d.drawer
         LEFT JOIN cash_counts c ON c.business_date = d.day AND c.is_current AND c.drawer_of IS NOT DISTINCT FROM d.drawer
         LEFT JOIN users u ON u.id = c.counted_by
         LEFT JOIN users dr ON dr.id = d.drawer
        ORDER BY d.day DESC, drawer_name
        LIMIT $3 OFFSET $4`,
      [startDate, endDate, limit, offset]
    );
    return rows;
  }

  async findDaysSummary({ startDate, endDate, perCashier = false }) {
    const { rows } = await db.query(
      `WITH takings AS (${takingsByDay(perCashier)}),
            counted AS (
              SELECT business_date AS day, drawer_of AS drawer, difference FROM cash_counts
               WHERE is_current AND business_date >= $1::date AND business_date <= $2::date
            ),
            days AS (SELECT day, drawer FROM takings UNION SELECT day, drawer FROM counted)
       SELECT (SELECT COUNT(*)::int FROM days) AS days,
              (SELECT COUNT(*)::int FROM counted) AS counted,
              (SELECT COUNT(*)::int FROM days d
                WHERE d.day < CURRENT_DATE
                  AND d.day >= (SELECT MIN(f.business_date) FROM cash_counts f)
                  AND NOT EXISTS (SELECT 1 FROM counted c WHERE c.day = d.day AND c.drawer IS NOT DISTINCT FROM d.drawer)) AS not_counted,
              (SELECT COALESCE(SUM(-difference) FILTER (WHERE difference < 0), 0)::numeric(12,2) FROM counted) AS short,
              (SELECT COALESCE(SUM(difference) FILTER (WHERE difference > 0), 0)::numeric(12,2) FROM counted) AS over`,
      [startDate, endDate]
    );
    return rows[0];
  }

  /**
   * Earlier days that took cash and were never counted, newest first. Only days the drawer can
   * still answer for: a count asks for a day within `days` of today. And only since counting began:
   * with no count yet the MIN is NULL and this finds nothing, so the clinic's first week is not a
   * list of counts nobody could have made.
   */
  async findUncountedDays(days, drawerOf = null) {
    const { rows } = await db.query(
      `SELECT DISTINCT to_char(pay.paid_at::date, 'YYYY-MM-DD') AS day
         FROM payments pay
        WHERE ${ISSUED_RECEIPT_CLAUSE}
          AND pay.payment_method = '${CASH_METHOD}'
          AND pay.paid_at >= CURRENT_DATE - $1::int AND pay.paid_at < CURRENT_DATE
          AND pay.paid_at >= (SELECT MIN(f.business_date) FROM cash_counts f)
          AND ($2::int IS NULL OR pay.processed_by = $2::int)
          AND NOT EXISTS (SELECT 1 FROM cash_counts c WHERE c.is_current AND c.business_date = pay.paid_at::date AND c.drawer_of IS NOT DISTINCT FROM $2::int)
        ORDER BY 1 DESC`,
      [days, drawerOf]
    );
    return rows.map((r) => r.day);
  }

  async hasCurrent(date, drawerOf = null) {
    const { rows } = await db.query(
      'SELECT 1 FROM cash_counts WHERE is_current AND business_date = $1::date AND drawer_of IS NOT DISTINCT FROM $2::int',
      [date, drawerOf]
    );
    return rows.length > 0;
  }

  /** One cashier's day: their receipts, and cash handed back on them. Shared drawers read the cash book. [1.162.0] */
  /**
   * Overpayments handed back in cash on one day, from one drawer (the cashier who handed it back) or
   * the shared one. [1.175.0] Each amount is worked out from the columns (the confirmed transfers
   * behind the receipt less what the receipt recorded), never read out of the Activity Log's words;
   * the log line only says when, and by whom.
   */
  async findReturnedCash(date, drawerOf = null) {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM(GREATEST(t.received - t.recorded, 0)), 0)::numeric(12,2) AS returned, COUNT(*)::int AS returns
         FROM (
           SELECT pay.amount AS recorded,
                  (SELECT COALESCE(SUM(ps.amount_claimed), 0) FROM payment_submissions ps
                    WHERE ps.payment_id = pay.id AND ps.status = 'Verified') AS received
             FROM audit_log r
             JOIN payments pay ON pay.id = r.entity_id
            WHERE r.entity_type = 'payment' AND r.action = 'payment.overpayment_returned'
              AND r.created_at >= $1::date AND r.created_at < ($1::date + 1)
              AND ($2::int IS NULL OR r.actor_id = $2::int)
         ) t`,
      [date, drawerOf]
    );
    return { returned: Number(rows[0].returned), returns: rows[0].returns };
  }

  /**
   * Counts a recount replaced, in a period: what each said, who made it and when, and the note it
   * carried. [1.177.0] The Departments report lists them under the day, so a shortage counted away
   * still shows it was found.
   */
  async findSupersededBetween(startDate, endDate) {
    const { rows } = await db.query(
      `SELECT to_char(c.business_date, 'YYYY-MM-DD') AS date, c.drawer_of, c.change_fund, c.expected_cash,
              c.counted_cash, c.difference, c.note, c.counted_at,
              NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), '') AS counted_by_name
         FROM cash_counts c
         LEFT JOIN users u ON u.id = c.counted_by
        WHERE NOT c.is_current AND c.business_date >= $1::date AND c.business_date <= $2::date
        ORDER BY c.business_date, c.counted_at`,
      [startDate, endDate]
    );
    return rows;
  }

  /** Overpayments handed back in cash over a period, in all drawers. [1.177.0] Amounts from the columns. */
  async findReturnedCashBetween(startDate, endDate) {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM(GREATEST(t.received - t.recorded, 0)), 0)::numeric(12,2) AS returned, COUNT(*)::int AS returns
         FROM (
           SELECT pay.amount AS recorded,
                  (SELECT COALESCE(SUM(ps.amount_claimed), 0) FROM payment_submissions ps
                    WHERE ps.payment_id = pay.id AND ps.status = 'Verified') AS received
             FROM audit_log r
             JOIN payments pay ON pay.id = r.entity_id
            WHERE r.entity_type = 'payment' AND r.action = 'payment.overpayment_returned'
              AND r.created_at >= $1::date AND r.created_at < ($2::date + 1)
         ) t`,
      [startDate, endDate]
    );
    return { amount: Number(rows[0].returned), count: rows[0].returns };
  }

  async findCashierDay(date, cashierId) {
    const { rows } = await db.query(
      `SELECT * FROM (${takingsByDay(true)}) t WHERE t.drawer = $3::int AND t.day = $1::date`,
      [date, date, cashierId]
    );
    return rows[0] || { receipts: 0, cash: 0, returned: 0, gcash: 0, bank: 0 };
  }
}

module.exports = new CashCountRepository();

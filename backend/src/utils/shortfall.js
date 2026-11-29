/**
 * Short payments, top-ups and overpayments, as arithmetic. [1.175.0]
 *
 * A patient may send less than the bill and top it up with a second transfer, or send more and be
 * handed the difference back. Every figure here is worked in CENTAVOS (integers), so ₱1,350.00 +
 * ₱100.00 is exactly ₱1,450.00 and never 1449.9999. Pure: the rows come in, the answer goes out, and
 * nothing is read or written. Mirrored for the screens in frontend/src/lib/paymentReview.js.
 *
 * A transfer row is a `payment_submissions` row: { status, amount_claimed, reviewed_by }.
 * - Short with reviewed_by: a real transfer the cashier confirmed at amount_claimed, short of the bill.
 * - Short without reviewed_by: the first of a patient's two transfers, not yet confirmed.
 * The visit is PAYMENT-LOCKED while it has a confirmed Short row and no paid receipt.
 */

/** Pesos (number or NUMERIC string) to whole centavos. NaN for something that is not an amount. */
const toCentavos = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return NaN;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};

/** Centavos to pesos, as a number with two decimals' worth of precision. */
const toPesos = (centavos) => Math.round(centavos) / 100;

const isConfirmedShort = (row) => row?.status === 'Short' && row.reviewed_by !== null && row.reviewed_by !== undefined;

/** What the cashier has confirmed so far on a visit that is not yet paid: the sum of its confirmed Short rows. */
function confirmedShortCentavos(rows = []) {
  return rows.filter(isConfirmedShort).reduce((sum, r) => sum + (toCentavos(r.amount_claimed) || 0), 0);
}

/**
 * Where a visit's payment stands.
 *
 * @param {number|string} bill  the current bill (getBillingSummary totalAmount)
 * @param {Array} rows          the visit's payment_submissions
 * @returns {{ billCentavos, receivedCentavos, remainingCentavos, locked, transfers }}
 *   `remaining` is never below zero; `transfers` counts every row that is not Rejected.
 */
function paymentPosition(bill, rows = []) {
  const billCentavos = toCentavos(bill) || 0;
  const receivedCentavos = confirmedShortCentavos(rows);
  return {
    billCentavos,
    receivedCentavos,
    remainingCentavos: Math.max(0, billCentavos - receivedCentavos),
    locked: rows.some(isConfirmedShort),
    transfers: rows.filter((r) => r.status !== 'Rejected').length,
  };
}

/**
 * The outcome a set of confirmed amounts allows, against the bill.
 *
 * @param {number|string} bill
 * @param {Array<number|string>} amounts  every transfer's confirmed amount, in pesos
 * @returns {{ totalCentavos, billCentavos, outcome: 'short'|'exact'|'over'|'invalid', overCentavos, shortCentavos }}
 */
function settleOutcome(bill, amounts = []) {
  const billCentavos = toCentavos(bill);
  const each = amounts.map(toCentavos);
  if (!Number.isFinite(billCentavos) || each.some((c) => !Number.isFinite(c) || c <= 0)) {
    return { totalCentavos: NaN, billCentavos, outcome: 'invalid', overCentavos: 0, shortCentavos: 0 };
  }
  const totalCentavos = each.reduce((a, b) => a + b, 0);
  const outcome = totalCentavos < billCentavos ? 'short' : totalCentavos > billCentavos ? 'over' : 'exact';
  return {
    totalCentavos,
    billCentavos,
    outcome,
    overCentavos: Math.max(0, totalCentavos - billCentavos),
    shortCentavos: Math.max(0, billCentavos - totalCentavos),
  };
}

/**
 * What a paid receipt owes back: the confirmed total of the transfers behind it, less the amount the
 * receipt recorded. Never below zero. Computed from the columns, never parsed from a log line.
 */
function overpaidCentavos(confirmedAmounts = [], paymentAmount) {
  const total = confirmedAmounts.map(toCentavos).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  const recorded = toCentavos(paymentAmount) || 0;
  return Math.max(0, total - recorded);
}

module.exports = {
  toCentavos, toPesos, isConfirmedShort, confirmedShortCentavos, paymentPosition, settleOutcome, overpaidCentavos,
};

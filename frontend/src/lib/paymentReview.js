/**
 * What is questionable about a payment submission, decided in ONE place. [1.72.0]
 *
 * The cashier's queue, the review dialog and now the verification confirm all have to agree about
 * whether a submission looks wrong, and they were each deciding it themselves — the queue row with
 * a bare `Math.abs(claimed - due) > 0.01`, the dialog with a guarded version of the same sum.
 *
 * That duplication is harmless while the rule is one line, and stops being harmless the moment a
 * confirm step depends on it: the extra acknowledgement is demanded for exactly the submissions
 * the cashier was warned about, so if the two drift the screen warns about a payment it then lets
 * through on one click, or blocks one it never flagged. Same function, three callers.
 */

/**
 * A centavo of slack. Both figures are NUMERIC(10,2) and this is a comparison for a human, not a
 * reconciliation — flagging a 0.001 difference would cry wolf on every visit.
 */
export const AMOUNT_TOLERANCE = 0.01;

/**
 * A stated amount, or NaN if there isn't one.
 *
 * `Number(null)` and `Number('')` are both 0, not NaN — so a figure that was never stated coerces
 * to a perfectly finite zero and compares as a ₱0.00 claim against the bill. That reads on screen
 * as "the patient claims nothing", demands an acknowledgement for it, and is not what happened.
 * `amount_claimed` is NOT NULL in the schema so it cannot arrive empty, but `amount_due` is
 * computed from the visit's bill and can, and a predicate that is only correct for the column that
 * cannot break it is not worth relying on.
 */
function toAmount(value) {
  if (value === null || value === undefined || value === '') return NaN;
  return Number(value);
}

/**
 * What the screen should be uneasy about, for one submission.
 *
 * @param {object} submission A row from the pending queue.
 * @returns {{claimed: number, due: number, mismatch: boolean, duplicates: number, concerning: boolean}}
 */
export function reviewConcerns(submission) {
  const claimed = toAmount(submission?.amount_claimed);
  const due = toAmount(submission?.amount_due);

  // Both must be real numbers before a difference between them means anything. A submission
  // missing an amount is incomplete, not suspicious, and treating it as a mismatch would put the
  // strict path in front of the cashier for a reason they cannot act on.
  const mismatch =
    Number.isFinite(claimed) && Number.isFinite(due) && Math.abs(claimed - due) > AMOUNT_TOLERANCE;

  const duplicates = Number(submission?.duplicate_count) || 0;

  return {
    claimed: Number.isFinite(claimed) ? claimed : 0,
    due: Number.isFinite(due) ? due : 0,
    mismatch,
    duplicates,
    // The two conditions the system already knows something about. Neither blocks the decision —
    // a repeated reference is legitimate when a patient re-sends a corrected submission, and a
    // mismatch is the cashier's judgement to make — but both earn a deliberate second action.
    concerning: mismatch || duplicates > 0,
  };
}

/** Within this many minutes of its appointment, a payment is checked first. [1.146.0] */
export const URGENT_MINUTES = 60;

/**
 * How soon the appointment behind a payment starts, for the cashier. [1.146.0]
 *
 * A booking's time to pay ends at its appointment [1.145.0], so a proof checked after it can only
 * be turned down, and the booking goes with it. The queue puts the soonest first; this says why.
 * Read from `minutes_to_start`, worked out by the server when the queue was fetched.
 *
 * @param {object} submission A row from the pending queue.
 * @returns {{state: 'none'|'later'|'soon'|'passed', minutes: number|null}}
 */
export function appointmentUrgency(submission) {
  const raw = submission?.minutes_to_start;
  if (raw === null || raw === undefined || raw === '') return { state: 'none', minutes: null };
  const minutes = Number(raw);
  if (!Number.isFinite(minutes)) return { state: 'none', minutes: null };
  if (minutes < 0) return { state: 'passed', minutes };
  if (minutes <= URGENT_MINUTES) return { state: 'soon', minutes };
  return { state: 'later', minutes };
}

/* ── Short payments, top-ups and overpayments [1.175.0] ─────────────────────────────────────────
 *
 * A MIRROR of backend/src/utils/shortfall.js, which is authoritative: the server works out what is
 * received, owed and to hand back, and refuses a decision these figures would not allow. This copy
 * only lets a screen say it before the round trip. Centavos throughout, so ₱1,350.00 + ₱100.00 is
 * exactly ₱1,450.00.
 */

/** Pesos (number or NUMERIC string) to whole centavos; NaN for something that is not an amount. */
export function toCentavos(value) {
  if (value === null || value === undefined || String(value).trim() === '') return NaN;
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

export const toPesos = (centavos) => Math.round(centavos) / 100;

/** A transfer a cashier confirmed short of the bill. Only this locks a visit; an upload never does. */
export const isConfirmedShort = (row) => row?.status === 'Short' && row.reviewed_by !== null && row.reviewed_by !== undefined;

/**
 * Where a visit's payment stands, from its transfers.
 * @returns {{billCentavos:number, receivedCentavos:number, remainingCentavos:number, locked:boolean, transfers:number}}
 */
export function paymentPosition(bill, rows = []) {
  const billCentavos = toCentavos(bill) || 0;
  const receivedCentavos = rows.filter(isConfirmedShort).reduce((sum, r) => sum + (toCentavos(r.amount_claimed) || 0), 0);
  return {
    billCentavos,
    receivedCentavos,
    remainingCentavos: Math.max(0, billCentavos - receivedCentavos),
    locked: rows.some(isConfirmedShort),
    transfers: rows.filter((r) => r.status !== 'Rejected').length,
  };
}

/**
 * What a set of confirmed amounts allows against the bill: 'short' (mark it Short), 'exact' or
 * 'over' (verify; over needs the acknowledgement), or 'invalid' (an amount missing or not positive).
 */
export function settleOutcome(bill, amounts = []) {
  const billCentavos = toCentavos(bill);
  const each = amounts.map(toCentavos);
  if (!Number.isFinite(billCentavos) || each.some((c) => !Number.isFinite(c) || c <= 0)) {
    return { totalCentavos: NaN, billCentavos, outcome: 'invalid', overCentavos: 0, shortCentavos: 0 };
  }
  const totalCentavos = each.reduce((a, b) => a + b, 0);
  return {
    totalCentavos,
    billCentavos,
    outcome: totalCentavos < billCentavos ? 'short' : totalCentavos > billCentavos ? 'over' : 'exact',
    overCentavos: Math.max(0, totalCentavos - billCentavos),
    shortCentavos: Math.max(0, billCentavos - totalCentavos),
  };
}

/** The most transfers a patient sends for one visit; the rest is settled at the clinic. */
export const MAX_PATIENT_TRANSFERS = 2;

/**
 * The transfers a cashier's decision on one pending proof covers. [1.175.0] `confirmed`: Short ones a
 * cashier already confirmed (their amounts stand); `undecided`: this proof, and a first transfer the
 * patient sent Short with it, each needing an amount now. A queue row from before [1.175.0] carries
 * no `transfers`, and is its own only transfer.
 */
export function transfersToDecide(submission) {
  const all = submission?.transfers?.length
    ? submission.transfers
    : submission ? [{ ...submission, status: 'Pending', confirmed: false }] : [];
  return {
    all,
    confirmed: all.filter((t) => t.status === 'Short' && t.confirmed),
    undecided: all.filter((t) => t.status === 'Pending' || (t.status === 'Short' && !t.confirmed)),
  };
}

/**
 * What the amounts typed into the decision allow, against the bill: 'short' (Mark short), 'exact' or
 * 'over' (Record payment; over needs the hand-back tick), 'invalid' (an amount missing).
 *
 * @param {object} submission  a pending queue row
 * @param {object} amounts     { [transferId]: string } typed for each undecided transfer
 */
export function decisionFor(submission, amounts = {}) {
  const { confirmed, undecided } = transfersToDecide(submission);
  return settleOutcome(submission?.amount_due, [
    ...confirmed.map((t) => t.amount_claimed),
    ...undecided.map((t) => amounts[t.id]),
  ]);
}

/** The figures a decision starts from: what each undecided transfer claimed (the reader's figure, or the default). */
export function prefillAmounts(submission) {
  return Object.fromEntries(transfersToDecide(submission).undecided.map((t) => [t.id, String(Number(t.amount_claimed))]));
}

/**
 * The labels a queue row carries about its amounts. [1.175.0] Said on the row, not only inside the
 * dialog, so the cashier sees which payment needs a closer look before opening it.
 * - "2 TRANSFERS - UNDERPAID": a second transfer exists only because the first fell short.
 * - "UNDERPAID": one proof claiming less than the bill.
 * - "OVERPAID": the transfers claim more than the bill (the difference would be handed back).
 *
 * @param {object} submission  a pending queue row
 * @returns {Array<{key: string, label: string, tone: 'under'|'over'}>}
 */
export function amountFlags(submission) {
  const { confirmed, undecided } = transfersToDecide(submission);
  const count = confirmed.length + undecided.length;
  const outcome = settleOutcome(submission?.amount_due, [...confirmed, ...undecided].map((t) => t.amount_claimed)).outcome;
  const flags = [];
  if (count > 1) flags.push({ key: 'transfers', label: `${count} transfers - underpaid`, tone: 'under' });
  else if (outcome === 'short') flags.push({ key: 'under', label: 'Underpaid', tone: 'under' });
  if (outcome === 'over') flags.push({ key: 'over', label: 'Overpaid', tone: 'over' });
  return flags;
}

/**
 * One patient's waiting payments together. [1.175.0] The queue arrives soonest appointment first;
 * a patient's group sits where their earliest payment does, and keeps their payments in that order.
 *
 * @param {Array} submissions  the pending queue, in the server's order
 * @returns {Array<{key: string, name: string, rows: Array}>}
 */
export function groupByPatient(submissions = []) {
  const groups = new Map();
  for (const s of submissions) {
    const key = s.patient_id != null ? `patient-${s.patient_id}` : `submission-${s.id}`;
    if (!groups.has(key)) groups.set(key, { key, name: `${s.first_name || ''} ${s.last_name || ''}`.trim(), rows: [] });
    groups.get(key).rows.push(s);
  }
  return [...groups.values()];
}

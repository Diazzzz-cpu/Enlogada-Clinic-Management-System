/**
 * The cash count, over a period, as the Departments report states it. [1.177.0] Pure, so the rules
 * are unit-tested; the rows come from cashCountRepository and the clinic's date is passed in.
 *
 * The report is a run-through of how the clinic's operations went, so it states the drawer's
 * REGULAR days (counted, balanced) and every IRREGULAR one, never only the totals:
 *   - short or over: the difference, and the note the cashier had to write;
 *   - not counted: a day that took cash and nobody counted (before today, since counting began);
 *   - recounted: counted more than once, each earlier count kept with the reason the next one gave;
 *   - taken after the count: cash received after the drawer was counted, so the count no longer
 *     covers the whole day.
 * Money in centavos, so a period of short days adds to the exact peso.
 */

const toCentavos = (value) => Math.round(Number(value || 0) * 100);
const toPesos = (centavos) => Math.round(centavos) / 100;

/**
 * Where one day (one drawer) stands.
 * @returns {'balanced'|'short'|'over'|'not_counted'|'not_yet_counted'|'before_counting'}
 */
function dayOutcome(day, today) {
  if (day.count) {
    const c = toCentavos(day.count.difference);
    return c === 0 ? 'balanced' : c < 0 ? 'short' : 'over';
  }
  if (day.beforeCounting) return 'before_counting';
  if (day.date >= today) return 'not_yet_counted';
  return 'not_counted';
}

/** Why a day is irregular, in words for the report; empty when it is a regular day. */
function irregularities(day, outcome) {
  const reasons = [];
  if (outcome === 'short') reasons.push('Short');
  if (outcome === 'over') reasons.push('Over');
  if (outcome === 'not_counted') reasons.push('Not counted');
  if (day.recounts > 0) reasons.push(`Recounted (${day.recounts + 1} counts)`);
  if (day.count && toCentavos(day.takenAfter) !== 0) reasons.push('Cash taken after the count');
  return reasons;
}

/**
 * @param {Array} days        days with money or a count, shaped as cashCountService.days shapes them
 * @param {Array} superseded  counts replaced by a recount: { date, drawerKey, counted, difference, note, countedBy, countedAt }
 * @param {{today: string, handedBack?: {amount: number, count: number}}} options
 */
function summarisePeriod(days, superseded = [], { today, handedBack = { amount: 0, count: 0 } }) {
  const history = new Map();
  for (const s of superseded) {
    const key = `${s.date}|${s.drawerKey}`;
    history.set(key, [...(history.get(key) || []), s]);
  }

  const rows = [...days]
    .sort((a, b) => (a.date === b.date ? String(a.drawerName || '').localeCompare(String(b.drawerName || '')) : a.date.localeCompare(b.date)))
    .map((day) => {
      const outcome = dayOutcome(day, today);
      const reasons = irregularities(day, outcome);
      return { ...day, outcome, irregular: reasons.length > 0, reasons, replacedCounts: history.get(`${day.date}|${day.drawerKey}`) || [] };
    });

  let shortC = 0;
  let overC = 0;
  let cashC = 0;
  const tally = { balanced: 0, short: 0, over: 0, not_counted: 0, not_yet_counted: 0, before_counting: 0 };
  for (const r of rows) {
    tally[r.outcome] += 1;
    cashC += toCentavos(r.cash);
    if (r.outcome === 'short') shortC += -toCentavos(r.count.difference);
    if (r.outcome === 'over') overC += toCentavos(r.count.difference);
  }

  return {
    summary: {
      days: rows.length,
      counted: tally.balanced + tally.short + tally.over,
      balanced: tally.balanced,
      shortDays: tally.short,
      shortAmount: toPesos(shortC),
      overDays: tally.over,
      overAmount: toPesos(overC),
      // Over less short: what the drawer ended the period with beyond, or below, what it should.
      netDifference: toPesos(overC - shortC),
      notCounted: tally.not_counted,
      notYetCounted: tally.not_yet_counted,
      beforeCounting: tally.before_counting,
      recountedDays: rows.filter((r) => r.recounts > 0).length,
      takenAfterDays: rows.filter((r) => r.reasons.includes('Cash taken after the count')).length,
      irregularDays: rows.filter((r) => r.irregular).length,
      cashTaken: toPesos(cashC),
      overpaymentsHandedBack: toPesos(toCentavos(handedBack.amount)),
      overpaymentsHandedBackCount: handedBack.count || 0,
    },
    days: rows,
    irregular: rows.filter((r) => r.irregular),
  };
}

/** One line for the Activity Log: what the report said about the drawer when it was printed or exported. */
function describeForLog(cash) {
  if (!cash) return 'No cash count section (no takings permission).';
  const s = cash.summary;
  const peso = (n) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const parts = [
    `${s.days} day(s) with cash`,
    `${s.balanced} balanced`,
    `${s.shortDays} short (${peso(s.shortAmount)})`,
    `${s.overDays} over (${peso(s.overAmount)})`,
    `${s.notCounted} not counted`,
    `${s.recountedDays} recounted`,
  ];
  if (s.overpaymentsHandedBackCount) parts.push(`overpayments handed back ${peso(s.overpaymentsHandedBack)}`);
  const days = cash.irregular.map((d) => `${d.date}${d.drawerName ? ` (${d.drawerName})` : ''}: ${d.reasons.join(', ')}`);
  return `Cash count: ${parts.join(', ')}.${days.length ? ` Irregular: ${days.join('; ')}.` : ''}`;
}

module.exports = { summarisePeriod, dayOutcome, describeForLog };

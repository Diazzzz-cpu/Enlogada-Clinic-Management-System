import { describe, it, expect } from 'vitest';
import { toCentavos, paymentPosition, settleOutcome, isConfirmedShort, decisionFor, prefillAmounts, amountFlags, groupByPatient } from '../../src/lib/paymentReview';

// [1.175.0] The screens' copy of backend/src/utils/shortfall.js, on a ₱1,450.00 bill. The server's
// own tests are the authority; these hold the mirror to the same answers.
const BILL = '1450.00';
const short = (amount, reviewed = true) => ({ status: 'Short', amount_claimed: amount, reviewed_by: reviewed ? 3 : null });

describe('paymentPosition', () => {
  it('₱1,350.00 confirmed of ₱1,450.00 leaves ₱100.00, and locks', () => {
    expect(paymentPosition(BILL, [short('1350.00')])).toMatchObject({ receivedCentavos: 135000, remainingCentavos: 10000, locked: true, transfers: 1 });
  });

  it('an unconfirmed Short (the patient\'s own figure) is not received and does not lock', () => {
    const p = paymentPosition(BILL, [short('1350.00', false), { status: 'Pending', amount_claimed: '100.00', reviewed_by: null }]);
    expect(p).toMatchObject({ receivedCentavos: 0, locked: false, transfers: 2 });
    expect(isConfirmedShort(short('1', false))).toBe(false);
  });

  it('a rejected proof is not a transfer', () => {
    expect(paymentPosition(BILL, [short('1000'), { status: 'Rejected', amount_claimed: '450', reviewed_by: 3 }]).transfers).toBe(1);
  });
});

describe('settleOutcome', () => {
  it('short, exact or over, in centavos', () => {
    expect(settleOutcome(BILL, ['1350.00']).outcome).toBe('short');
    expect(settleOutcome(BILL, ['1350.10', '99.90']).outcome).toBe('exact');
    expect(settleOutcome(BILL, ['2000']).overCentavos).toBe(55000);
  });

  it('a missing or non-positive amount is invalid', () => {
    for (const a of [[''], ['0'], ['-1'], [null]]) expect(settleOutcome(BILL, a).outcome).toBe('invalid');
  });

  it('toCentavos never turns nothing into zero', () => {
    expect(Number.isNaN(toCentavos(''))).toBe(true);
    expect(toCentavos(0.1 + 0.2)).toBe(30);
  });
});

describe('a decision on a pending proof', () => {
  const pair = {
    id: 2, amount_due: '1450.00',
    transfers: [
      { id: 1, status: 'Short', confirmed: false, amount_claimed: '1350.00' },
      { id: 2, status: 'Pending', confirmed: false, amount_claimed: '100.00' },
    ],
  };

  it('covers the proof and the first transfer sent with it, prefilled with what each claimed', () => {
    expect(prefillAmounts(pair)).toEqual({ 1: '1350', 2: '100' });
    expect(decisionFor(pair, prefillAmounts(pair)).outcome).toBe('exact');
    expect(decisionFor(pair, { 1: '1350', 2: '50' }).outcome).toBe('short');
  });

  it('a confirmed Short keeps its amount; only the new proof is decided', () => {
    const topup = { ...pair, transfers: [{ ...pair.transfers[0], confirmed: true }, pair.transfers[1]] };
    expect(Object.keys(prefillAmounts(topup))).toEqual(['2']);
    expect(decisionFor(topup, { 2: '650' })).toMatchObject({ outcome: 'over', overCentavos: 55000 });
  });

  it('a row with no transfers is its own only transfer', () => {
    const single = { id: 9, amount_due: '1450.00', amount_claimed: '1450.00' };
    expect(decisionFor(single, prefillAmounts(single)).outcome).toBe('exact');
    expect(decisionFor(single, {}).outcome).toBe('invalid');
  });
});

describe('the queue row, at a glance', () => {
  const row = (over) => ({ id: 1, amount_due: '1450.00', amount_claimed: '1450.00', ...over });

  it('labels a top-up as underpaid, even when the two make the bill', () => {
    const pair = row({ transfers: [
      { id: 1, status: 'Short', confirmed: true, amount_claimed: '1450' },
      { id: 2, status: 'Pending', confirmed: false, amount_claimed: '490' },
    ], amount_due: '1940.00' });
    expect(amountFlags(pair).map((f) => f.label)).toEqual(['2 transfers - underpaid']);
  });

  it('labels one proof under or over the bill, and a clean one not at all', () => {
    expect(amountFlags(row({ amount_claimed: '1000' })).map((f) => f.label)).toEqual(['Underpaid']);
    expect(amountFlags(row({ amount_claimed: '2100' })).map((f) => f.label)).toEqual(['Overpaid']);
    expect(amountFlags(row())).toEqual([]);
  });

  it('a top-up that overshoots is both', () => {
    const pair = row({ transfers: [
      { id: 1, status: 'Short', confirmed: true, amount_claimed: '1000' },
      { id: 2, status: 'Pending', confirmed: false, amount_claimed: '700' },
    ] });
    expect(amountFlags(pair).map((f) => f.label)).toEqual(['2 transfers - underpaid', 'Overpaid']);
  });
});

describe('one patient\'s payments together', () => {
  it('groups by patient, in the order of each patient\'s earliest payment', () => {
    const queue = [
      { id: 10, patient_id: 7, first_name: 'Steven', last_name: 'Diaz' },  // Nov 30
      { id: 11, patient_id: 8, first_name: 'Ana', last_name: 'Reyes' },    // Dec 1
      { id: 12, patient_id: 7, first_name: 'Steven', last_name: 'Diaz' },  // Dec 3
      { id: 13, patient_id: 7, first_name: 'Steven', last_name: 'Diaz' },  // Dec 25
    ];
    const groups = groupByPatient(queue);
    expect(groups.map((g) => g.name)).toEqual(['Steven Diaz', 'Ana Reyes']);
    expect(groups[0].rows.map((r) => r.id)).toEqual([10, 12, 13]);
  });
});

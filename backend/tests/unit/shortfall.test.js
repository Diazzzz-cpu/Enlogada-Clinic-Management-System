const test = require('node:test');
const assert = require('node:assert/strict');
const {
  toCentavos, toPesos, paymentPosition, settleOutcome, overpaidCentavos, confirmedShortCentavos,
} = require('../../src/utils/shortfall');

/* [1.175.0] Short payments, top-ups and overpayments, on a ₱1,450.00 bill, worked in centavos. */
const BILL = '1450.00';
const short = (amount, reviewed = true) => ({ status: 'Short', amount_claimed: amount, reviewed_by: reviewed ? 7 : null });

test('pesos become whole centavos, and nothing that is not an amount becomes zero', () => {
  assert.equal(toCentavos('1450.00'), 145000);
  assert.equal(toCentavos(1350), 135000);
  assert.equal(toCentavos('0.1'), 10);
  assert.equal(toCentavos(0.1 + 0.2), 30, 'floating point does not leak into money');
  for (const v of [null, undefined, '', '  ', 'abc']) assert.ok(Number.isNaN(toCentavos(v)), String(v));
  assert.equal(toPesos(10000), 100);
});

test('₱1,350.00 sent of ₱1,450.00 leaves ₱100.00, and locks the visit', () => {
  const p = paymentPosition(BILL, [short('1350.00')]);
  assert.equal(p.receivedCentavos, 135000);
  assert.equal(p.remainingCentavos, 10000);
  assert.equal(p.locked, true);
  assert.equal(p.transfers, 1);
});

test('only a cashier-confirmed Short row counts, and only it locks', () => {
  const p = paymentPosition(BILL, [short('1350.00', false), { status: 'Pending', amount_claimed: '100.00', reviewed_by: null }]);
  assert.equal(p.receivedCentavos, 0, 'the patient\'s own figure is not money received');
  assert.equal(p.remainingCentavos, 145000);
  assert.equal(p.locked, false, 'an upload never locks');
  assert.equal(p.transfers, 2);
});

test('a rejected proof is not a transfer, and two Shorts add up', () => {
  const rows = [short('1000.00'), { status: 'Rejected', amount_claimed: '450.00', reviewed_by: 7 }, short('300.00')];
  assert.equal(confirmedShortCentavos(rows), 130000);
  const p = paymentPosition(BILL, rows);
  assert.equal(p.transfers, 2);
  assert.equal(p.remainingCentavos, 15000);
});

test('the remaining amount never goes below zero, even if the bill dropped', () => {
  assert.equal(paymentPosition('1000.00', [short('1350.00')]).remainingCentavos, 0);
});

test('confirmed amounts against the bill: short, exact or over', () => {
  assert.deepEqual(
    [settleOutcome(BILL, ['1350.00']).outcome, settleOutcome(BILL, ['1350.00', '100.00']).outcome, settleOutcome(BILL, ['2000.00']).outcome],
    ['short', 'exact', 'over']
  );
  const over = settleOutcome(BILL, ['2000.00']);
  assert.equal(over.overCentavos, 55000, '₱550.00 to hand back');
  assert.equal(settleOutcome(BILL, ['1350.00']).shortCentavos, 10000);
  assert.equal(settleOutcome(BILL, ['1350.10', '99.90']).outcome, 'exact', 'centavos, not floating point');
});

test('a zero, negative or missing amount is not a transfer', () => {
  for (const amounts of [['0'], ['-5'], [''], [null], ['1350', 'abc']]) {
    assert.equal(settleOutcome(BILL, amounts).outcome, 'invalid', JSON.stringify(amounts));
  }
});

test('what a receipt owes back is the confirmed total less what it recorded, from the figures', () => {
  assert.equal(overpaidCentavos(['2000.00'], '1450.00'), 55000);
  assert.equal(overpaidCentavos(['1350.00', '200.00'], '1450.00'), 10000);
  assert.equal(overpaidCentavos(['1450.00'], '1450.00'), 0);
  assert.equal(overpaidCentavos(['1000.00'], '1450.00'), 0, 'never negative');
});

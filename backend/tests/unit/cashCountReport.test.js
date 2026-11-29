const test = require('node:test');
const assert = require('node:assert/strict');
const { summarisePeriod, dayOutcome, describeForLog } = require('../../src/utils/cashCountReport');

/* [1.177.0] The cash count in the Departments report: regular days and every irregular one. */
const TODAY = '2026-11-28';
const counted = (date, difference, extra = {}) => ({
  date, drawerKey: 'shared', drawerName: null, cash: 1450, recounts: 0, takenAfter: 0,
  count: { difference, counted: 1950 + difference, note: difference ? 'Gave wrong change' : null }, ...extra,
});
const uncounted = (date, extra = {}) => ({ date, drawerKey: 'shared', drawerName: null, cash: 900, recounts: 0, takenAfter: 0, count: null, ...extra });

test('each day is balanced, short, over, not counted, not yet counted, or before counting began', () => {
  assert.equal(dayOutcome(counted('2026-11-20', 0), TODAY), 'balanced');
  assert.equal(dayOutcome(counted('2026-11-20', -20), TODAY), 'short');
  assert.equal(dayOutcome(counted('2026-11-20', 5), TODAY), 'over');
  assert.equal(dayOutcome(uncounted('2026-11-20'), TODAY), 'not_counted');
  assert.equal(dayOutcome(uncounted(TODAY), TODAY), 'not_yet_counted');
  assert.equal(dayOutcome(uncounted('2026-10-01', { beforeCounting: true }), TODAY), 'before_counting');
});

test('the period adds up to the centavo, and lists every irregular day with why', () => {
  const days = [
    counted('2026-11-21', 0),
    counted('2026-11-24', -20.10),
    counted('2026-11-23', -0.20, { recounts: 1 }),
    counted('2026-11-22', 5),
    uncounted('2026-11-25'),
    counted('2026-11-26', 0, { takenAfter: 190 }),
    uncounted(TODAY),
  ];
  const superseded = [{ date: '2026-11-23', drawerKey: 'shared', counted: 1900, difference: -50, note: 'First count', countedBy: 'Joel', countedAt: 'x' }];
  const r = summarisePeriod(days, superseded, { today: TODAY, handedBack: { amount: 550, count: 1 } });

  assert.deepEqual(r.days.map((d) => d.date), ['2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', TODAY], 'oldest first');
  assert.equal(r.summary.shortDays, 2);
  assert.equal(r.summary.shortAmount, 20.30, '20.10 + 0.20, exactly');
  assert.equal(r.summary.overAmount, 5);
  assert.equal(r.summary.netDifference, -15.30);
  assert.equal(r.summary.balanced, 2);
  assert.equal(r.summary.notCounted, 1);
  assert.equal(r.summary.notYetCounted, 1, 'today is not yet an irregularity');
  assert.equal(r.summary.recountedDays, 1);
  assert.equal(r.summary.takenAfterDays, 1);
  assert.equal(r.summary.overpaymentsHandedBack, 550);

  assert.deepEqual(r.irregular.map((d) => [d.date, d.reasons]), [
    ['2026-11-22', ['Over']],
    ['2026-11-23', ['Short', 'Recounted (2 counts)']],
    ['2026-11-24', ['Short']],
    ['2026-11-25', ['Not counted']],
    ['2026-11-26', ['Cash taken after the count']],
  ]);
  assert.equal(r.irregular.find((d) => d.date === '2026-11-23').replacedCounts[0].note, 'First count', 'the recount history rides along');
});

test('the Activity Log line states what the report said', () => {
  const r = summarisePeriod([counted('2026-11-24', -20), uncounted('2026-11-25')], [], { today: TODAY });
  const line = describeForLog(r);
  assert.match(line, /1 short \(₱20\.00\)/);
  assert.match(line, /1 not counted/);
  assert.match(line, /Irregular: 2026-11-24: Short; 2026-11-25: Not counted\./);
  assert.match(describeForLog(null), /no takings permission/);
});

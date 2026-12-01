const test = require('node:test');
const assert = require('node:assert/strict');
const { ageOn, priorityReason } = require('../../src/utils/priority');
const { QUEUE_ORDER, QUEUE_KEY, compareQueue } = require('../../src/constants/queueOrder');

// Priority in the queue. [1.194.0] RA 9994, RA 10754, and pregnant patients (CHANGE 3).

test('a senior citizen is 60 or over on the day the visit joins the queue', () => {
  assert.equal(ageOn('1966-11-29', '2026-11-29'), 60);
  assert.equal(ageOn('1966-11-30', '2026-11-29'), 59);
  assert.equal(priorityReason({ birthdate: '1966-11-29', day: '2026-11-29' }), 'senior');
  assert.equal(priorityReason({ birthdate: '1966-11-30', day: '2026-11-29' }), null, 'the day before the 60th birthday');
});

test('a PWD ID on the record, or the desk recording a female patient as pregnant', () => {
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', pwdIdNumber: 'PWD-0457' }), 'pwd');
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', pwdIdNumber: '   ' }), null, 'a blank ID is no ID');
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', pregnant: true, sex: 'Female' }), 'pregnant');
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', pregnant: true, sex: 'Male' }), null, 'female patients only');
});

test('one reason is stamped, in the order senior, PWD, pregnant', () => {
  assert.equal(priorityReason({ birthdate: '1950-01-01', day: '2026-11-29', pwdIdNumber: 'PWD-1', pregnant: true, sex: 'Female' }), 'senior');
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', pwdIdNumber: 'PWD-1', pregnant: true, sex: 'Female' }), 'pwd');
});

test('the queue: priority first, then arrival, and the SQL says the same', () => {
  const at = (h, m) => new Date(2026, 10, 29, h, m).toISOString();
  const visits = [
    { id: 1, created_at: at(8, 0), priority_reason: null },
    { id: 2, created_at: at(8, 5), priority_reason: null },
    { id: 3, created_at: at(8, 20), priority_reason: 'senior' },
    { id: 4, created_at: at(8, 10), priority_reason: 'pwd' },
    { id: 5, created_at: at(8, 20), priority_reason: null },
  ];
  assert.deepEqual([...visits].sort(compareQueue).map((v) => v.id), [4, 3, 1, 2, 5]);
  assert.equal(QUEUE_ORDER('pv'), '(pv.priority_reason IS NULL), pv.created_at, pv.id');
  assert.equal(QUEUE_KEY('ahead'), '((ahead.priority_reason IS NULL), ahead.created_at, ahead.id)');
});

// [1.202.0] ASAP, the fourth reason: set by the desk with a reason, after the other three.
test('ASAP is the fourth reason, after senior, PWD and pregnant', () => {
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', asap: true }), 'asap');
  assert.equal(priorityReason({ birthdate: '1960-01-01', day: '2026-11-29', asap: true }), 'senior');
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29', pregnant: true, sex: 'Female', asap: true }), 'pregnant');
  assert.equal(priorityReason({ birthdate: '1990-01-01', day: '2026-11-29' }), null);
});

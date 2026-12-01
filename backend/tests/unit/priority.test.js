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

// [1.204.0] PRIORITY_REASONS had no reader and still said three reasons after ASAP became the fourth.
// Everything that names the reasons is held to it here.
const fs = require('node:fs');
const path = require('node:path');
const { PRIORITY_REASONS } = require('../../src/constants/queueOrder');
const { REASON_LABEL } = require('../../src/utils/priority');

test('the list of reasons is the whole list: ASAP included, and every reason has its words', () => {
  assert.deepEqual(PRIORITY_REASONS, ['senior', 'pwd', 'pregnant', 'asap']);
  assert.deepEqual(Object.keys(REASON_LABEL), PRIORITY_REASONS);
  for (const r of PRIORITY_REASONS) assert.ok(REASON_LABEL[r], `${r} has a label`);
});

test('the schema admits exactly the listed reasons', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../../../database/schema.sql'), 'utf8');
  const m = /chk_visits_priority_reason CHECK \(priority_reason IS NULL OR priority_reason IN \(([^)]*)\)\)/.exec(schema);
  assert.ok(m, 'the CHECK is in schema.sql');
  assert.deepEqual(m[1].split(',').map((s) => s.trim().replace(/'/g, '')), PRIORITY_REASONS);
});

test('the list is the stamp order: each reason wins over every reason after it', () => {
  const holds = {
    senior: { birthdate: '1950-01-01' },
    pwd: { pwdIdNumber: 'PWD-1' },
    pregnant: { pregnant: true, sex: 'Female' },
    asap: { asap: true },
  };
  assert.deepEqual(Object.keys(holds), PRIORITY_REASONS, 'a case for every reason');
  PRIORITY_REASONS.forEach((reason, i) => {
    const who = Object.assign({ birthdate: '1990-01-01', day: '2026-11-29' }, ...PRIORITY_REASONS.slice(i).map((r) => holds[r]));
    assert.equal(priorityReason(who), reason);
  });
});

test('an ASAP visit is ahead of a regular one that came earlier, like any other priority', () => {
  const at = (h, m) => new Date(2026, 10, 29, h, m).toISOString();
  const rows = [
    { id: 1, created_at: at(8, 0), priority_reason: null },
    { id: 2, created_at: at(9, 0), priority_reason: 'asap' },
    { id: 3, created_at: at(8, 30), priority_reason: 'pregnant' },
  ];
  assert.deepEqual([...rows].sort(compareQueue).map((v) => v.id), [3, 2, 1]);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSexLimit, blocks, packageSexLimit, reasonProblem, testsMessage, packageMessage, mixedMessage,
} = require('../../src/utils/sexLimit');

test('a limit is read from what a request sent, and nothing sent stays undefined', () => {
  assert.equal(parseSexLimit(undefined), undefined);
  assert.equal(parseSexLimit(null), null);
  assert.equal(parseSexLimit(''), null);
  assert.equal(parseSexLimit('Any'), null);
  assert.equal(parseSexLimit('female'), 'Female');
  assert.equal(parseSexLimit(' MALE '), 'Male');
  assert.throws(() => parseSexLimit('Other'), (e) => e.statusCode === 400);
});

test('a limit blocks only the other sex, and no limit blocks nobody', () => {
  assert.equal(blocks('Female', 'Male'), true);
  assert.equal(blocks('Female', 'Female'), false);
  assert.equal(blocks('Male', 'Female'), true);
  assert.equal(blocks(null, 'Male'), false);
  assert.equal(blocks(undefined, 'Female'), false);
});

test('a package takes the limit of any of its tests', () => {
  assert.deepEqual(packageSexLimit([{ sexLimit: null }, { sexLimit: null }]), { limit: null, mixed: false });
  assert.deepEqual(packageSexLimit([{ sexLimit: null }, { sex_limit: 'Female' }]), { limit: 'Female', mixed: false });
  assert.deepEqual(packageSexLimit([{ sexLimit: 'Female' }, { sexLimit: 'Female' }]), { limit: 'Female', mixed: false });
  assert.deepEqual(packageSexLimit([]), { limit: null, mixed: false });
});

test('a package\'s own limit counts with its tests\', and disagreeing with one is mixed [1.185.0]', () => {
  assert.deepEqual(packageSexLimit([{ sexLimit: null }], 'Female'), { limit: 'Female', mixed: false });
  assert.deepEqual(packageSexLimit([{ sexLimit: 'Female' }], 'Female'), { limit: 'Female', mixed: false });
  assert.deepEqual(packageSexLimit([{ sexLimit: 'Male' }], 'Female'), { limit: null, mixed: true });
  assert.deepEqual(packageSexLimit([{ sexLimit: null }], null), { limit: null, mixed: false });
  assert.equal(packageMessage({ pkg: { name: 'Well Woman' }, tests: [], limit: 'Female', patientName: 'Juan', sex: 'Male' }),
    "Well Woman is for female patients only, and Juan's record says male. A package is taken whole or not at all: choose the tests you need one at a time instead.");
});

test('a package holding a Female-only and a Male-only test is mixed, with no limit of its own', () => {
  assert.deepEqual(packageSexLimit([{ sexLimit: 'Female' }, { sexLimit: 'Male' }]), { limit: null, mixed: true });
  assert.match(mixedMessage({ female: ['Trans-vaginal (TVS)'], male: ['Scrotum'] }), /nobody could book it/);
});

test('a reason has to say something', () => {
  assert.match(reasonProblem(''), /at least 10/);
  assert.match(reasonProblem('   short   '), /at least 10/);
  assert.equal(reasonProblem('Doctor requested it; record sex being corrected'), null);
  assert.match(reasonProblem('x'.repeat(301)), /under 300/);
});

test('staff are asked for a reason; a patient is sent to the desk', () => {
  const tests = [{ name: 'Trans-vaginal (TVS)', sexLimit: 'Female' }];
  const staff = testsMessage({ tests, patientName: 'Juan Dela Cruz', sex: 'Male', staff: true });
  const patient = testsMessage({ tests, patientName: 'Juan Dela Cruz', sex: 'Male', staff: false });
  assert.match(staff, /is for female patients only, and Juan Dela Cruz's record says male/);
  assert.match(staff, /give the reason/);
  assert.match(patient, /front desk can correct it/);
  assert.doesNotMatch(patient, /reason/);
});

test('two tests read as one sentence', () => {
  const tests = [{ name: 'BPS', sexLimit: 'Female' }, { name: 'BPS w/ NST', sexLimit: 'Female' }];
  assert.match(testsMessage({ tests, patientName: 'Juan', sex: 'Male', staff: false }), /^BPS and BPS w\/ NST are for female/);
});

test('a package refusal says it is taken whole, and offers no reason to give', () => {
  const text = packageMessage({
    pkg: { name: 'Package E' }, tests: [{ name: 'Trans-vaginal (TVS)', sexLimit: 'Female' }], patientName: 'Juan', sex: 'Male',
  });
  assert.match(text, /Package E includes Trans-vaginal \(TVS\), which is for female patients only/);
  assert.match(text, /taken whole or not at all/);
  assert.doesNotMatch(text, /reason/);
});

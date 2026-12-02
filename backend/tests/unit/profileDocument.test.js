const test = require('node:test');
const assert = require('node:assert/strict');
const { documentKindFor, askFor, labelOf } = require('../../src/utils/profileDocument');

test('an adult shows a valid ID, from the 18th birthday on', () => {
  assert.equal(documentKindFor('2008-12-02', '2026-12-02'), 'valid_id');
  assert.equal(documentKindFor('1980-01-01', '2026-12-02'), 'valid_id');
});

test('a minor has a guardian consent form, up to the day before turning 18', () => {
  assert.equal(documentKindFor('2008-12-03', '2026-12-02'), 'guardian_consent');
  assert.equal(documentKindFor('2020-05-05', '2026-12-02'), 'guardian_consent');
});

test('an unreadable birthdate decides nothing', () => {
  assert.equal(documentKindFor('12/02/2008', '2026-12-02'), null);
  assert.equal(documentKindFor(null, '2026-12-02'), null);
});

test('each kind has its own request and label', () => {
  assert.match(askFor('valid_id'), /valid ID/);
  assert.match(askFor('guardian_consent'), /consent form/);
  assert.equal(labelOf('guardian_consent'), 'parent or guardian consent form');
});

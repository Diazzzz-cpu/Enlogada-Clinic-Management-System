const { test } = require('node:test');
const assert = require('node:assert/strict');
const { daysUntil, licenseState, licenseWarning } = require('../../src/utils/licenseExpiry');

test('days are counted on the calendar, across months and a leap day', () => {
  assert.equal(daysUntil('2026-12-01', '2026-11-29'), 2);
  assert.equal(daysUntil('2028-03-01', '2028-02-28'), 2);
  assert.equal(daysUntil('2026-11-28', '2026-11-29'), -1);
  assert.equal(daysUntil('not a date', '2026-11-29'), null);
});

test('warned at 90 and 30 days, and once expired', () => {
  const today = '2026-11-29';
  assert.equal(daysUntil('2027-02-28', today), 91);
  assert.equal(licenseState('2027-02-28', today), 'ok');
  assert.equal(licenseState('2027-02-27', today), 'within_90');
  assert.equal(licenseState('2026-12-29', today), 'within_30');
  assert.equal(licenseState('2026-12-30', today), 'within_90');
  assert.equal(licenseState('2026-11-28', today), 'expired');
});

test('the edges: 90 days is warned, 91 is not; 30 is the nearer warning', () => {
  const today = '2026-01-01';
  assert.equal(daysUntil('2026-04-01', today), 90);
  assert.equal(licenseState('2026-04-01', today), 'within_90');
  assert.equal(licenseState('2026-04-02', today), 'ok');
  assert.equal(daysUntil('2026-01-31', today), 30);
  assert.equal(licenseState('2026-01-31', today), 'within_30');
});

test('a licence is valid through its expiry date', () => {
  assert.equal(licenseState('2026-11-29', '2026-11-29'), 'within_30');
  assert.match(licenseWarning({ holderName: 'A', profession: 'RMT', expiresOn: '2026-11-29' }, '2026-11-29'), /expires today/);
});

test('the warning names the person, the profession and the date', () => {
  const lic = { holderName: 'Florence Mea D. Enlogada', profession: 'Medical Technologist', expiresOn: '2026-12-20' };
  assert.equal(licenseWarning(lic, '2026-11-29'),
    'Florence Mea D. Enlogada (Medical Technologist): the PRC licence expires on 2026-12-20, in 21 days.');
  assert.match(licenseWarning({ ...lic, expiresOn: '2026-11-28' }, '2026-11-29'), /expired on 2026-11-28, 1 day ago/);
  assert.equal(licenseWarning({ ...lic, expiresOn: '2027-06-01' }, '2026-11-29'), null);
});

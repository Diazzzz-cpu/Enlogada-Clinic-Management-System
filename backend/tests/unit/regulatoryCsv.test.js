const test = require('node:test');
const assert = require('node:assert/strict');
const { testsPerformedCsv, licenceRosterCsv } = require('../../src/utils/reportCsv');

// Regulatory reports as CSV. [1.197.0] A count is a number, a month is its own column, and the
// note saying it is not an official DOH form travels with the file.
const report = {
  year: 2026,
  note: 'Built from the clinic\'s own records; not an official DOH form.',
  departments: [{
    department: 'Xray',
    tests: [{ test: 'Chest PA', months: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0], total: 3 }],
    months: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0],
    total: 3,
  }],
};

test('tests performed: a section per department, twelve months, its total row last', () => {
  const csv = testsPerformedCsv(report, '2026-01-01', '2026-12-31');
  assert.match(csv, /Tests Performed, 2026/);
  assert.match(csv, /not an official DOH form/);
  assert.match(csv, /X-Ray/, 'the department is named for a person');
  assert.match(csv, /Service,Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sep,Oct,Nov,Dec,Total/);
  assert.match(csv, /Chest PA,1,0,0,0,0,0,0,0,0,0,2,0,3/);
  assert.match(csv, /Total,1,0,0,0,0,0,0,0,0,0,2,0,3/);
});

test('the licence roster: the date as written, expired in words', () => {
  const csv = licenceRosterCsv({
    note: 'Not an official DOH form.',
    licences: [{ holder: 'Ana Reyes', profession: 'Medical Technologist', licenseNumber: '0123456', expiresOn: '2025-03-01', state: 'expired', signsFor: ['Laboratory', 'Xray'] }],
  }, '2026-11-29', '2026-11-29');
  assert.match(csv, /Ana Reyes,Medical Technologist,0123456,2025-03-01,Yes,Laboratory; X-Ray/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalisePatientFields } = require('../../src/validations/patientFields');

/** What a patient record may say. [1.124.0] Each refusal is one a probe got past the API. */
const TODAY = '2026-10-16';
const ok = { firstName: ' Maria ', lastName: 'Santos', birthdate: '1980-04-04', sex: 'Female', contactNumber: '0917 123 4567' };

test('a real record passes, trimmed', () => {
  const out = normalisePatientFields(ok, TODAY);
  assert.equal(out.firstName, 'Maria');
  assert.equal(out.contactNumber, '0917 123 4567');
});

test('a birthdate that cannot be true is refused', () => {
  for (const birthdate of ['2026-11-01', '1800-01-01', '2020-02-30', 'yesterday']) {
    assert.throws(() => normalisePatientFields({ ...ok, birthdate }, TODAY), { statusCode: 400 }, birthdate);
  }
  assert.equal(normalisePatientFields({ ...ok, birthdate: TODAY }, TODAY).birthdate, TODAY, 'a newborn is fine');
});

test('a blank or overlong name, an unknown sex and a phone in words are refused', () => {
  for (const bad of [{ firstName: '   ' }, { lastName: 'A'.repeat(101) }, { firstName: {} }, { sex: 'Robot' }, { contactNumber: 'call me maybe' }]) {
    assert.throws(() => normalisePatientFields({ ...ok, ...bad }, TODAY), { statusCode: 400 }, JSON.stringify(bad).slice(0, 40));
  }
});

test('a name is letters, in any language, with what real names use', () => {
  for (const firstName of ['12345', '<script>alert(1)</script>', '😀😀', '---', '...']) {
    assert.throws(() => normalisePatientFields({ ...ok, firstName }, TODAY), { statusCode: 400 }, firstName);
  }
  for (const firstName of ['Ma. Teresa', "O'Brien", 'Niño', 'Dela Cruz-Reyes', 'Juan III', 'José (Jojo)', 'A']) {
    assert.equal(normalisePatientFields({ ...ok, firstName }, TODAY).firstName, firstName);
  }
});

test('a phone number has seven digits in it, not seven characters', () => {
  for (const contactNumber of ['-------', '(((((((', '123-456']) {
    assert.throws(() => normalisePatientFields({ ...ok, contactNumber }, TODAY), { statusCode: 400 }, contactNumber);
  }
  assert.equal(normalisePatientFields({ ...ok, contactNumber: '(088) 123-4567' }, TODAY).contactNumber, '(088) 123-4567');
});

test('a field left out stays left out', () => {
  assert.deepEqual(normalisePatientFields({ address: 'Bugo' }, TODAY), { address: 'Bugo' });
});

/* [1.174.0] The emergency contact is a name and a Philippine mobile number, both optional. */
const { isPhMobile, normalisePhoneNumber, splitEmergencyContact, normaliseAccountContact } = require('../../src/validations/phone');

test('an emergency contact number is 09 and nine more digits, or nothing', () => {
  for (const emergencyContactNumber of ['0917123456', '091712345678', '19171234567', '0917 123 4567', '+639171234567', '0917-123-4567', 'O9171234567', '09l71234567']) {
    assert.throws(() => normalisePatientFields({ ...ok, emergencyContactNumber }, TODAY), { statusCode: 400 }, emergencyContactNumber);
  }
  assert.equal(normalisePatientFields({ ...ok, emergencyContactNumber: '09171234567' }, TODAY).emergencyContactNumber, '09171234567');
  assert.equal(normalisePatientFields({ ...ok, emergencyContactNumber: '' }, TODAY).emergencyContactNumber, null, 'blank is stored as nothing');
  assert.equal(normalisePatientFields({ ...ok, emergencyContactNumber: '  ' }, TODAY).emergencyContactNumber, null);
});

test('an emergency contact name is optional, tidied and at most 100 characters', () => {
  assert.equal(normalisePatientFields({ ...ok, emergencyContactName: '  Maria   Santos ' }, TODAY).emergencyContactName, 'Maria Santos');
  assert.equal(normalisePatientFields({ ...ok, emergencyContactName: '' }, TODAY).emergencyContactName, null);
  assert.throws(() => normalisePatientFields({ ...ok, emergencyContactName: 'A'.repeat(101) }, TODAY), { statusCode: 400 });
  assert.equal('emergencyContactName' in normalisePatientFields(ok, TODAY), false, 'left out stays left out');
});

test('the same emergency number on two records is fine: only its format is checked', () => {
  const a = normalisePatientFields({ ...ok, emergencyContactNumber: '09171234567' }, TODAY);
  const b = normalisePatientFields({ ...ok, contactNumber: '09171234567', emergencyContactNumber: '09171234567' }, TODAY);
  assert.equal(a.emergencyContactNumber, b.emergencyContactNumber);
});

test('isPhMobile is exactly 11 digits starting 09', () => {
  assert.equal(isPhMobile('09171234567'), true);
  for (const v of ['', null, undefined, '9171234567', '0917123456', '08171234567', '0917123456a']) assert.equal(isPhMobile(v), false, String(v));
});

test('a number written any usual way normalises to the same digits', () => {
  for (const v of ['0917 123 4567', '0917-123-4567', '+63 917 123 4567', '639171234567', '(+63) 917.123.4567', '9171234567']) {
    assert.equal(normalisePhoneNumber(v), '09171234567', v);
  }
  assert.equal(normalisePhoneNumber('(088) 123-4567'), '0881234567', 'a landline keeps its digits');
  assert.equal(normalisePhoneNumber(''), '');
  assert.equal(normalisePhoneNumber(null), '');
});

test('the old one-box emergency contact splits into a name and a number, losing nothing', () => {
  assert.deepEqual(splitEmergencyContact('Maria Santos 0917 123 4567'), { name: 'Maria Santos', number: '09171234567' });
  assert.deepEqual(splitEmergencyContact('Maria Santos - +63 917-123-4567'), { name: 'Maria Santos', number: '09171234567' });
  assert.deepEqual(splitEmergencyContact('09171234567 (mother)'), { name: '(mother)', number: '09171234567' });
  assert.deepEqual(splitEmergencyContact('Juan (09181234567)'), { name: 'Juan', number: '09181234567' });
  assert.deepEqual(splitEmergencyContact('09171234567'), { name: null, number: '09171234567' });
  assert.deepEqual(splitEmergencyContact('Mama, 639171234567'), { name: 'Mama', number: '09171234567' });
  assert.deepEqual(splitEmergencyContact('Lola Ising'), { name: 'Lola Ising', number: null });
  assert.deepEqual(splitEmergencyContact('Tita 088 123 4567'), { name: 'Tita 088 123 4567', number: null }, 'a landline stays in the name');
  assert.deepEqual(splitEmergencyContact('trying'), { name: 'trying', number: null });
  assert.deepEqual(splitEmergencyContact('   '), { name: null, number: null });
  assert.deepEqual(splitEmergencyContact(null), { name: null, number: null });
  assert.deepEqual(splitEmergencyContact('Ref 091712345678'), { name: 'Ref 091712345678', number: null }, 'twelve digits are not a mobile number');
});

/* [1.174.0] An account's own number is compared and stored normalised; blank is NULL, never ''. */
test('an account contact number written three ways is one number', () => {
  const forms = ['0917 123 4567', '0917-123-4567', '+63 917 123 4567'].map(normaliseAccountContact);
  assert.deepEqual(forms, ['09171234567', '09171234567', '09171234567']);
});

test('a blank account number is null, so it is never a duplicate', () => {
  for (const v of ['', '   ', null, undefined]) assert.equal(normaliseAccountContact(v), null, JSON.stringify(v));
});

test('an account number that is not a phone number is refused, not normalised away', () => {
  for (const v of ['call me maybe', 'N/A', '123', '0917 123 4567 ext 2 and more digits']) {
    assert.throws(() => normaliseAccountContact(v), { statusCode: 400 }, v);
  }
  assert.equal(normaliseAccountContact('(088) 123-4567'), '0881234567', 'a landline is kept, as digits');
});

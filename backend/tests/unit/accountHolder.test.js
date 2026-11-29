const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  ageOn, birthdayOf, isAdult, holderRole, accountMayActFor, addProfileProblem, acceptProblem,
} = require('../../src/utils/accountHolder');

const TODAY = '2026-11-29';

test('age turns on the birthday itself, and 29 February is 1 March in other years', () => {
  assert.equal(ageOn('2008-11-29', TODAY), 18);
  assert.equal(ageOn('2008-11-30', TODAY), 17);
  assert.equal(isAdult('2008-11-29', TODAY), true);
  assert.equal(isAdult('2008-11-30', TODAY), false);
  assert.equal(birthdayOf('2008-02-29', 18), '2026-03-01');
  assert.equal(birthdayOf('2008-11-29', 18), '2026-11-29');
});

test('what a profile is to its account', () => {
  assert.equal(holderRole({ birthdate: '1990-01-01', account_relationship: 'self' }, TODAY), 'owner');
  assert.equal(holderRole({ birthdate: '2015-01-01', account_relationship: null }, TODAY), 'minor');
  assert.equal(holderRole({ birthdate: '1950-01-01', account_relationship: 'parent_guardian', account_consent_basis: 'responsible_for_patient' }, TODAY), 'responsible');
  assert.equal(holderRole({ birthdate: '1950-01-01', account_relationship: null }, TODAY), 'adult');
});

test('the account acts for its owner, its children and a patient who cannot decide, not another adult', () => {
  assert.equal(accountMayActFor({ birthdate: '1990-01-01', account_relationship: 'self' }, TODAY), true);
  assert.equal(accountMayActFor({ birthdate: '2015-01-01' }, TODAY), true);
  assert.equal(accountMayActFor({ birthdate: '1950-01-01', account_consent_basis: 'responsible_for_patient' }, TODAY), true);
  assert.equal(accountMayActFor({ birthdate: '1950-01-01' }, TODAY), false);
  // The day a child turns 18, the account stops acting for them.
  assert.equal(accountMayActFor({ birthdate: '2008-11-30' }, TODAY), true);
  assert.equal(accountMayActFor({ birthdate: '2008-11-29' }, TODAY), false);
});

test('adding a profile: the owner once, 18 or over by default; children freely; another adult never', () => {
  const owner = { birthdate: '1990-01-01', account_relationship: 'self' };
  assert.equal(addProfileProblem({ thisIsMe: true, birthdate: '1990-01-01', today: TODAY }), null);
  assert.match(addProfileProblem({ thisIsMe: true, birthdate: '1990-01-01', today: TODAY, existing: [owner] }), /already has your own profile/);
  assert.match(addProfileProblem({ thisIsMe: true, birthdate: '2010-01-01', today: TODAY }), /18 or over/);
  assert.equal(addProfileProblem({ thisIsMe: false, birthdate: '2015-06-01', today: TODAY, existing: [owner] }), null);
  assert.match(addProfileProblem({ thisIsMe: false, birthdate: '1960-06-01', today: TODAY, existing: [owner] }), /needs their own account/);
  assert.match(addProfileProblem({ thisIsMe: true, birthdate: '1990-01-01', today: TODAY, existing: [{ birthdate: '1955-01-01' }] }), /already has an adult profile/);
});

test('the owner\'s minimum age is the clinic\'s setting', () => {
  assert.equal(addProfileProblem({ thisIsMe: true, birthdate: '2006-01-01', today: TODAY, ownerMinAge: 18 }), null);
  assert.match(addProfileProblem({ thisIsMe: true, birthdate: '2006-01-01', today: TODAY, ownerMinAge: 21 }), /21 or over/);
});

test('accepting an invitation: an adult only as the owner, or a patient who cannot decide', () => {
  const adult = { birthdate: '1970-01-01' };
  const child = { birthdate: '2016-01-01' };
  const own = { relationship: 'self', consent_basis: 'own_address' };
  assert.equal(acceptProblem({ invitation: own, patient: adult, today: TODAY }), null);
  assert.match(acceptProblem({ invitation: own, patient: adult, today: TODAY, existing: [{ birthdate: '1990-01-01', account_relationship: 'self' }] }), /already has its own profile/);
  assert.match(acceptProblem({ invitation: { relationship: 'child', consent_basis: 'patient_in_person' }, patient: adult, today: TODAY }), /only go to their own account/);
  assert.equal(acceptProblem({ invitation: { relationship: 'child', consent_basis: 'responsible_for_patient' }, patient: adult, today: TODAY }), null);
  assert.equal(acceptProblem({ invitation: { relationship: 'parent_guardian', consent_basis: 'guardian_of_minor' }, patient: child, today: TODAY }), null);
});

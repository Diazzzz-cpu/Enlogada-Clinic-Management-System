/**
 * One adult per account: its owner. [1.187.0] Pure: no database, no clock of its own.
 *
 * From the capstone defense: an adult's health information needs that adult's own consent (RA 10173),
 * and the age of majority is 18. So a patient account holds at most one adult profile, the account
 * owner's own (`patients.account_relationship = 'self'`), plus any number of profiles under 18. An
 * adult profile that is not the owner is refused when added and when accepted; one already there (an
 * existing account, or a child who has turned 18) is unlinked by the daily job, and until then the
 * account cannot book, pay for or read results for that adult.
 *
 * One exception, kept from [1.136.0] at the desk only: an adult who cannot decide for themselves, whose
 * family member was invited as "responsible for the patient" (`account_consent_basis`).
 *
 * The owner's minimum age is a clinic setting (default 18), separate from ADULT_AGE, the law's.
 */

const ADULT_AGE = 18;
const RESPONSIBLE = 'responsible_for_patient';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Whole years from `birthdate` to `today`, both 'YYYY-MM-DD'. */
function ageOn(birthdate, today) {
  if (!DATE_ONLY.test(String(birthdate)) || !DATE_ONLY.test(String(today))) return null;
  const [by, bm, bd] = birthdate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  return age;
}

/** The date someone born on `birthdate` turns `years`, 'YYYY-MM-DD'. 29 February is 1 March in other years. */
function birthdayOf(birthdate, years) {
  const [y, m, d] = String(birthdate).split('-').map(Number);
  const dt = new Date(Date.UTC(y + years, m - 1, d));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

const isAdult = (birthdate, today) => {
  const age = ageOn(birthdate, today);
  return age !== null && age >= ADULT_AGE;
};

/**
 * What a profile is to the account holding it.
 * @param {{ birthdate: string, account_relationship?: string|null, account_consent_basis?: string|null }} profile
 * @returns {'owner'|'minor'|'responsible'|'adult'}
 */
function holderRole(profile, today) {
  if (profile.account_relationship === 'self') return 'owner';
  if (!isAdult(profile.birthdate, today)) return 'minor';
  if (profile.account_consent_basis === RESPONSIBLE) return 'responsible';
  return 'adult';
}

/** Whether the account may book, pay for and read results for this profile. */
const accountMayActFor = (profile, today) => holderRole(profile, today) !== 'adult';

/** The refusal for an adult who is not the account's owner. */
const adultNeedsOwnAccount = (name) =>
  `${name} is 18 or over, so their bookings, payments and results are theirs: they use their own account, or the clinic's front desk.`;

/**
 * Whether a profile may be added to an account, as one sentence, or null.
 *
 * @param {object} input
 * @param {boolean} input.thisIsMe       the account holder says the profile is their own
 * @param {string} input.birthdate       'YYYY-MM-DD'
 * @param {string} input.today           'YYYY-MM-DD'
 * @param {number} input.ownerMinAge     the clinic's setting
 * @param {Array<object>} input.existing the account's profiles now
 */
function addProfileProblem({ thisIsMe, birthdate, today, ownerMinAge = ADULT_AGE, existing = [] }) {
  const age = ageOn(birthdate, today);
  if (age === null) return 'Give the date of birth.';
  if (thisIsMe) {
    if (existing.some((p) => p.account_relationship === 'self')) {
      return 'This account already has your own profile. Add the others as the people you look after.';
    }
    if (age < ownerMinAge) {
      return `An account's own profile is for someone ${ownerMinAge} or over. A parent or guardian adds a child's profile from their own account.`;
    }
    if (existing.some((p) => holderRole(p, today) === 'adult')) {
      return 'This account already has an adult profile. Ask the clinic to sort it out before adding your own.';
    }
    return null;
  }
  if (age >= ADULT_AGE) {
    return 'Someone 18 or over needs their own account: their health information is theirs to share. They can sign up with their own email, or the clinic\'s front desk can help. An account can add children under 18.';
  }
  return null;
}

/**
 * Whether an invitation's record may join this account, as one sentence, or null. [1.187.0]
 * An adult joins only as the account's own record (relationship 'self', none yet), or under the
 * "cannot decide" exception.
 */
function acceptProblem({ invitation, patient, existing = [], today, ownerMinAge = ADULT_AGE }) {
  if (!isAdult(patient.birthdate, today)) return null;
  if (invitation.consent_basis === RESPONSIBLE) return null;
  if (invitation.relationship !== 'self') {
    return 'This record is of someone 18 or over, so it can only go to their own account. Ask the clinic for a new invitation to their own address.';
  }
  if (existing.some((p) => p.account_relationship === 'self')) {
    return 'This account already has its own profile, and an account holds one adult: its owner. Ask the clinic.';
  }
  if (existing.some((p) => holderRole(p, today) === 'adult')) {
    return 'This account already has an adult profile. Ask the clinic to sort it out first.';
  }
  if ((ageOn(patient.birthdate, today) ?? 0) < ownerMinAge) {
    return `An account's own profile is for someone ${ownerMinAge} or over.`;
  }
  return null;
}

module.exports = {
  ADULT_AGE, RESPONSIBLE, ageOn, birthdayOf, isAdult, holderRole, accountMayActFor, adultNeedsOwnAccount,
  addProfileProblem, acceptProblem,
};

const clinicSettingRepository = require('../repositories/clinicSettingRepository');
const { ForbiddenError } = require('../errors');
const { accountMayActFor, adultNeedsOwnAccount, holderRole } = require('../utils/accountHolder');

/**
 * One adult per account [1.187.0], at every door a patient account uses for a profile: booking,
 * moving or releasing a booking, adding tests, paying, an HMO claim, and reading results. Called right
 * after each door's own ownership check, so the two always travel together.
 *
 * Staff are never asked: the desk acts for anyone. The clinic's clock is pinned (environment.js), so
 * a stored DATE read with local getters is the date on the record.
 */

/** 'YYYY-MM-DD' from a DATE column (a Date at local midnight) or a string. */
const ymd = (value) => {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
};

const today = () => ymd(new Date());

const isPatientAccount = (user) => Boolean(user?.roles?.includes('Client'));

/** The clinic's settings for this rule, with the defaults the migration seeds. */
async function settings() {
  const num = async (key, fallback) => {
    const n = Number(await clinicSettingRepository.get(key));
    return Number.isInteger(n) && n > 0 ? n : fallback;
  };
  return {
    ownerMinAge: await num('account_owner_min_age', 18),
    noticeDays: await num('adult_unlink_notice_days', 30),
  };
}

/** The profile as the rules read it. */
const asProfile = (patient) => ({
  birthdate: ymd(patient.birthdate),
  account_relationship: patient.account_relationship ?? null,
  account_consent_basis: patient.account_consent_basis ?? null,
});

/**
 * Whether the rule has begun: accountTransition.js --confirm sets `one_adult_rule_since`. Until then
 * no account is held to it (no owner is marked yet, so every account's own adult profile would read
 * as "another adult"), and deploying the code changes nothing for patients.
 */
async function started() {
  return /^\d{4}-\d{2}-\d{2}$/.test(String((await clinicSettingRepository.get('one_adult_rule_since')) || ''));
}

/**
 * Refuses a patient account acting for an adult who is not its owner, once the rule has begun.
 * `details.adultRecord` lets the portal say it in words rather than as a failure.
 */
async function assertMayActFor(patient, requestingUser) {
  if (!isPatientAccount(requestingUser) || !patient) return;
  if (accountMayActFor(asProfile(patient), today())) return;
  if (!(await started())) return;
  const name = [patient.first_name, patient.last_name].filter(Boolean).join(' ') || 'This patient';
  const error = new ForbiddenError(adultNeedsOwnAccount(name));
  error.details = { adultRecord: true, patientId: patient.id };
  throw error;
}

/** True when a patient account may act for this profile (for lists that leave such profiles out). */
const mayActFor = (patient) => accountMayActFor(asProfile(patient), today());

module.exports = { settings, started, assertMayActFor, mayActFor, holderRoleOf: (p) => holderRole(asProfile(p), today()), ymd, today };

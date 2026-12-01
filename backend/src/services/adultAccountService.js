const db = require('../config/database');
const logger = require('../config/logger');
const adultAccountRepository = require('../repositories/adultAccountRepository');
const patientRepository = require('../repositories/patientRepository');
const patientInvitationRepository = require('../repositories/patientInvitationRepository');
const clinicSettingRepository = require('../repositories/clinicSettingRepository');
const auditService = require('./auditService');
const accountEmailService = require('./accountEmailService');
const accountHolderGuard = require('./accountHolderGuard');
const { holderRole } = require('../utils/accountHolder');
const { canonicalEmail } = require('../validations/email');

/**
 * One adult per patient account, kept by the server. [1.187.0]
 *
 * The daily sweep (jobs/adultAccountScheduler.js) does nothing until the rule has begun
 * (`one_adult_rule_since`, set by accountTransition.js --confirm). From then, each day it:
 *   1. marks an account's owner where it is plain: the only adult profile carrying the account's
 *      name. A record the desk renames to match is picked up the next day;
 *   2. schedules anyone turning 18 since the rule began to leave the account on their 18th birthday;
 *   3. [1.203.0] tells an account, once, 30 days before a patient on it turns 18 (noticeComingAdults,
 *      stamped patients.adult_soon_notice_sent_at): by email, with no name, saying the date and that
 *      the clinic can record the patient's own address;
 *   4. takes out every record whose time has come, once nothing is open for them (a visit being
 *      worked on, a booking to come, a proof or an HMO decision waiting), trying again each day.
 *
 * When a record is taken out (unlinkAsSystem), the account is told by email, with no name and no reason
 * beyond age. [1.203.0] The new adult is then invited to their own account, but only at an address
 * STAFF recorded on the record (patients.email_recorded_by: the desk's registration, the correction
 * dialog or an invitation; a patient editing their own profile clears it), and never at the account's
 * own address or a staff address (patientInvitationService.inviteNewAdult). Without such an address
 * nothing is sent to anyone new: the Desk's Today lists them as "Now 18, no account yet"
 * (patients.adult_unlinked_at) and the desk invites them when they come in.
 * From the 18th birthday the account already cannot book, pay or read results for them
 * (accountHolderGuard), however long the unlink waits.
 */
const ACTOR = 'System (one adult per account)';
const NOTE = 'Now 18 or over: an adult keeps their own account.';

const addDays = (ymd, n) => {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
};

class AdultAccountService {
  async ruleSince() {
    const v = await clinicSettingRepository.get('one_adult_rule_since');
    return /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
  }

  /** Takes one record out of its account, as the system. Returns true when it did. */
  async unlinkAsSystem(row) {
    const clearEmail = Boolean(row.email) && canonicalEmail(row.email) === canonicalEmail(row.account_email);
    const done = await db.withTransaction(async () => {
      await patientRepository.lockPatient(row.id);
      const now = await patientRepository.findPatientById(row.id);
      if (!now || String(now.user_id) !== String(row.user_id)) return null;
      // [1.203.0] Marked as taken out at 18, for the Desk's "Now 18, no account yet".
      const updated = await patientRepository.unlinkFromUser(row.id, row.user_id, { actorId: null, clearEmail, adult: true });
      if (!updated) return null;
      await patientInvitationRepository.revokeOpenForPatient(row.id, { actorId: null, reason: 'unlinked' });
      await auditService.log({
        actorName: ACTOR,
        action: 'patient.account_unlinked',
        entityType: 'patient',
        entityId: Number(row.id),
        description: `Took the record of ${row.first_name} ${row.last_name} (PT-${row.id}) out of the portal account ${row.account_email}. `
          + `Reason: one adult per account. "${NOTE}" Record email: ${clearEmail ? 'cleared (it was the account\'s address)' : 'unchanged'}.`,
      });
      return updated;
    });
    if (!done) return false;
    accountEmailService.sendAdultRecordUnlinked({ to: row.account_email, firstName: row.account_first_name })
      .then((r) => { if (r?.error) logger.warn(`Adult record unlinked notice could not be sent: ${r.error}`); })
      .catch((err) => logger.error('Adult record unlinked notice could not be sent', err));
    // [1.203.0] Their own account, where it can: an invitation to an address staff recorded on the record.
    // Without one nothing goes to anyone new, and the Desk's Today lists them.
    try {
      // Required here: patientInvitationService requires services this file's callers load first.
      const patientInvitationService = require('./patientInvitationService');
      const outcome = await patientInvitationService.inviteNewAdult(row.id, { accountEmail: row.account_email });
      if (outcome !== 'sent') logger.info(`New adult PT-${row.id} not invited automatically: ${outcome}`);
    } catch (err) {
      logger.error(`New adult PT-${row.id}: the invitation could not be sent`, err);
    }
    return true;
  }

  /**
   * [1.203.0] Thirty days before an 18th birthday, the account is told, once, with no name: the patient
   * turns 18 on that date and will need their own account, and the clinic can record their own address.
   */
  async noticeComingAdults({ onlyPatientId = null } = {}) {
    let told = 0;
    const due = (await adultAccountRepository.comingAdults(30))
      .filter((r) => onlyPatientId === null || Number(r.id) === Number(onlyPatientId));
    for (const row of due) {
      if (!(await adultAccountRepository.claimSoonNotice(row.id))) continue;
      const r = await accountEmailService.sendAdultSoon({ to: row.account_email, firstName: row.account_first_name, turns18On: row.turns_18_on })
        .catch((err) => ({ error: err.message }));
      if (r?.error || r?.missing) {
        await adultAccountRepository.releaseSoonNotice(row.id);
        logger.warn(`Turning-18 notice for PT-${row.id} could not be sent: ${r.error || 'mail not configured'}`);
        continue;
      }
      await auditService.log({
        actorName: ACTOR, action: 'patient.adult_soon_notice', entityType: 'patient', entityId: Number(row.id),
        description: `Told the account ${row.account_email} that a patient on it turns 18 on ${row.turns_18_on} (no name in the email).`,
      });
      told += 1;
    }
    return told;
  }

  /**
   * One sweep. Safe to run again: every step reads the records afresh. Does nothing at all until the
   * transition has been confirmed (accountTransition.js --confirm sets one_adult_rule_since), so the
   * server changes no account before someone has read the dry run.
   */
  async sweep() {
    const since = await this.ruleSince();
    if (!since) return { owners: 0, scheduled: 0, unlinked: 0, waiting: 0, notStarted: true };
    const owners = await adultAccountRepository.ownersByName({ apply: true });
    for (const o of owners) {
      await auditService.log({
        actorName: ACTOR, action: 'patient.account_owner_marked', entityType: 'patient', entityId: Number(o.id),
        description: `${o.first_name} ${o.last_name} (PT-${o.id}) marked as the account owner's own profile: the only adult carrying the account's name`,
      });
    }
    const scheduled = await adultAccountRepository.scheduleNewAdults(since);
    const soon = await this.noticeComingAdults();
    const { unlinked, waiting } = await this.processDue();
    return { owners: owners.length, scheduled: scheduled.length, soon, unlinked, waiting };
  }

  /**
   * Takes out each record whose time has come, once nothing is open for it. `onlyPatientId` limits it
   * to one record (scripts/e2eAdultUnlink.js, for a spec's own fixture).
   */
  async processDue({ onlyPatientId = null } = {}) {
    let unlinked = 0;
    let waiting = 0;
    const due = (await adultAccountRepository.dueUnlinks())
      .filter((r) => onlyPatientId === null || Number(r.id) === Number(onlyPatientId));
    for (const row of due) {
      // Asked again by the pure rule: the date in SQL and the record now.
      if (holderRole({ ...row, birthdate: row.birthdate_ymd }, accountHolderGuard.today()) !== 'adult') continue;
      const w = await patientRepository.findOpenWork(row.id);
      if (w.in_progress || w.unpaid_today || w.next_booking || w.pending_proof || w.pending_hmo) {
        waiting += 1;
        continue;
      }
      if (await this.unlinkAsSystem(row)) unlinked += 1;
    }
    return { unlinked, waiting };
  }

  /**
   * The one-time transition for accounts already holding other adults. Dry run unless `confirm`:
   * owners to mark, accounts with no owner, and each adult who is not an owner with what is open for
   * them. Confirmed: the rule begins today, owners are marked, and each such account is told once
   * that the record leaves after the notice period.
   */
  async transition({ confirm = false } = {}) {
    const { noticeDays } = await accountHolderGuard.settings();
    const today = accountHolderGuard.today();
    const removeOn = addDays(today, noticeDays);
    const owners = await adultAccountRepository.ownersByName({ apply: confirm });
    // A dry run reports what confirming would leave: the owners it would mark are not dependents.
    const marking = new Set(owners.map((o) => o.id));
    const markedAccounts = new Set(owners.map((o) => o.user_id));
    const withoutOwner = (await adultAccountRepository.accountsWithoutOwner()).filter((a) => !markedAccounts.has(a.id));
    const dependents = (await adultAccountRepository.adultDependents()).filter((d) => !marking.has(d.id));
    const report = { today, noticeDays, removeOn, owners, withoutOwner, dependents, noticed: 0 };
    if (!confirm) return report;

    if (!(await this.ruleSince())) await clinicSettingRepository.set('one_adult_rule_since', today, null);
    const told = new Set();
    for (const d of dependents.filter((x) => !x.adult_notice_sent_at && !x.due_on)) {
      await adultAccountRepository.setNotice(d.id, removeOn);
      await auditService.log({
        actorName: ACTOR, action: 'patient.adult_notice', entityType: 'patient', entityId: Number(d.id),
        description: `The account ${d.account_email} was told the record of ${d.first_name} ${d.last_name} (PT-${d.id}) leaves it on ${removeOn}: one adult per account`,
      });
      report.noticed += 1;
      if (told.has(d.account_email)) continue;
      told.add(d.account_email);
      const r = await accountEmailService.sendAdultRecordNotice({ to: d.account_email, firstName: d.account_first_name, removeOn });
      if (r?.error) logger.warn(`Adult record notice to ${d.account_email} could not be sent: ${r.error}`);
    }
    return report;
  }
}

module.exports = new AdultAccountService();

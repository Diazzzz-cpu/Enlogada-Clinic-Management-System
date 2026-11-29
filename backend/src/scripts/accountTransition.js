/**
 * [1.187.0] One adult per patient account: the one-time transition. Dry run by default.
 *
 *   node src/scripts/accountTransition.js            report only
 *   node src/scripts/accountTransition.js --confirm  apply
 *
 * Lists the accounts whose owner can be marked by name, the accounts with no owner, and every adult on
 * an account who is not its owner, with what is still open for them (bookings to come, money owed,
 * HMO decisions owed). Confirmed, the rule begins today (clinic setting one_adult_rule_since), owners
 * are marked, and each such account is told once that the record leaves it after
 * adult_unlink_notice_days (30 by default); the daily job then takes it out once nothing is open.
 * Run migrateOneAdultPerAccount.js first. Refuses NODE_ENV=production without --confirm-production.
 */

require('dotenv').config();
const adultAccountService = require('../services/adultAccountService');

const peso = (n) => `PHP ${Number(n || 0).toFixed(2)}`;

(async () => {
  try {
    const confirm = process.argv.includes('--confirm');
    if (confirm && process.env.NODE_ENV === 'production' && !process.argv.includes('--confirm-production')) {
      console.error('Production: add --confirm-production as well, once the dry run has been read.');
      process.exit(1);
    }
    const r = await adultAccountService.transition({ confirm });
    console.log(`\nOne adult per account, ${confirm ? 'APPLIED' : 'DRY RUN (pass --confirm to apply)'}, ${r.today}`);
    console.log(`Notice period: ${r.noticeDays} days, so records leave on ${r.removeOn} once nothing is open.\n`);

    console.log(`Owners marked by name (the only adult on the account carrying its name): ${r.owners.length}`);
    r.owners.forEach((o) => console.log(`  ${o.email || `account ${o.user_id}`}: ${o.first_name} ${o.last_name} (PT-${o.id})`));

    console.log(`\nAccounts with no owner's profile: ${r.withoutOwner.length}`);
    r.withoutOwner.forEach((a) => console.log(`  ${a.email} (${a.first_name} ${a.last_name}): ${a.profiles} profile(s), ${a.adults} adult(s)`));

    console.log(`\nAdults on an account who are not its owner: ${r.dependents.length}`);
    r.dependents.forEach((d) => {
      const open = [
        d.open_bookings ? `${d.open_bookings} booking(s) to come` : null,
        Number(d.unpaid_total) > 0 ? `${peso(d.unpaid_total)} unpaid` : null,
        d.hmo_pending ? `${d.hmo_pending} HMO decision(s) owed` : null,
      ].filter(Boolean).join(', ') || 'nothing open';
      const state = d.due_on ? `leaves ${d.due_on}` : 'no notice yet';
      console.log(`  ${d.account_email}: ${d.first_name} ${d.last_name} (PT-${d.id}), born ${d.birthdate}. ${open}. ${state}.`);
    });
    if (confirm) console.log(`\nAccounts told: records given notice ${r.noticed}.`);
    console.log('');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

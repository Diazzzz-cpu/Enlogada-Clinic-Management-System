/**
 * Resets one staff account's two-step sign-in from the server. [1.198.0]
 *
 * For a clinic with only one Super Admin, whose phone is lost: in the app a Super Admin's reset
 * needs a different Super Admin, and an Admin cannot reset one at all. Whoever can run this on the
 * server already holds the database, so it opens no door that was shut.
 *
 * The account sets the second step up again at its next sign-in, and every session it holds ends.
 * Logged in the Activity Log as the server's own action.
 *
 *   node src/scripts/resetTwoStep.js --email=owner@clinic.ph            (shows what it would do)
 *   node src/scripts/resetTwoStep.js --email=owner@clinic.ph --confirm  (does it)
 */
require('dotenv').config();
const db = require('../config/database');
const userRepository = require('../repositories/userRepository');
const twoStepRepository = require('../repositories/twoStepRepository');
const auditService = require('../services/auditService');

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

async function main() {
  const email = String(arg('email') || '').trim().toLowerCase();
  if (!email) {
    console.error('Name the account: --email=address');
    process.exit(1);
  }
  const user = await userRepository.findByEmail(email);
  if (!user) {
    console.error(`No account has the address ${email}.`);
    process.exit(1);
  }
  const roles = (user.roles || []).filter(Boolean);
  if (roles.length === 0 || roles.every((r) => r === 'Client')) {
    console.error(`${email} is a patient account; patients do not use two-step sign-in.`);
    process.exit(1);
  }
  const state = await twoStepRepository.findState(user.id);
  console.log(`\n  ${user.first_name} ${user.last_name} <${user.email}> (${roles.join(', ')})`);
  console.log(`  Two-step sign-in: ${state.two_step_enabled_at ? `set up ${new Date(state.two_step_enabled_at).toLocaleString()}` : 'not set up'}; ${state.recovery_left} recovery code(s) left`);

  if (!process.argv.includes('--confirm')) {
    console.log('\n  Dry run. Add --confirm to reset it: they set it up again at their next sign-in, and every session ends.\n');
    return;
  }
  await db.withTransaction(async () => {
    await twoStepRepository.reset(user.id);
    await userRepository.revokeSessions(user.id);
    await auditService.log({
      actorId: null,
      actorName: 'System (resetTwoStep.js on the server)',
      action: 'auth.two_step_reset',
      entityType: 'user',
      entityId: user.id,
      description: `Reset two-step sign-in for ${user.first_name} ${user.last_name} (${user.email}) from the server (resetTwoStep.js); every session they held was ended`,
    });
  });
  console.log('\n  Reset. They set up two-step sign-in again at their next sign-in.\n');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });

/**
 * The E2E suite's way through two-step sign-in. [1.198.0] FIXTURE ADDRESSES ONLY.
 *
 * The app has no bypass: no setting, no NODE_ENV, no header skips the second step. A spec signs in
 * the way a person does, password then code, and computes the code from the account's secret
 * (tests/e2e/helpers/twoStep.js). This script is how it knows the secret:
 *
 *   - an account with no second step set up is given the suite's KNOWN secret, as if it had
 *     enrolled with it (and no recovery codes);
 *   - an account already set up keeps its own, and this prints it, so a demo account the owner
 *     enrolled on a phone keeps working on that phone after a test run.
 *
 * Guards: NODE_ENV must not be 'production', and every address must be a fixture's
 * (@enlogada-e2e.test, or a seeded @enlogada.com account: utils/fixtureRecipient.js).
 *
 *   node src/scripts/e2eTwoStep.js --email=admin@enlogada.com,lab@enlogada.com
 *   node src/scripts/e2eTwoStep.js --email=… --reset    (back to not set up, fixtures only)
 *
 * Prints one JSON object: { "<email>": "<base32 secret>" | null }.
 */
require('dotenv').config();
const db = require('../config/database');
const { seal, open } = require('../utils/secretBox');
const { isFixtureRecipient } = require('../utils/fixtureRecipient');

// The suite's secret. Known to the suite, and only ever put on a fixture account.
const E2E_TWO_STEP_SECRET = 'KRUGS4ZANFZSA5DIMUQGKMRFEBZWKY3S';

const arg = (name) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};

async function main() {
  if (process.env.NODE_ENV === 'production') {
    console.error('two-step refused: NODE_ENV=production');
    process.exit(1);
  }
  const emails = String(arg('email') || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (emails.length === 0) {
    console.error('two-step refused: no --email');
    process.exit(1);
  }
  const foreign = emails.filter((e) => !isFixtureRecipient(e));
  if (foreign.length) {
    console.error(`two-step refused: not a fixture address: ${foreign.join(', ')}`);
    process.exit(1);
  }
  const reset = process.argv.includes('--reset');

  const out = {};
  for (const email of emails) {
    const { rows } = await db.query(
      'SELECT id, two_step_secret, two_step_enabled_at FROM users WHERE LOWER(email) = $1',
      [email]
    );
    const user = rows[0];
    if (!user) { out[email] = null; continue; }
    if (reset) {
      await db.query(
        `UPDATE users SET two_step_secret = NULL, two_step_pending_secret = NULL, two_step_enabled_at = NULL WHERE id = $1`,
        [user.id]
      );
      await db.query('DELETE FROM user_recovery_codes WHERE user_id = $1', [user.id]);
      out[email] = null;
      continue;
    }
    const own = user.two_step_enabled_at ? open(user.two_step_secret) : null;
    if (own) { out[email] = own; continue; }
    await db.query(
      `UPDATE users SET two_step_secret = $2, two_step_pending_secret = NULL, two_step_enabled_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [user.id, seal(E2E_TWO_STEP_SECRET)]
    );
    out[email] = E2E_TWO_STEP_SECRET;
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`two-step failed: ${err.message}`);
    process.exit(1);
  });

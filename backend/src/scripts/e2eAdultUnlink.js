/**
 * For specs only. [1.187.0] Makes one fixture record's unlink due today and runs the daily job's last
 * step for that record alone, so a spec can see a child who has turned 18 leave a guardian's account
 * without waiting for a birthday, or the job, or touching anyone else's records.
 *
 *   node src/scripts/e2eAdultUnlink.js --patient=123
 *
 * Refuses a record whose account is not a test address (@enlogada-e2e.test), and NODE_ENV=production.
 * Prints JSON: { unlinked, waiting }.
 */

require('dotenv').config();
const db = require('../config/database');
const adultAccountService = require('../services/adultAccountService');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1];

(async () => {
  try {
    if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run against NODE_ENV=production.');
    const id = Number(arg('patient'));
    if (!Number.isInteger(id)) throw new Error('Give --patient=<id>.');
    const { rows } = await db.query(
      'SELECT u.email FROM patients p JOIN users u ON u.id = p.user_id WHERE p.id = $1', [id]
    );
    if (!rows[0]) throw new Error(`PT-${id} is not on an account.`);
    if (!/@enlogada-e2e\.test$/i.test(rows[0].email)) throw new Error('Only a test account\'s record.');
    await db.query('UPDATE patients SET adult_unlink_due_on = CURRENT_DATE WHERE id = $1', [id]);
    console.log(JSON.stringify(await adultAccountService.processDue({ onlyPatientId: id })));
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

/**
 * For specs only. [1.187.0]
 *
 *   node src/scripts/e2eOneAdultRule.js --status                 { begun: true|false }
 *   node src/scripts/e2eOneAdultRule.js --turn-18 --patient=123  makes a fixture record 18 today
 *   node src/scripts/e2eOneAdultRule.js --soon --patient=123     18 in 20 days, and the 30-day notice for it [1.203.0]
 *
 * The rule begins only when accountTransition.js --confirm is run, which this never does: a spec that
 * needs the rule skips itself, saying so, until then. --turn-18 refuses a record whose account is not
 * a test address (@enlogada-e2e.test), and NODE_ENV=production.
 */

require('dotenv').config();
const db = require('../config/database');
const accountHolderGuard = require('../services/accountHolderGuard');

const arg = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1];

(async () => {
  try {
    if (process.env.NODE_ENV === 'production') throw new Error('Refusing to run against NODE_ENV=production.');
    if (process.argv.includes('--status')) {
      console.log(JSON.stringify({ begun: await accountHolderGuard.started() }));
      process.exit(0);
    }
    if (process.argv.includes('--turn-18')) {
      const id = Number(arg('patient'));
      const { rows } = await db.query('SELECT u.email FROM patients p JOIN users u ON u.id = p.user_id WHERE p.id = $1', [id]);
      if (!rows[0] || !/@enlogada-e2e\.test$/i.test(rows[0].email)) throw new Error('Only a test account\'s record.');
      await db.query("UPDATE patients SET birthdate = (CURRENT_DATE - INTERVAL '18 years')::date WHERE id = $1", [id]);
      console.log(JSON.stringify({ patientId: id }));
      process.exit(0);
    }
    // [1.203.0] Makes a fixture record turn 18 in 20 days and runs the 30-day notice for it alone.
    if (process.argv.includes('--soon')) {
      const id = Number(arg('patient'));
      const { rows } = await db.query('SELECT u.email FROM patients p JOIN users u ON u.id = p.user_id WHERE p.id = $1', [id]);
      if (!rows[0] || !/@enlogada-e2e\.test$/i.test(rows[0].email)) throw new Error('Only a test account\'s record.');
      await db.query("UPDATE patients SET birthdate = (CURRENT_DATE - INTERVAL '18 years' + INTERVAL '20 days')::date WHERE id = $1", [id]);
      const adultAccountService = require('../services/adultAccountService');
      console.log(JSON.stringify({ told: await adultAccountService.noticeComingAdults({ onlyPatientId: id }) }));
      process.exit(0);
    }
    throw new Error('Give --status, --turn-18 --patient=<id>, or --soon --patient=<id>.');
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

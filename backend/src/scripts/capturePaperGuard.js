/**
 * For frontend/scripts/capturePaperFigures.mjs: which of the named surnames are on file. [1.205.0]
 *
 * The paper's screenshots must show no real patient. The demo seed adds the clinic's three real
 * patients when their scans are in backend/seed-reports/, so the capture asks first and refuses to
 * run while any is a patient record. Reads only; prints one JSON array of the names found.
 *
 *   node src/scripts/capturePaperGuard.js --names=Capangpangan,Abao,Bultron
 */
require('dotenv').config();
const db = require('../config/database');

(async () => {
  const arg = process.argv.find((a) => a.startsWith('--names='));
  const names = arg ? arg.slice(8).split(',').map((n) => n.trim()).filter(Boolean) : [];
  const { rows } = await db.query(
    `SELECT DISTINCT first_name || ' ' || last_name AS name FROM patients
      WHERE lower(last_name) = ANY($1::text[])`,
    [names.map((n) => n.toLowerCase())]
  );
  process.stdout.write(`${JSON.stringify(rows.map((r) => r.name))}\n`);
  process.exit(0);
})().catch((err) => { console.error(err.message); process.exit(1); });

/**
 * [1.192.0] Arrival windows instead of appointment times. Schema and seeds; moving the bookings already
 * made onto their window's start is moveBookingsToWindows.js (dry run by default).
 *
 *   tests.estimated_minutes        how long a test takes, for booking capacity and for telling a patient
 *                                  how long their tests take (never the queue's wait). Seeded by name from
 *                                  the brief; a name it cannot match is reported and left empty (the
 *                                  department's default is used, utils/visitMinutes.js).
 *   tests.window_limit             NULL, 'morning' (morning windows only) or 'first' (the first window
 *                                  only). Seeded: FBS, Lipid Profile, Cholesterol only morning; OGTT first.
 *   window_booking_minutes         per department, the minutes of a full window open to bookings. Empty:
 *                                  the booking share of each window (40%), the rest held for walk-ins.
 *   clinic_settings                arrival_window_minutes 120, lunch_start 12:00, lunch_end 13:00,
 *                                  booking_share_percent 40, check_in_from_window_start off (built, left off).
 *
 *   node src/scripts/migrateArrivalWindows.js
 *   node src/scripts/migrateArrivalWindows.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

const SETTINGS = [
  ['arrival_window_minutes', '120'],
  ['lunch_start', '12:00'],
  ['lunch_end', '13:00'],
  ['booking_share_percent', '40'],
  ['check_in_from_window_start', 'off'], // built, left off: it would turn a patient away at the desk (run log)
];

// [category, name as the brief gives it, minutes]. Matched to a live test whose name is that name or
// starts with it followed by a space or "(" (the brief shortens "Pelvic Ultrasound" to "Pelvic").
// '*' is every other test of the category. HIV Screening is 10, the clinic's provisional answer.
const MINUTES = [
  ['Laboratory', 'OGTT 75g', 15],
  ['Laboratory', 'Clotting Time / Bleeding Time', 10],
  ['Laboratory', 'Stool Exam', 3],
  ['Laboratory', 'HIV Screening', 10],
  ['Laboratory', '*', 5],
  ['Ultrasound', 'Pelvic', 15],
  ['Ultrasound', 'Trans-vaginal', 20],
  ['Ultrasound', 'KUB / Prostate', 20],
  ['Ultrasound', 'HBT', 15],
  ['Ultrasound', 'Upper Abdomen', 20],
  ['Ultrasound', 'Lower Abdomen', 15],
  ['Ultrasound', 'Whole Abdomen', 30],
  ['Ultrasound', 'Liver / Biliary Tree', 15],
  ['Ultrasound', 'Thyroid', 15],
  ['Ultrasound', 'BPS', 30],
  ['Ultrasound', 'Chest Ultrasound', 15],
  ['Ultrasound', 'Transrectal', 20],
  ['Ultrasound', 'Scrotum', 15],
  ['Ultrasound', 'BPS w/ NST', 50],
  ['Xray', 'Chest PA', 5],
  ['Xray', 'Apico-Lordotic', 5],
  ['Xray', 'Thoraco-Lumbar APL', 12],
  ['Xray', 'Paranasal Sinuses', 15],
  ['Xray', 'Skull APL', 10],
  ['Xray', 'Abdomen', 10], // "both Abdomen tests"
  ['Xray', 'Cervical', 10],
  ['Xray', 'Thoracic Spine', 10],
  ['Xray', 'Lumbo-Sacral', 10],
  ['Xray', 'Lumbar Spine', 10],
  ['Xray', 'Shoulder', 10],
  ['Xray', 'Pelvis', 10],
  ['Xray', 'Thigh', 10],
  ['Xray', '*', 8],
];

const WINDOW_LIMITS = [
  ['Laboratory', 'Fasting Blood Sugar', 'morning'],
  ['Laboratory', 'Lipid Profile', 'morning'],
  ['Laboratory', 'Cholesterol only', 'morning'],
  ['Laboratory', 'OGTT 75g', 'first'],
];

const matches = (testName, given) => {
  const a = testName.toLowerCase();
  const b = given.toLowerCase();
  return a === b || a.startsWith(`${b} `) || a.startsWith(`${b}(`);
};

/** Each brief name to the live tests it matches: exactly one, or (for "Abdomen") the ones the brief means. */
function plan(tests) {
  const assigned = new Map();
  const report = { matched: [], unmatched: [], ambiguous: [], untouched: [] };
  for (const [category, given, minutes] of MINUTES.filter((m) => m[1] !== '*')) {
    const hits = tests.filter((t) => t.category === category && matches(t.name, given))
      // "BPS" also prefixes "BPS w/ NST"; the longer brief name decides that one.
      .filter((t) => !MINUTES.some(([c, g]) => c === category && g !== given && g.length > given.length && matches(t.name, g)));
    if (hits.length === 0) report.unmatched.push(`${category} · ${given}`);
    else if (hits.length > 1 && given !== 'Abdomen') report.ambiguous.push(`${category} · ${given}: ${hits.map((h) => h.name).join(', ')}`);
    else for (const t of hits) { assigned.set(t.id, minutes); report.matched.push(`${t.name} = ${minutes}`); }
  }
  for (const [category, , minutes] of MINUTES.filter((m) => m[1] === '*')) {
    for (const t of tests.filter((x) => x.category === category && !assigned.has(x.id))) {
      assigned.set(t.id, minutes);
      report.matched.push(`${t.name} = ${minutes} (every other ${category} test)`);
    }
  }
  report.untouched = tests.filter((t) => !assigned.has(t.id)).map((t) => `${t.category} · ${t.name}${t.is_active ? '' : ' (inactive)'}`);
  return { assigned, report };
}

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await db.withTransaction(async () => {
        await db.query('DROP TABLE IF EXISTS window_booking_minutes');
        await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_estimated_minutes');
        await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_window_limit');
        await db.query('ALTER TABLE tests DROP COLUMN IF EXISTS estimated_minutes, DROP COLUMN IF EXISTS window_limit');
        await db.query('DELETE FROM clinic_settings WHERE key = ANY($1)', [SETTINGS.map(([k]) => k)]);
      });
      console.log('\n  Rolled back: estimated minutes, window limits, booking minutes and the window settings are gone.\n');
      process.exit(0);
    }

    const result = await db.withTransaction(async () => {
      await db.query('ALTER TABLE tests ADD COLUMN IF NOT EXISTS estimated_minutes SMALLINT');
      await db.query('ALTER TABLE tests ADD COLUMN IF NOT EXISTS window_limit VARCHAR(10)');
      await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_estimated_minutes');
      await db.query('ALTER TABLE tests ADD CONSTRAINT chk_tests_estimated_minutes CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 1 AND 480)');
      await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_window_limit');
      await db.query("ALTER TABLE tests ADD CONSTRAINT chk_tests_window_limit CHECK (window_limit IS NULL OR window_limit IN ('morning', 'first'))");
      await db.query(`
        CREATE TABLE IF NOT EXISTS window_booking_minutes (
          category_id INT PRIMARY KEY,
          minutes_per_window SMALLINT NOT NULL,
          updated_by INT,
          updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT fk_window_booking_minutes_category FOREIGN KEY (category_id) REFERENCES test_categories(id) ON DELETE CASCADE,
          CONSTRAINT fk_window_booking_minutes_updated_by FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL,
          CONSTRAINT chk_window_booking_minutes CHECK (minutes_per_window BETWEEN 0 AND 1440)
        )`);
      for (const [key, value] of SETTINGS) {
        await db.query('INSERT INTO clinic_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, value]);
      }

      const { rows: tests } = await db.query(
        `SELECT t.id, t.name, t.is_active, tc.name AS category, t.estimated_minutes
           FROM tests t JOIN test_categories tc ON tc.id = t.category_id
          WHERE t.name NOT LIKE 'E2E %'`
      );
      const { assigned, report } = plan(tests);
      let seeded = 0;
      for (const [id, minutes] of assigned) {
        // Only a test with no estimate yet: running again never undoes an edit on Services Catalog.
        const { rowCount } = await db.query('UPDATE tests SET estimated_minutes = $2 WHERE id = $1 AND estimated_minutes IS NULL', [id, minutes]);
        seeded += rowCount;
      }
      const limits = [];
      for (const [category, given, limit] of WINDOW_LIMITS) {
        const hits = tests.filter((t) => t.category === category && matches(t.name, given));
        if (hits.length !== 1) { report.unmatched.push(`window limit: ${category} · ${given} (${hits.length} found)`); continue; }
        const { rowCount } = await db.query('UPDATE tests SET window_limit = $2 WHERE id = $1 AND window_limit IS NULL', [hits[0].id, limit]);
        limits.push(`${hits[0].name}: ${limit === 'first' ? 'first window only' : 'morning windows only'}${rowCount ? '' : ' (already set)'}`);
      }
      return { report, seeded, limits };
    });

    const { report, seeded, limits } = result;
    console.log('\n  Arrival windows: schema in place.');
    console.log(`  Estimated minutes written: ${seeded} (only tests that had none).`);
    console.log(`  Matched (${report.matched.length}):\n    ${report.matched.join('\n    ')}`);
    console.log(`  Window limits:\n    ${limits.join('\n    ')}`);
    console.log(`  Brief names not found (left empty): ${report.unmatched.length ? `\n    ${report.unmatched.join('\n    ')}` : 'none'}`);
    console.log(`  Ambiguous (left empty): ${report.ambiguous.length ? `\n    ${report.ambiguous.join('\n    ')}` : 'none'}`);
    console.log(`  Tests the brief does not name (they use the department default): ${report.untouched.length ? `\n    ${report.untouched.join('\n    ')}` : 'none'}\n`);
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

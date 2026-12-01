/**
 * [1.202.0] The clinic's answers of 30 Nov 2026 (docs/ROUND2_BRIEF.md, Part A). Schema and seeds:
 *
 *   tests.result_minutes            how long until a test's RESULT is ready (not the time in the room,
 *                                   which is estimated_minutes and is not touched). Seeded by name, as
 *                                   migrateArrivalWindows.js matched names; unmatched names are listed.
 *   tests.window_limit              'morning' for all blood chemistry: RBS, HbA1c, Creatinine, BUA, BUN, SGPT
 *                                   join FBS, Lipid Profile and Cholesterol only. OGTT 75g stays 'first'.
 *   test_packages.sex_limit         'Female' on every package ("for pregnant patients only").
 *   clinic_settings                 last_arrival_time 15:30, arrival_lead_minutes 20, booking_share_percent
 *                                   40 -> 80 ("2 patients in 10 walk in"); check_in_from_window_start removed
 *                                   (nobody is turned away for the time they came).
 *   appointments.arrival_acknowledged_at   the patient's tick: "I will be at the clinic by ...".
 *   patient_visits.asap_*           the fourth priority reason, set by the desk with a typed reason.
 *   patients.senior_id_*            the senior citizen ID number, noted at the desk like the PWD ID.
 *   test_results.collected_*        who collected a printed report (the patient or a representative)
 *                                   and that the receipt was shown.
 *
 *   node src/scripts/migrateClinicAnswers.js
 *   node src/scripts/migrateClinicAnswers.js --rollback
 */

require('dotenv').config();
const db = require('../config/database');

// [category, name as the clinic gives it, minutes]. '*' is every other test of the category.
const RESULT_MINUTES = [
  ['Laboratory', 'CBC', 60], ['Laboratory', 'Complete Blood Count', 60],
  ['Laboratory', 'Blood Typing', 60], ['Laboratory', 'CT BT', 60], ['Laboratory', 'Clotting Time / Bleeding Time', 60],
  ['Laboratory', 'Urinalysis', 60], ['Laboratory', 'Stool Exam', 60], ['Laboratory', 'Hepatitis B Screening', 60],
  ['Laboratory', 'VDRL / Syphilis', 60],
  ['Laboratory', 'FBS', 120], ['Laboratory', 'Fasting Blood Sugar', 120], ['Laboratory', 'RBS', 120],
  ['Laboratory', 'Random Blood Sugar', 120], ['Laboratory', 'HbA1c', 120], ['Laboratory', 'Creatinine', 120],
  ['Laboratory', 'BUA', 120], ['Laboratory', 'Blood Uric Acid', 120], ['Laboratory', 'BUN', 120],
  ['Laboratory', 'Blood Urea Nitrogen', 120], ['Laboratory', 'Cholesterol only', 120], ['Laboratory', 'SGPT', 120],
  ['Laboratory', 'T3', 120], ['Laboratory', 'T4', 120], ['Laboratory', 'FT3', 120], ['Laboratory', 'FT4', 120],
  ['Laboratory', 'HIV Screening', 120],
  ['Laboratory', 'Lipid Profile', 180], ['Laboratory', 'OGTT 75g', 180], ['Laboratory', 'TSH', 180],
  ['Ultrasound', 'Pelvic', 60], ['Ultrasound', 'Trans-vaginal', 60], ['Ultrasound', 'KUB / Prostate', 60],
  ['Ultrasound', 'HBT', 60], ['Ultrasound', 'Upper Abdomen', 60], ['Ultrasound', 'Lower Abdomen', 60],
  ['Ultrasound', 'Liver / Biliary Tree', 60], ['Ultrasound', 'Thyroid', 60],
  ['Ultrasound', 'Whole Abdomen', 120], ['Ultrasound', 'BPS', 120], ['Ultrasound', 'Chest Ultrasound', 120],
  ['Ultrasound', 'Transrectal', 120], ['Ultrasound', 'Scrotum', 120], ['Ultrasound', 'BPS w/ NST', 120],
  ['Xray', 'Forearm APL', 180], ['Xray', 'Hand / Wrist APL', 180],
  ['Xray', '*', 120],
];

// The clinic's names, each of which must find a test (the long forms above are aliases of the short ones).
const CLINIC_NAMES = [
  'CBC', 'Blood Typing', 'CT BT', 'Urinalysis', 'Stool Exam', 'Hepatitis B Screening', 'VDRL / Syphilis',
  'FBS', 'RBS', 'HbA1c', 'Creatinine', 'BUA', 'BUN', 'Cholesterol only', 'SGPT', 'T3', 'T4', 'FT3', 'FT4',
  'HIV Screening', 'Lipid Profile', 'OGTT 75g', 'TSH',
  'Pelvic', 'Trans-vaginal', 'KUB / Prostate', 'HBT', 'Upper Abdomen', 'Lower Abdomen', 'Liver / Biliary Tree',
  'Thyroid', 'Whole Abdomen', 'BPS', 'Chest Ultrasound', 'Transrectal', 'Scrotum', 'BPS w/ NST',
  'Forearm APL', 'Hand / Wrist APL',
];

// Blood chemistry, morning windows only. FBS, Lipid Profile and Cholesterol only were set by [1.192.0].
const MORNING = ['RBS', 'HbA1c', 'Creatinine', 'BUA', 'BUN', 'SGPT'];

const SETTINGS = [['last_arrival_time', '15:30'], ['arrival_lead_minutes', '20']];

/** A test's name matches a given name: equal, starts with it and a space or "(", or holds "(NAME)". */
const matches = (testName, given) => {
  const a = testName.toLowerCase();
  const b = given.toLowerCase();
  return a === b || a.startsWith(`${b} `) || a.startsWith(`${b}(`) || a.includes(`(${b})`);
};

function plan(tests) {
  const assigned = new Map();
  const unmatched = [];
  const named = RESULT_MINUTES.filter((m) => m[1] !== '*');
  for (const [category, given, minutes] of named) {
    const hits = tests.filter((t) => t.category === category && matches(t.name, given))
      // "BPS" also prefixes "BPS w/ NST"; the longer name decides that one.
      .filter((t) => !named.some(([c, g]) => c === category && g !== given && g.length > given.length && g.toLowerCase().startsWith(given.toLowerCase()) && matches(t.name, g)));
    for (const t of hits) assigned.set(t.id, minutes);
  }
  for (const given of CLINIC_NAMES) {
    if (!tests.some((t) => matches(t.name, given))) unmatched.push(given);
  }
  for (const [category, , minutes] of RESULT_MINUTES.filter((m) => m[1] === '*')) {
    for (const t of tests.filter((x) => x.category === category && !assigned.has(x.id))) assigned.set(t.id, minutes);
  }
  const untouched = tests.filter((t) => !assigned.has(t.id)).map((t) => `${t.category} · ${t.name}${t.is_active ? '' : ' (inactive)'}`);
  return { assigned, unmatched, untouched };
}

async function rollback() {
  await db.withTransaction(async () => {
    await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_result_minutes');
    await db.query('ALTER TABLE tests DROP COLUMN IF EXISTS result_minutes');
    const { rows } = await db.query(
      `SELECT t.id, t.name FROM tests t JOIN test_categories tc ON tc.id = t.category_id
        WHERE tc.name = 'Laboratory' AND t.window_limit = 'morning'`
    );
    for (const t of rows) {
      if (MORNING.some((m) => matches(t.name, m))) await db.query('UPDATE tests SET window_limit = NULL WHERE id = $1', [t.id]);
    }
    await db.query("UPDATE test_packages SET sex_limit = NULL WHERE sex_limit = 'Female'");
    await db.query("UPDATE clinic_settings SET value = '40' WHERE key = 'booking_share_percent' AND value = '80'");
    await db.query("INSERT INTO clinic_settings (key, value) VALUES ('check_in_from_window_start', 'off') ON CONFLICT (key) DO NOTHING");
    await db.query('DELETE FROM clinic_settings WHERE key = ANY($1)', [SETTINGS.map(([k]) => k)]);
    await db.query('ALTER TABLE appointments DROP COLUMN IF EXISTS arrival_acknowledged_at');
    await db.query("ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS chk_visits_priority_reason");
    await db.query("UPDATE patient_visits SET priority_reason = NULL, priority_set_by = NULL, priority_set_at = NULL WHERE priority_reason = 'asap'");
    await db.query("ALTER TABLE patient_visits ADD CONSTRAINT chk_visits_priority_reason CHECK (priority_reason IS NULL OR priority_reason IN ('senior', 'pwd', 'pregnant'))");
    await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS fk_visits_asap_set_by');
    await db.query('ALTER TABLE patient_visits DROP COLUMN IF EXISTS asap_reason, DROP COLUMN IF EXISTS asap_set_by, DROP COLUMN IF EXISTS asap_set_at');
    await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_senior_id_set_by');
    await db.query('ALTER TABLE patients DROP COLUMN IF EXISTS senior_id_number, DROP COLUMN IF EXISTS senior_id_set_by, DROP COLUMN IF EXISTS senior_id_set_at');
    await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS fk_test_results_collected_recorded_by');
    await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS chk_test_results_collected');
    await db.query(`ALTER TABLE test_results DROP COLUMN IF EXISTS collected_at, DROP COLUMN IF EXISTS collected_by_patient,
                    DROP COLUMN IF EXISTS collected_by_name, DROP COLUMN IF EXISTS collected_receipt_shown,
                    DROP COLUMN IF EXISTS collected_recorded_by`);
  });
  console.log('\n  Rolled back [1.202.0]: result times, the six morning limits, the packages\' Female limit, the arrival');
  console.log('  settings (booking share back to 40, check-in setting back, off), the arrival tick, ASAP, senior ID and');
  console.log('  collection columns are gone.\n');
}

(async () => {
  try {
    if (process.argv.includes('--rollback')) {
      await rollback();
      process.exit(0);
    }

    const out = await db.withTransaction(async () => {
      // A1: the time to the result.
      await db.query('ALTER TABLE tests ADD COLUMN IF NOT EXISTS result_minutes SMALLINT');
      await db.query('ALTER TABLE tests DROP CONSTRAINT IF EXISTS chk_tests_result_minutes');
      await db.query('ALTER TABLE tests ADD CONSTRAINT chk_tests_result_minutes CHECK (result_minutes IS NULL OR result_minutes BETWEEN 1 AND 1440)');
      const { rows: tests } = await db.query(
        `SELECT t.id, t.name, t.is_active, tc.name AS category
           FROM tests t JOIN test_categories tc ON tc.id = t.category_id
          WHERE t.name NOT LIKE 'E2E %'`
      );
      const { assigned, unmatched, untouched } = plan(tests);
      let seeded = 0;
      for (const [id, minutes] of assigned) {
        // Only a test with none yet: running again never undoes an edit on Services Catalog.
        const { rowCount } = await db.query('UPDATE tests SET result_minutes = $2 WHERE id = $1 AND result_minutes IS NULL', [id, minutes]);
        seeded += rowCount;
      }

      // A2: blood chemistry in the morning windows.
      const morning = [];
      for (const given of MORNING) {
        const hits = tests.filter((t) => t.category === 'Laboratory' && matches(t.name, given));
        if (hits.length !== 1) { unmatched.push(`morning window: ${given} (${hits.length} found)`); continue; }
        const { rowCount } = await db.query('UPDATE tests SET window_limit = \'morning\' WHERE id = $1 AND window_limit IS NULL', [hits[0].id]);
        morning.push(`${hits[0].name}${rowCount ? '' : ' (already limited)'}`);
      }

      // A4: every package is for pregnant patients. Refused when a package holds a Male-only test.
      const { rows: mixed } = await db.query(
        `SELECT DISTINCT p.name FROM test_packages p
           JOIN test_package_items i ON i.package_id = p.id JOIN tests t ON t.id = i.test_id
          WHERE t.sex_limit = 'Male'`
      );
      if (mixed.length) throw new Error(`Not changed: ${mixed.map((m) => m.name).join(', ')} holds a test for male patients.`);
      const { rowCount: packages } = await db.query("UPDATE test_packages SET sex_limit = 'Female' WHERE sex_limit IS NULL");

      // A0, A2, A3: settings.
      for (const [key, value] of SETTINGS) {
        await db.query('INSERT INTO clinic_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, value]);
      }
      await db.query(
        `INSERT INTO clinic_settings (key, value) VALUES ('booking_share_percent', '80')
         ON CONFLICT (key) DO UPDATE SET value = '80' WHERE clinic_settings.value = '40'`
      );
      await db.query("DELETE FROM clinic_settings WHERE key = 'check_in_from_window_start'");
      await db.query('ALTER TABLE appointments ADD COLUMN IF NOT EXISTS arrival_acknowledged_at TIMESTAMP');

      // A4: ASAP.
      await db.query(`ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS asap_reason VARCHAR(300),
                      ADD COLUMN IF NOT EXISTS asap_set_by INT, ADD COLUMN IF NOT EXISTS asap_set_at TIMESTAMP`);
      await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS fk_visits_asap_set_by');
      await db.query('ALTER TABLE patient_visits ADD CONSTRAINT fk_visits_asap_set_by FOREIGN KEY (asap_set_by) REFERENCES users(id) ON DELETE SET NULL');
      await db.query('ALTER TABLE patient_visits DROP CONSTRAINT IF EXISTS chk_visits_priority_reason');
      await db.query("ALTER TABLE patient_visits ADD CONSTRAINT chk_visits_priority_reason CHECK (priority_reason IS NULL OR priority_reason IN ('senior', 'pwd', 'pregnant', 'asap'))");

      // A5: the senior ID number on the record.
      await db.query(`ALTER TABLE patients ADD COLUMN IF NOT EXISTS senior_id_number VARCHAR(50),
                      ADD COLUMN IF NOT EXISTS senior_id_set_by INT, ADD COLUMN IF NOT EXISTS senior_id_set_at TIMESTAMP`);
      await db.query('ALTER TABLE patients DROP CONSTRAINT IF EXISTS fk_patients_senior_id_set_by');
      await db.query('ALTER TABLE patients ADD CONSTRAINT fk_patients_senior_id_set_by FOREIGN KEY (senior_id_set_by) REFERENCES users(id) ON DELETE SET NULL');

      // A5: who collected a printed report.
      await db.query(`ALTER TABLE test_results ADD COLUMN IF NOT EXISTS collected_at TIMESTAMP,
                      ADD COLUMN IF NOT EXISTS collected_by_patient BOOLEAN,
                      ADD COLUMN IF NOT EXISTS collected_by_name VARCHAR(120),
                      ADD COLUMN IF NOT EXISTS collected_receipt_shown BOOLEAN,
                      ADD COLUMN IF NOT EXISTS collected_recorded_by INT`);
      await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS fk_test_results_collected_recorded_by');
      await db.query('ALTER TABLE test_results ADD CONSTRAINT fk_test_results_collected_recorded_by FOREIGN KEY (collected_recorded_by) REFERENCES users(id) ON DELETE SET NULL');
      await db.query('ALTER TABLE test_results DROP CONSTRAINT IF EXISTS chk_test_results_collected');
      await db.query(`ALTER TABLE test_results ADD CONSTRAINT chk_test_results_collected CHECK (
                        collected_at IS NULL OR (collected_by_patient IS NOT NULL AND collected_receipt_shown IS NOT NULL
                          AND (collected_by_patient OR NULLIF(TRIM(collected_by_name), '') IS NOT NULL)))`);

      const { rows: share } = await db.query("SELECT value FROM clinic_settings WHERE key = 'booking_share_percent'");
      return { seeded, unmatched, untouched, morning, packages, share: share[0]?.value };
    });

    console.log('\n  [1.202.0] The clinic\'s answers: schema in place.');
    console.log(`  Result times written: ${out.seeded} (only tests that had none).`);
    console.log(`  Clinic names not found: ${out.unmatched.length ? `\n    ${out.unmatched.join('\n    ')}` : 'none'}`);
    console.log(`  Tests with no result time (they use TURNAROUND_TARGETS): ${out.untouched.length ? `\n    ${out.untouched.join('\n    ')}` : 'none'}`);
    console.log(`  Morning windows only: ${out.morning.join(', ')}`);
    console.log(`  Packages marked Female: ${out.packages}`);
    console.log(`  Booking share: ${out.share}%\n`);
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

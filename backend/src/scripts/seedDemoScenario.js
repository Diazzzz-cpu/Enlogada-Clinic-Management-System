/**
 * Seeds a realistic clinic dataset — enough for every role to have real work on screen, and
 * enough history behind it that the reporting screens have something to plot.
 *
 * Built for demonstrating and manually exercising the system after `resetDemoData.js`.
 *
 * Two passes, for a reason:
 *
 *   TODAY goes through the real HTTP API. Queue numbers, receipt numbers, ticket-release gating,
 *   discount arithmetic and status transitions are all produced by the same code paths a real
 *   visit uses. Seeding straight into the tables would create rows the application itself could
 *   never have produced, which is exactly the kind of test data that makes a demo lie.
 *
 *   HISTORY is created the same way and then BACKDATED with a direct UPDATE, because the API
 *   always stamps the current time and there is no legitimate endpoint that says "this happened
 *   last Tuesday". Without history the revenue trend, the staff-workload report and the
 *   date-range screens are all empty, which makes them look broken rather than new.
 *
 * What it creates reads like a real week at a clinic in Bugo, Cagayan de Oro. [1.89.0]
 *   - The people are invented and ordinary. Each has ONE patient record, and a returning patient
 *     comes back to it rather than being registered again, which Patient Records would show.
 *   - Addresses are barangays around the clinic, and every patient has a number of their own.
 *   - Every result form is filled in, inside the clinic's own printed reference ranges, and every
 *     imaging study carries a written report ending in its impression. A handful are abnormal, as
 *     a real week's are.
 *   - Today's visits are spread across the clinic's day in the order they arrived, so the waits
 *     and turnaround read as minutes rather than "0m".
 *   No patient has an email address, so nothing this script does can send one.
 *
 * Why this matters day to day: every "today" screen — the active queue, today's collections, the
 * modality worklists — filters on the current date. Seed on Monday and demo on Tuesday and they
 * are all legitimately empty. Re-run this before a demo; it only ever adds, so pair it with
 * `resetDemoData.js --confirm` for a clean slate.
 *
 * Requires both dev servers running.
 *   node src/scripts/seedDemoScenario.js
 */
const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const { DENOMINATIONS } = require('../utils/cashCount');
const { LAB_FIELD_SETS, SIGNATORIES } = require('../constants/labResultForms');
// [1.125.0] The demo's reports are drawn on the clinic's own form, not as a page of text.
const { renderClinicReport } = require('./demoReportPdf');
const { doctorRequestPdf } = require('./demoDoctorRequestPdf');
const { findMissingDemoFiles } = require('./repairMissingDemoFiles');
const { buildConsentFormPdf } = require('../utils/consentFormPdf');
// The vocabulary, not a copy of it: a seeder that invents a method the CHECK constraint
// rejects fails halfway through, leaving a half-built demo. [1.33.0]
const { COUNTER_METHODS, CASH_METHOD } = require('../constants/paymentMethods');
const logger = require('../config/logger');
const { open: openSecret } = require('../utils/secretBox');
const { totp } = require('../utils/totp');
const { isFixtureRecipient } = require('../utils/fixtureRecipient');

const API = process.env.E2E_API_URL ? `${process.env.E2E_API_URL}/api` : 'http://localhost:5000/api';
const PASSWORD = 'Password123!';

const STAFF = {
  receptionist: 'receptionist@enlogada.com',
  cashier: 'cashier@enlogada.com',
  lab: 'lab@enlogada.com',
  xray: 'xray@enlogada.com',
  ultrasound: 'ultrasound@enlogada.com',
  admin: 'admin@enlogada.com',
  // Books at the desk and takes the payment there and then [1.132.0]: Receptionist and Cashier.
  desk: 'multirole@enlogada.com',
};

// ── Who comes in ─────────────────────────────────────────────────────────────────────────────
// Invented people with ordinary names, because a demo full of "Test Patient 1" (or of national
// heroes, which is what this list used to be) tells you nothing about how the screens read with
// real data — column widths, truncation and sort order all behave differently.

const CITY = 'Cagayan de Oro City';
const PLACES = [
  `Purok 2, Bugo, ${CITY}`, `Zone 4, Bugo, ${CITY}`, `Puerto, ${CITY}`, `Agusan, ${CITY}`,
  `Tablon, ${CITY}`, `Cugman, ${CITY}`, `Gusa, ${CITY}`, `Lapasan, ${CITY}`, `Macasandig, ${CITY}`,
  `Carmen, ${CITY}`, `Kauswagan, ${CITY}`, `Balulang, ${CITY}`, `Bulua, ${CITY}`,
  'Poblacion, Tagoloan, Misamis Oriental', 'Katipunan, Villanueva, Misamis Oriental',
  'Poblacion, Jasaan, Misamis Oriental',
];
const PREFIXES = ['0917', '0918', '0927', '0935', '0945', '0956', '0966', '0977', '0998', '0908'];
const phone = (i, salt = 0) =>
  `${PREFIXES[(i * 3 + salt) % PREFIXES.length]}${String((3141593 + (i + 1) * 7919 + salt * 104729) % 10000000).padStart(7, '0')}`;

// Seen today, in the order they arrive. Kept apart from the history pool so nobody is handed a
// second visit while their first is still in the queue.
const TODAY_POOL = {
  actub: ['Josephine', 'Actub', 'Female', '1971-05-09'],
  sabal: ['Arnel', 'Sabal', 'Male', '1984-08-15'],
  borja: ['Leah', 'Borja', 'Female', '1985-01-22'],
  llamas: ['Gemma', 'Llamas', 'Female', '1968-12-01'],
  velez: ['Dominador', 'Velez', 'Male', '1953-02-12'],
  pabillore: ['Jonathan', 'Pabillore', 'Male', '1979-12-03'],
  villareal: ['Ernesto', 'Villareal', 'Male', '1961-09-02'],
  ebarle: ['Maricel', 'Ebarle', 'Female', '1993-02-27'],
  jamis: ['Mark Anthony', 'Jamis', 'Male', '1990-10-14'],
  yap: ['Ramil', 'Yap', 'Male', '1982-03-17'],
  lagbas: ['Cristina', 'Lagbas', 'Female', '1997-03-30'],
  chaves: ['Analyn', 'Chaves', 'Female', '1999-09-19'],
  ocampo: ['Susana', 'Ocampo', 'Female', '1964-06-06'],
  dagondon: ['Marites', 'Dagondon', 'Female', '1988-06-11'],
  bacarrisas: ['Reynaldo', 'Bacarrisas', 'Male', '1956-11-21'],
  maglangit: ['Rodel', 'Maglangit', 'Male', '1976-07-07'],
  tagailo: ['Kevin', 'Tagailo', 'Male', '2003-04-25'],
};

// Booked ahead at the front desk, and paid there and then: payment first [1.132.0].
const BOOKING_POOL = [
  { person: ['Jocelyn', 'Abaday', 'Female', '1987-08-08'], tests: ['Complete Blood Count (CBC)', 'Fasting Blood Sugar (FBS)'], time: '09:00', notes: 'Pre-employment requirement' },
  { person: ['Noel', 'Dumaguing', 'Male', '1974-10-10'], tests: ['Whole Abdomen'], time: '10:00', notes: 'Follow-up, gallbladder' },
  { person: ['Precious', 'Ramos', 'Female', '2001-01-05'], tests: ['Pelvic Ultrasound'], time: '08:30', notes: 'Referred by OB-GYN' },
  { person: ['Virgilio', 'Tan', 'Male', '1958-05-30'], tests: ['KUB / Prostate'], time: '09:30', notes: 'Frequent urination at night' },
  { person: ['Hazel', 'Quimbo', 'Female', '1992-07-12'], tests: ['Trans-vaginal (TVS)'], time: '13:00', notes: 'Early pregnancy check' },
  { person: ['Allan', 'Sumampong', 'Male', '1980-02-02'], tests: [/chest/i], time: '14:00', notes: 'Annual physical exam' },
];

// Two months of patients. [1.125.0] About sixty people, from names common around Bugo and Cagayan
// de Oro; most are seen once or twice, each always to the same record. Generated rather than
// listed so the pool can grow without a hand-typed table, and deterministic, so a reseed produces
// the same people. No surname here is used by today's patients, the bookings, the staff accounts,
// or the clinic's own sample report.
const HISTORY_FEMALE = ['Maria Luisa', 'Rowena', 'Teresita', 'Charlene', 'Lorna', 'Rhodora', 'Imelda', 'Janine',
  'Marivic', 'Rosalinda', 'Evangeline', 'Cherry Mae', 'Jennifer', 'Arlene', 'Nenita', 'Gloria', 'Liezl',
  'Kristine Joy', 'Divina', 'Milagros', 'Florencia', 'Aileen', 'Mylene', 'Sheila Mae', 'Rachelle', 'Cecilia',
  'Erlinda', 'Annabelle', 'Junalyn', 'Remedios'];
const HISTORY_MALE = ['Edgardo', 'Benjie', 'Randy', 'Alfredo', 'Jose', 'Glenn', 'Nestor', 'Wilfredo', 'Rogelio',
  'Danilo', 'Ramon', 'Rodrigo', 'Jerome', 'Romeo', 'Reynante', 'Cris John', 'Jessie', 'Arnold', 'Elmer',
  'Florencio', 'Manuel', 'Junrey', 'Kenneth', 'Leonardo', 'Vicente', 'Ariel', 'Dexter', 'Teodoro',
  'Eduardo', 'Marlon'];
const HISTORY_SURNAMES = ['Uy', 'Balili', 'Legaspi', 'Alcantara', 'Macaraeg', 'Obsioma', 'Dizon', 'Magno',
  'Gallardo', 'Manlangit', 'Sanchez', 'Lumacang', 'Caballero', 'Galarrita', 'Abellana', 'Tiu', 'Pacana',
  'Bacalso', 'Ladera', 'Jamisola', 'Cagas', 'Dablo', 'Paler', 'Sumalpong', 'Labis', 'Daligdig', 'Ompoc',
  'Lagura', 'Yamit', 'Pagara', 'Baculio', 'Villamor', 'Acenas', 'Tagupa', 'Elcano', 'Gumapac', 'Maglinte',
  'Lumayag', 'Cuizon', 'Pepito', 'Amora', 'Sagarino', 'Dumalagan', 'Lim', 'Chiong', 'Bendijo', 'Tabanao',
  'Velasco', 'Rosales', 'Gementiza', 'Bajao', 'Salvana', 'Montecillo', 'Lacson', 'Ranile', 'Cabanlit',
  'Neri-Sy', 'Pabualan', 'Ycong', 'Madrazo'];
const HISTORY_POOL = HISTORY_SURNAMES.map((surname, i) => {
  const female = i % 2 === 0;
  const first = (female ? HISTORY_FEMALE : HISTORY_MALE)[Math.floor(i / 2) % 30];
  // 1946 to 2007: every age the clinic sees, seniors included. Month and day vary with the index.
  const year = 1946 + ((i * 23) % 62);
  const month = String(((i * 5) % 12) + 1).padStart(2, '0');
  const day = String(((i * 11) % 28) + 1).padStart(2, '0');
  return [first, surname, female ? 'Female' : 'Male', `${year}-${month}-${day}`];
});

// Invented physicians, so "Referred by" is filled on some visits and empty on others — the honest
// picture, and the one that shows the rule working rather than a field always full or always blank.
const REFERRERS = [
  ['Dr. Amelia R. Santos', '0142887'],
  ['Dr. Benigno L. Cruz', '0098431'],
  ['Dr. Corazon M. Villanueva', '0176520'],
  ['Dr. Rogelio P. Abellanosa', '0121904'],
];

// ── What a laboratory report says ────────────────────────────────────────────────────────────
// Normal adult values, inside the clinic's own printed ranges (the `note` on each line of
// constants/labResultForms.js). Anything not listed here is placed inside its printed range
// instead. Text results are written the way the clinic's sheets print them. [1.109.0] They are
// printed INTO the sample report PDF, which is where a real result's values live: the system no
// longer stores typed values.
const NUMBERS = {
  // Complete blood count. The differential adds up to 100.
  wbc: 7.2, rbc: { Male: 5.02, Female: 4.46 }, hemoglobin: { Male: 14.8, Female: 12.9 },
  hematocrit: { Male: 44.1, Female: 38.6 }, mcv: 88.4, mch: 29.6, mchc: 33.4, platelet_count: 268,
  neutrophils: 58, lymphocytes: 32, monocytes: 6, eosinophils: 3, basophils: 1, rdw_cv: 12.8,
  // Lipids, consistent with each other: LDL = cholesterol - HDL - triglycerides / 5.
  cholesterol: 186, triglycerides: 132, hdl: 48, ldl: 111.6, vldl: 26.4, chol_hdl_ratio: 3.9,
  fbs: 88, first_hour: 152, second_hour: 118,
};
const TEXT = {
  specimen: 'RANDOM', color: 'YELLOW', appearance: 'CLEAR', glucose: 'NEGATIVE', protein: 'NEGATIVE',
  ph: '6.0', specific_gravity: '1.020', wbc: '0-2', rbc: '0-1', epithelial_cells: 'FEW',
  mucous_threads: 'FEW', amorphous_urates: 'RARE', bacteria: 'FEW', amorphous_phosphates: 'NONE',
  clotting_time: '5 minutes', bleeding_time: '2 minutes', hbsag_screening: 'NON-REACTIVE',
  syphilis_vdrl: 'NON-REACTIVE', hiv_screening: 'NON-REACTIVE',
};
const FECALYSIS = {
  color: 'BROWN', consistency: 'FORMED', wbc: '0-1', rbc: 'NONE', fat_globules: 'NONE',
  ova_of_parasites: 'NO OVA SEEN', amoeba: 'NONE SEEN', others: 'NONE',
};
const BLOOD_TYPES = ['O RH POSITIVE', 'A RH POSITIVE', 'B RH POSITIVE', 'O RH POSITIVE', 'AB RH POSITIVE'];
// Held exact rather than varied, because they only mean anything together.
const EXACT = new Set([
  'neutrophils', 'lymphocytes', 'monocytes', 'eosinophils', 'basophils',
  'cholesterol', 'triglycerides', 'hdl', 'ldl', 'vldl', 'chol_hdl_ratio',
]);

const decimalsOf = (n) => (String(n).split('.')[1] || '').length;

/** A value inside a printed range: "70.0 - 100.0", "Male: 0.6-1.2 / Female: 0.5-1.0" or "<240.0". */
function withinRange(note, sex, position) {
  if (!note) return null;
  let text = note;
  const bySex = note.match(/Male:\s*([^/]+)\/\s*Female:\s*(.+)/i);
  if (bySex) text = sex === 'Female' ? bySex[2] : bySex[1];
  const range = text.match(/([\d.]+)\s*-\s*([\d.]+)/);
  if (range) {
    const [lo, hi] = [Number(range[1]), Number(range[2])];
    return (lo + (hi - lo) * position).toFixed(Math.max(decimalsOf(range[1]), decimalsOf(range[2]), 1));
  }
  const upper = text.match(/<\s*([\d.]+)/);
  if (upper) return (Number(upper[1]) * (0.55 + 0.2 * position)).toFixed(Math.max(decimalsOf(upper[1]), 1));
  return null;
}

/** The clinic's laboratory form for a service, by its catalogue name, or null. */
const labFormFor = (testName) => LAB_FIELD_SETS.find((f) => f.tests.includes(testName)) || null;

/** A value the caller fixed, in either the plain or the old `{ value_1 }` shape. */
const plain = (v) => (v && typeof v === 'object' ? v.value_1 ?? v.value_text : v);

/**
 * The rows of a laboratory report, as the clinic's sheet prints them: label, result, unit and the
 * printed reference range, each under its section. `overrides` fixes a value, which is how an
 * abnormal result is written. [1.125.0] Rows rather than lines of text, because demoReportPdf.js
 * lays them out in the form's own TEST / RESULT / UNIT / REFERENCE RANGE columns.
 */
function labReportRows(form, sex, seed, overrides = {}) {
  const nudge = 1 + (((seed * 37) % 7) - 3) / 100;   // within ±3%, so no two reports match exactly
  const position = 0.35 + ((seed * 13) % 31) / 100;  // somewhere in the middle of a printed range
  const rows = [];
  for (const f of form.fields) {
    const code = f.code;
    let value = plain(overrides[code]);
    if (value === undefined && f.kind === 'text') {
      value = (form.name === 'Fecalysis' ? FECALYSIS[code] : undefined)
        ?? TEXT[code]
        ?? (code === 'blood_type' ? BLOOD_TYPES[seed % BLOOD_TYPES.length] : undefined);
    }
    if (value === undefined) {
      const known = NUMBERS[code];
      const base = known && typeof known === 'object' ? known[sex] : known;
      value = base === undefined
        ? withinRange(f.note, sex, position)
        : (EXACT.has(code) ? base : (base * nudge).toFixed(decimalsOf(base)));
    }
    if (value === null || value === undefined) continue;
    rows.push({ section: f.section || null, label: f.label, value: String(value), unit: f.unit || '', note: f.note || '' });
  }
  return rows;
}

/**
 * Who signs for a department, from the clinic's forms. X-ray is read by the clinic's radiologist,
 * whose caption reads RADIOLOGIST/SONOLOGIST; the forms name no separate X-ray signatory.
 */
const signatoriesFor = (category) => SIGNATORIES
  .filter((sig) => sig.category === (category === 'Xray' ? 'Ultrasound' : category))
  .sort((a, b) => a.order - b.order);

// How the clinic's form names a patient's type. [1.125.0]
const FORM_PATIENT_TYPE = { 'Self Pay': 'WALK-IN', HMO: 'HMO' };

/** "IMPRESSION:\n..." split off the written report, for the form's own Impression block. */
const splitImpression = (text) => {
  const at = String(text || '').lastIndexOf('IMPRESSION:');
  return at < 0 ? [String(text || ''), ''] : [text.slice(0, at).trim(), text.slice(at + 'IMPRESSION:'.length).trim()];
};

// Which written report an ultrasound service gets. These were the names of its typed form.
const ULTRASOUND_REPORT = {
  'HBT': 'Hepatobiliary Tree', 'Liver / Biliary Tree': 'Liver', 'Upper Abdomen': 'Upper Abdomen',
  'Whole Abdomen': 'Whole Abdomen', 'Lower Abdomen': 'Lower Abdomen', 'KUB / Prostate': 'KUB and Prostate',
  'Thyroid': 'Thyroid and Neck', 'Trans-vaginal (TVS)': 'Transvaginal', 'Pelvic Ultrasound': 'Pelvic',
  'Scrotum': 'Scrotum', 'BPS': 'Biophysical Profile', 'BPS w/ NST': 'Biophysical Profile with NST',
  'Chest Ultrasound': 'Chest', 'Transrectal': 'Transrectal',
};

// Written reports for imaging, ending in the impression the way the clinic's reports do.
const para = (...parts) => parts.filter(Boolean).join('\n\n');
const LIVER_NORMAL = 'The liver is normal in size with smooth borders and a homogeneous parenchymal echopattern. No focal lesion is seen. The intrahepatic ducts and the common bile duct are not dilated.';
const LIVER_FATTY = 'The liver is normal in size with smooth borders. The parenchymal echopattern is diffusely increased, with fair visualisation of the portal vein walls and the diaphragm. No focal lesion is seen. The bile ducts are not dilated.';
const GALLBLADDER = 'The gallbladder is adequately distended with a thin wall and no intraluminal echoes.';
const KIDNEYS = 'Both kidneys are normal in size and echopattern, with good corticomedullary differentiation. No calculi or hydronephrosis.';
const BLADDER = 'The urinary bladder is adequately filled with smooth walls and no intraluminal echoes.';

// Abnormal findings a real month brings, by variant. [1.125.0]
const GALLSTONES = 'The gallbladder is adequately distended. Multiple echogenic foci with posterior acoustic shadowing are seen within its lumen, the largest measuring 0.9 cm. The wall is not thickened.';
const KIDNEY_STONE = 'Both kidneys are normal in size. A 0.6 cm echogenic focus with posterior acoustic shadowing is seen in the lower pole of the right kidney. No hydronephrosis.';
const BIG_PROSTATE = 'The prostate gland is enlarged, measuring 4.8 x 4.1 x 3.9 cm with an estimated weight of 40 grams. Its echopattern is homogeneous, with no focal lesion.';

function imagingReport(test, sex, variant) {
  const name = ULTRASOUND_REPORT[test.name] || '';
  const liver = variant === 'fatty' ? LIVER_FATTY : LIVER_NORMAL;
  const gallbladder = variant === 'gallstones' ? GALLSTONES : GALLBLADDER;
  const kidneys = variant === 'kidneyStone' ? KIDNEY_STONE : KIDNEYS;
  const abdomenImpression = variant === 'fatty' ? 'MILD FATTY INFILTRATION OF THE LIVER.'
    : variant === 'gallstones' ? 'CHOLELITHIASIS.'
      : variant === 'kidneyStone' ? 'NEPHROLITHIASIS, RIGHT.' : null;
  switch (name) {
    case 'Chest':
      return para('No pleural effusion is seen on either side. The visualised lung bases show normal sliding with A-lines.',
        'No subpleural consolidation is seen.', 'IMPRESSION:\nNO PLEURAL EFFUSION.');
    case 'Transrectal':
      return para(variant === 'prostate' ? BIG_PROSTATE : 'The prostate gland is normal in size, measuring 3.6 x 3.0 x 2.8 cm, with a homogeneous echopattern. No focal lesion.',
        'The seminal vesicles are symmetric and unremarkable.',
        `IMPRESSION:\n${variant === 'prostate' ? 'PROSTATOMEGALY, ESTIMATED WEIGHT 40 GRAMS.' : 'NORMAL TRANSRECTAL ULTRASOUND OF THE PROSTATE.'}`);
    case 'Whole Abdomen':
      return para(liver, `${gallbladder} The pancreas and spleen are unremarkable.`, kidneys,
        sex === 'Male'
          ? `${BLADDER} The prostate gland is not enlarged and has a homogeneous echopattern.`
          : `${BLADDER} The uterus is normal in size. No adnexal mass is seen.`,
        `IMPRESSION:\n${abdomenImpression || 'NORMAL WHOLE ABDOMINAL ULTRASOUND.'}`);
    case 'Upper Abdomen':
      return para(liver, `${gallbladder} The pancreas and spleen are unremarkable.`, kidneys,
        `IMPRESSION:\n${abdomenImpression || 'NORMAL UPPER ABDOMINAL ULTRASOUND.'}`);
    case 'Hepatobiliary Tree':
    case 'Liver':
      return para(liver, `${gallbladder} The spleen is not enlarged.`,
        `IMPRESSION:\n${abdomenImpression || 'NORMAL HEPATOBILIARY ULTRASOUND.'}`);
    case 'Lower Abdomen':
      return para(KIDNEYS, BLADDER,
        sex === 'Male' ? 'The prostate gland is not enlarged.' : 'The uterus and cervix are normal in size and echopattern.',
        'IMPRESSION:\nNORMAL LOWER ABDOMINAL ULTRASOUND.');
    case 'KUB and Prostate':
      return para(kidneys, `${BLADDER} Post-void residual urine is not significant.`,
        sex === 'Male' ? (variant === 'prostate' ? BIG_PROSTATE : 'The prostate gland is not enlarged and has a homogeneous echopattern. No calcifications.') : null,
        `IMPRESSION:\n${variant === 'kidneyStone' ? 'NEPHROLITHIASIS, RIGHT.'
          : variant === 'prostate' && sex === 'Male' ? 'PROSTATOMEGALY, ESTIMATED WEIGHT 40 GRAMS.'
            : sex === 'Male' ? 'NORMAL KUB-PROSTATE ULTRASOUND.' : 'NORMAL KUB ULTRASOUND.'}`);
    case 'Thyroid and Neck':
      return variant === 'thyroidNodule'
        ? para('Both thyroid lobes are normal in size. A 0.8 x 0.6 cm well-defined, solid, hypoechoic nodule is seen in the right lobe, with no microcalcification. The left lobe and the isthmus are unremarkable.',
          'No enlarged cervical lymph nodes.', 'IMPRESSION:\nSOLITARY NODULE, RIGHT THYROID LOBE (TI-RADS 3). Suggest follow-up ultrasound in 12 months.')
        : para('Both thyroid lobes are normal in size with a homogeneous echopattern. No nodule or cyst is seen. The isthmus is not thickened.',
          'No enlarged cervical lymph nodes.', 'IMPRESSION:\nNORMAL THYROID ULTRASOUND.');
    case 'Pelvic':
    case 'Transvaginal':
      if (variant === 'pregnancy') {
        return para('A single gestational sac is seen within the uterine cavity, containing a live embryo with cardiac activity of 152 beats per minute.',
          'The crown-rump length measures 2.1 cm, corresponding to 8 weeks and 6 days age of gestation. No subchorionic haemorrhage. Both ovaries are unremarkable.',
          'IMPRESSION:\nSINGLE LIVE INTRAUTERINE PREGNANCY, 8 WEEKS 6 DAYS AGE OF GESTATION BY CRL.');
      }
      if (variant === 'pregnancy2') {
        return para('Single live intrauterine pregnancy in cephalic presentation. The fetal heart rate is 148 beats per minute.',
          'The biparietal diameter and femur length correspond to 20 weeks 3 days age of gestation. The placenta is posterior, grade I, with no previa. The amniotic fluid is adequate.',
          'IMPRESSION:\nSINGLE LIVE INTRAUTERINE PREGNANCY, CEPHALIC, 20 WEEKS 3 DAYS AGE OF GESTATION BY FETAL BIOMETRY.');
      }
      if (variant === 'myoma') {
        return para('The uterus is anteverted and enlarged, with a 3.2 x 2.8 cm well-defined hypoechoic mass in the posterior myometrium. The endometrium is regular.',
          'Both ovaries are normal in size and appearance. No free fluid in the cul-de-sac.',
          'IMPRESSION:\nUTERINE MYOMA, INTRAMURAL, POSTERIOR.');
      }
      return para('The uterus is anteverted, normal in size, with a homogeneous myometrial echopattern. The endometrium is thin and regular.',
        'Both ovaries are normal in size and appearance. No adnexal mass. No free fluid in the cul-de-sac.',
        `IMPRESSION:\nNORMAL ${name === 'Pelvic' ? 'PELVIC' : 'TRANSVAGINAL'} ULTRASOUND.`);
    case 'Scrotum':
      return para('Both testes are normal in size with a homogeneous echopattern. The epididymides are not enlarged. No hydrocele or varicocele.',
        'IMPRESSION:\nNORMAL SCROTAL ULTRASOUND.');
    case 'Biophysical Profile':
    case 'Biophysical Profile with NST':
      return para('Single live intrauterine pregnancy in cephalic presentation. The fetal heart rate is 144 beats per minute and regular.',
        'The placenta is fundal-anterior, grade II, with no previa. The amniotic fluid is adequate.',
        `IMPRESSION:\nSINGLE LIVE INTRAUTERINE PREGNANCY, CEPHALIC.\nBIOPHYSICAL SCORE ${name.endsWith('NST') ? '10/10' : '8/8'}, REASSURING.`);
    default:
      break;
  }
  if (/apico/i.test(test.name)) {
    return para('The lung apices are clear. No apical density or cavity is seen.',
      'The visualised bony structures are intact.', 'IMPRESSION:\nNEGATIVE APICO-LORDOTIC VIEW.');
  }
  if (/spine|lumb|cervical|thorac/i.test(test.name)) {
    return variant === 'spondylosis'
      ? para('Marginal osteophytes are seen along the anterior vertebral bodies. The disc spaces are preserved. The pedicles are intact.',
        'No compression deformity or listhesis.', 'IMPRESSION:\nSPONDYLOSIS.')
      : para('The vertebral bodies are normal in height and alignment. The disc spaces are preserved. The pedicles are intact.',
        'No fracture or listhesis.', 'IMPRESSION:\nNORMAL SPINE.');
  }
  if (/knee/i.test(test.name)) {
    return variant === 'osteoarthritis'
      ? para('Narrowing of the medial joint space with marginal osteophytes and subchondral sclerosis. No fracture or dislocation.',
        'The soft tissues are unremarkable.', 'IMPRESSION:\nDEGENERATIVE OSTEOARTHRITIS OF THE KNEE.')
      : para('The bones of the knee are intact. The joint spaces are preserved. No fracture or dislocation.',
        'IMPRESSION:\nNORMAL KNEE.');
  }
  if (/sinus|waters|pns/i.test(test.name)) {
    return variant === 'sinusitis'
      ? para('Haziness with mucosal thickening is seen in both maxillary sinuses. The frontal and ethmoid sinuses are clear. The nasal septum is midline.',
        'IMPRESSION:\nBILATERAL MAXILLARY SINUSITIS.')
      : para('The paranasal sinuses are well aerated. The nasal septum is midline.', 'IMPRESSION:\nNORMAL PARANASAL SINUSES.');
  }
  if (/abdomen/i.test(test.name)) {
    return para('The bowel gas pattern is nonspecific. No dilated bowel loops or air-fluid levels. No free air under the hemidiaphragms.',
      'The psoas shadows and the visualised bones are unremarkable.', 'IMPRESSION:\nNONSPECIFIC BOWEL GAS PATTERN.');
  }
  if (/chest/i.test(test.name)) {
    if (variant === 'cardiomegaly') {
      return para('The lung fields are clear. The cardiac silhouette is enlarged, with a cardiothoracic ratio of 0.58.',
        'The hemidiaphragms and the costophrenic sulci are intact. Atheromatous aorta.',
        'IMPRESSION:\nCARDIOMEGALY. ATHEROMATOUS AORTA.');
    }
    return variant === 'pneumonia'
      ? para('Hazy densities are seen in the right lower lung field. The rest of the lung fields are clear.',
        'The heart is not enlarged. The hemidiaphragms and the costophrenic sulci are intact.',
        'IMPRESSION:\nPNEUMONIA, RIGHT LOWER LOBE. Suggest follow-up after treatment.')
      : para('The lung fields are clear. The heart is not enlarged.',
        'The hemidiaphragms and the costophrenic sulci are intact. The visualised bony thorax is unremarkable.',
        'IMPRESSION:\nNORMAL CHEST.');
  }
  return para('No fracture or dislocation is seen. The joint spaces are preserved and the soft tissues are unremarkable.',
    'IMPRESSION:\nNO RADIOGRAPHIC ABNORMALITY.');
}

const call = async (path, { method = 'GET', token, body } = {}) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${json.message || text.slice(0, 140)}`);
  return json;
};

// The same, as multipart: `fields` are strings (an array value repeats as `name[]`), `files` are
// { field: { name, type, buffer } }. A patient's booking carries the doctor's request. [1.106.0]
const callMultipart = async (path, { token, fields = {}, files = {} }) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (Array.isArray(value)) value.forEach((v) => form.append(`${name}[]`, String(v)));
    else if (value !== undefined && value !== null) form.append(name, String(value));
  }
  for (const [name, file] of Object.entries(files)) {
    form.append(name, new Blob([file.buffer], { type: file.type }), file.name);
  }
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) throw new Error(`POST ${path} -> ${res.status} ${json.message || text.slice(0, 140)}`);
  return json;
};

/**
 * Signs in a seeded account. [1.198.0] One whose role asks for two-step sign-in answers the password
 * with a ticket; the seed takes the second step with the code from the account's OWN secret, read
 * here for a fixture address only. It never sets one up: the demo neither enrols nor un-enrols
 * anyone, so an account that has not set it up stops the seed with what to do.
 */
const login = async (email) => {
  const first = (await call('/auth/login', { method: 'POST', body: { email, password: PASSWORD } })).data;
  if (first.token) return first.token;
  if (!first.twoStep || !isFixtureRecipient(email)) throw new Error(`${email} did not sign in.`);
  const { rows } = await db.query('SELECT two_step_secret, two_step_enabled_at FROM users WHERE LOWER(email) = $1', [email.toLowerCase()]);
  const secret = rows[0]?.two_step_enabled_at ? openSecret(rows[0].two_step_secret) : null;
  if (!secret) {
    throw new Error(`${email} has not set up two-step sign-in. Sign in as it once and set up an authenticator app (or run the E2E suite, which sets up the seeded accounts), then run the demo again. The demo never sets it up for anyone.`);
  }
  // [1.200.0] A code works once: the seed signs each account in once, but a step the suite (or the
  // owner's phone) spent a moment ago is refused, and then the next one is waited for.
  try {
    return (await call('/auth/two-step/verify', { method: 'POST', body: { ticket: first.twoStep.ticket, code: totp(secret) } })).data.token;
  } catch (err) {
    if (!/already used/i.test(err.message)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 30000 - (Date.now() % 30000) + 300));
    return (await call('/auth/two-step/verify', { method: 'POST', body: { ticket: first.twoStep.ticket, code: totp(secret) } })).data.token;
  }
};

/**
 * The demo patient's family, owned by the seed. [1.186.0] The seed used to book for whatever profiles
 * client@enlogada.com happened to hold, and the reset keeps them, so a record a test run had changed
 * stayed changed: Elena's read Male, and since [1.183.0] she could not book a female-only test. Each
 * member is created when missing and put right when their sex is wrong, through the patient's own add
 * and the desk's correction (a record with a released report is corrected at the desk, [1.152.0]).
 * The visits below name them by their index here (0 Elena, 1 Noah) and find them by name.
 */
const DEMO_FAMILY = [
  { firstName: 'Elena', lastName: 'Cabrera', sex: 'Female', birthdate: '1998-10-07' },
  { firstName: 'Noah', lastName: 'Cabrera', sex: 'Male', birthdate: '2017-02-14' },
];

const demoClinic = () => ({
  name: process.env.CLINIC_NAME || 'Enlogada Ultrasound & Diagnostic Clinic',
  services: process.env.CLINIC_SERVICES || '', address: process.env.CLINIC_ADDRESS || '',
  phone: process.env.CLINIC_PHONE || '', email: process.env.CLINIC_EMAIL || '',
});

/** [1.208.0] A stand-in for an adult's ID: plainly a demo, never a real document's look. */
async function demoIdPdf(person) {
  const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([340, 214]);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawRectangle({ x: 6, y: 6, width: 328, height: 202, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 1 });
  page.drawText('DEMO ID - NOT A REAL DOCUMENT', { x: 18, y: 180, size: 12, font: bold });
  page.drawText(`Name: ${person.firstName} ${person.lastName}`, { x: 18, y: 140, size: 11, font });
  page.drawText(`Date of birth: ${person.birthdate}`, { x: 18, y: 120, size: 11, font });
  page.drawText(`Sex: ${person.sex}`, { x: 18, y: 100, size: 11, font });
  page.drawText('For the clinic system demo only.', { x: 18, y: 30, size: 9, font, color: rgb(0.4, 0.4, 0.4) });
  return pdf.save();
}

async function ensureDemoFamily(familyToken, deskToken) {
  const ymd = (value) => {
    const d = new Date(value);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const have = (await call('/patients/my-profiles', { token: familyToken })).data.patients || [];
  for (const m of DEMO_FAMILY) {
    const found = have.find((p) => p.first_name === m.firstName && p.last_name === m.lastName);
    if (!found) {
      // [1.208.0] A profile added online carries its paper: Elena (the account's own, [1.187.0]) a demo ID,
      // Noah the clinic's consent form filled in for him and signed by his mother.
      const owner = m === DEMO_FAMILY[0];
      const document = owner ? await demoIdPdf(m) : await buildConsentFormPdf({
        clinic: demoClinic(), guardianName: `${DEMO_FAMILY[0].firstName} ${DEMO_FAMILY[0].lastName}`, child: m,
      });
      await callMultipart('/patients', {
        token: familyToken,
        fields: { firstName: m.firstName, lastName: m.lastName, birthdate: m.birthdate, sex: m.sex, ...(owner ? { thisIsMe: 'true' } : {}) },
        files: { identityDoc: { name: owner ? 'valid-id.pdf' : 'guardian-consent-form.pdf', type: 'application/pdf', buffer: Buffer.from(document) } },
      });
      logger.info(`Demo family: added ${m.firstName} ${m.lastName} to client@enlogada.com.`);
    } else if (found.sex !== m.sex) {
      await call(`/patients/${found.id}`, {
        method: 'PUT', token: deskToken,
        body: {
          patientTypeId: found.patient_type_id, firstName: found.first_name, lastName: found.last_name,
          birthdate: ymd(found.birthdate), sex: m.sex, address: found.address, contactNumber: found.contact_number,
          emergencyContactName: found.emergency_contact_name, emergencyContactNumber: found.emergency_contact_number,
          email: found.email,
        },
      });
      logger.info(`Demo family: ${m.firstName} ${m.lastName}'s record said ${found.sex}; corrected to ${m.sex}.`);
    }
  }
}

const pick = (arr, i) => arr[i % arr.length];
const dateStr = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function main() {
  logger.info(`Seeding demo data against ${API}`);
  // The database's clock as the run starts, so the Activity Log lines it writes can be found below.
  const seedStartedAt = (await db.query('SELECT clock_timestamp() AS t')).rows[0].t;
  // Where this run starts, so the file check at the end judges only the rows it creates.
  const before = (await db.query(`
    SELECT (SELECT COALESCE(MAX(id), 0) FROM test_results)::int AS result_id,
           (SELECT COALESCE(MAX(id), 0) FROM patient_visits)::int AS visit_id
  `)).rows[0];

  const tok = {};
  for (const [key, email] of Object.entries(STAFF)) tok[key] = await login(email);

  const types = (await call('/patients/types', { token: tok.receptionist })).data.patientTypes;
  const typeId = (name) => (types.find((t) => new RegExp(name, 'i').test(t.name)) || types[0]).id;

  const tests = (await call('/tests')).data.tests;
  const byCategory = (cat) => tests.filter((t) => t.category_name === cat && parseFloat(t.price) > 0);
  const catalogue = {
    Laboratory: byCategory('Laboratory'),
    Xray: byCategory('Xray'),
    Ultrasound: byCategory('Ultrasound'),
    ECG: byCategory('ECG'),
  };

  // What the clinic ACTUALLY sells today, derived rather than restated.
  //
  // These were hardcoded in four places, and [1.47.0] retired 2D Echo and ECG — so
  // `catalogue['2D Echo'][0].id` became a read of undefined and the whole seeder died with
  // "Cannot read properties of undefined". A demo seeder that cannot run is worse than one that
  // covers fewer departments, and the clinic's offering is not this script's to assert.
  const OFFERED = Object.keys(catalogue).filter((c) => catalogue[c].length > 0);
  if (OFFERED.length === 0) throw new Error('No active priced services — run seedRealCatalogue.js first.');
  /** A category that definitely has services, preferring the one asked for. */
  const offered = (preferred) => (catalogue[preferred]?.length ? preferred : OFFERED[0]);

  /** A service by its name on the price list (or a pattern), falling back to the first one. */
  const findTest = (category, wanted) => {
    const list = catalogue[offered(category)];
    return list.find((t) => (wanted instanceof RegExp ? wanted.test(t.name) : t.name === wanted)) || list[0];
  };

  // Preparation instructions on the tests that really need them [1.24.0], so a demo shows the
  // amber note in the booking wizard and the "Before your appointment" block in the confirmation
  // email. Matched by name fragment rather than by id — the catalogue is clinic-edited and ids
  // are not stable across a rebuild. Anything not matched keeps NULL, which is correct: most
  // Laboratory tests need nothing, and a note on every line would train patients to ignore them.
  const PREP = [
    [/fasting|fbs|glucose|lipid|cholesterol/i, 'Nothing to eat or drink except water for 8 hours before your appointment. Take your usual medicines unless your doctor says otherwise.'],
    [/pelvic|abdominal|kub|ultrasound/i, 'Drink 3–4 glasses of water an hour before your appointment and do not empty your bladder.'],
    [/x-?ray|chest/i, 'Please tell us before the scan if you are or might be pregnant. Leave jewellery at home.'],
  ];
  let prepped = 0;
  for (const t of tests) {
    const match = PREP.find(([re]) => re.test(t.name));
    if (!match || t.preparation) continue;
    await call(`/tests/${t.id}`, {
      method: 'PUT', token: tok.admin,
      body: { categoryId: t.category_id, name: t.name, price: t.price, isActive: t.is_active, preparation: match[1] },
    });
    prepped += 1;
  }
  if (prepped) logger.info(`Preparation instructions set on ${prepped} test(s).`);

  const discounts = (await call('/discounts', { token: tok.cashier })).data.discounts;
  const senior = discounts.find((d) => d.name === 'Senior Citizen');
  const pwd = discounts.find((d) => d.name === 'PWD');

  const modalityToken = { Laboratory: tok.lab, Xray: tok.xray, Ultrasound: tok.ultrasound, ECG: tok.admin };

  // One record per person. A second visit reuses it, as the front desk would.
  let personCount = 0;
  const records = new Map();
  const patientFor = async ([firstName, lastName, sex, birthdate], patientTypeName = 'Self Pay') => {
    const key = `${firstName} ${lastName}`;
    if (!records.has(key)) {
      const i = personCount++;
      const patient = (await call('/patients', {
        method: 'POST', token: tok.receptionist,
        body: {
          patientTypeId: typeId(patientTypeName), firstName, lastName, birthdate, sex,
          address: pick(PLACES, i * 5), contactNumber: phone(i), emergencyContactNumber: phone(i, 7),
        },
      })).data.patient;
      records.set(key, { patient, sex, seed: i + 1, birthdate });
    }
    return records.get(key);
  };

  /**
   * Registers a walk-in visit for `person` and attaches one service. Returns the ids and price.
   *
   * Defaults to Self Pay. It used to default to 'Private', which was a harmless label until
   * [1.23.0] made 'Private' mean "a physician referred them" — at which point every seeded visit
   * would have been refused for naming no doctor. Most of these are ordinary walk-ins, which is
   * what Self Pay describes; pass `referrerIndex` for the ones that should carry a referral.
   */
  const packages = (await call('/packages')).data.packages || [];
  const makeVisit = async ({
    person, category, test, tests: wanted = null, packageCodes = [], patientTypeName = 'Self Pay',
    referrerIndex = null, notes = '', date = null,
  }) => {
    const { patient, sex, seed, birthdate } = await patientFor(person, patientTypeName);

    // 'Private' and HMO both require one, so those callers must supply an index.
    const referrer = referrerIndex === null ? null : pick(REFERRERS, referrerIndex);

    // [1.125.0] Several tests on one visit, and package deals, the way people actually come in: a
    // pre-employment panel is four tests, an annual physical eight.
    const chosen = (wanted || (category ? [[category, test]] : []))
      .map(([c, t]) => (t && typeof t === 'object' && t.id ? t : findTest(c, t)));
    const packageIds = packageCodes.map((code) => packages.find((pk) => pk.code === code)?.id).filter(Boolean);

    // [1.129.0] A visit carries its tests from the start: one request, one transaction.
    const visit = (await call('/visits', {
      method: 'POST', token: tok.receptionist,
      body: {
        patientId: patient.id, visitType: 'Walk in', notes,
        referringPhysician: referrer?.[0], referringPhysicianPrc: referrer?.[1],
        testIds: [...new Set(chosen.map((t) => t.id))], packageIds,
        // [1.157.0] The history is created today and backdated at the end, so someone returning a
        // month later looks, for now, like the same test twice in one day. Those lines go below.
        confirmRepeatTests: true,
      },
    })).data.visit;
    const attached = (await call(`/tests/visit-tests/${visit.id}`, { token: tok.receptionist })).data.visitTests;
    const items = attached.map((vt) => {
      const t = tests.find((x) => x.id === vt.test_id);
      return { visitTestId: vt.id, test: t, category: offered(t.category_name) };
    });
    const first = items.find((it) => chosen[0] && it.test.id === chosen[0].id) || items[0];

    return {
      patient, sex, seed, birthdate, visit, items, referrer, patientTypeName, date,
      test: first.test, visitTestId: first.visitTestId, category: first.category,
      price: attached.reduce((sum, vt) => sum + parseFloat(vt.price_at_time), 0),
    };
  };

  const payFor = async (v, method = 'Cash') => {
    const bill = (await call(`/payments/bill/${v.visit.id}`, { token: tok.cashier })).data.bill;
    return (await call('/payments', {
      method: 'POST', token: tok.cashier,
      body: {
        patientVisitId: v.visit.id, paymentMethod: method, amount: parseFloat(bill.totalAmount),
        referenceNumber: method === CASH_METHOD ? undefined : transferReference(v.visit.id),
      },
    })).data.payment;
  };

  /**
   * The report a department attaches, on the clinic's form. [1.125.0] A laboratory service prints
   * its sheet's rows; imaging prints the written report and its impression. `comment` fills the
   * form's Comment line.
   */
  const reportPdf = (v, { text, values, comment, date } = {}) => {
    const form = v.category === 'Laboratory' ? labFormFor(v.test.name) : null;
    const imaging = v.category === 'Ultrasound' || v.category === 'Xray';
    const [body, impression] = imaging ? splitImpression(text) : ['', ''];
    const exam = v.category === 'Ultrasound'
      ? `${(ULTRASOUND_REPORT[v.test.name] || v.test.name)} ultrasound`
      : v.test.name;
    return renderClinicReport({
      patient: { name: `${v.patient.last_name}, ${v.patient.first_name}`, birthdate: v.birthdate, sex: v.sex },
      date: date || v.date || new Date(),
      patientType: FORM_PATIENT_TYPE[v.patientTypeName] || 'WALK-IN',
      physician: v.referrer?.[0] || '',
      lab: form
        ? { discipline: form.discipline, title: form.name, rows: labReportRows(form, v.sex, v.seed * 31 + (v.visit.id % 97), values) }
        : null,
      narrative: imaging ? { title: v.category === 'Xray' ? 'RADIOGRAPHIC REPORT' : 'ULTRASOUND REPORT', exam, body, impression } : null,
      comment: form ? (comment ?? text ?? '') : (comment || ''),
      signatories: signatoriesFor(v.category),
      fileNo: v.visit.id,      // [1.179.0] the imaging form's FILE NO
    });
  };

  const postResult = async (v, form) => {
    const res = await fetch(`${API}/results/${v.visitTestId}`, {
      method: 'POST', headers: { Authorization: `Bearer ${modalityToken[v.category]}` }, body: form,
    });
    if (!res.ok) throw new Error(`record findings -> ${res.status} ${(await res.text()).slice(0, 160)}`);
    return (await res.json()).data.result;
  };

  /**
   * Records a result the way the department would: the report document attached, and for imaging
   * the written report as its findings. `values` fixes laboratory values, `variant` picks an
   * abnormal imaging report, and `findings` replaces the written text entirely.
   */
  const recordFindings = async (v, { findings, values, variant, remarks } = {}) => {
    const imaging = v.category === 'Ultrasound' || v.category === 'Xray';
    const hasForm = v.category === 'Laboratory' && labFormFor(v.test.name);
    const text = findings ?? (imaging ? imagingReport(v.test, v.sex, variant) : (hasForm ? '' : 'Within normal limits.'));

    // [1.180.0] Only the file, as the department's Attach Report dialog sends it: there is nowhere
    // to type findings or remarks, so a released result is its document and nothing else. The text
    // above is what the report is drawn with.
    void remarks;
    const body = new FormData();
    // Every result carries its report, not only the imaging ones. [1.94.0]
    //
    // This attached a PDF for Ultrasound and X-ray and left Laboratory with findings text alone,
    // which was right while findings WERE the report. A release now requires the document, so the
    // old shape would have stopped the seeder dead on the first laboratory visit — and, worse for
    // a demo, shown the clinic a system where half the results have nothing to open.
    const pdf = await reportPdf(v, { text, values });
    body.append(
      'file',
      new Blob([pdf], { type: 'application/pdf' }),
      `${v.category.toLowerCase()}-report-${v.patient.last_name.toLowerCase().replace(/\s+/g, '-')}.pdf`
    );
    return postResult(v, body);
  };

  /** A corrected version of a released or recorded result, with the reason the clinic requires. */
  const amend = async (v, { findings, values, reason, remarks }) => {
    // [1.180.0] The corrected file and the reason, which is all the dialog takes.
    const body = new FormData();
    body.append('amendmentReason', reason);
    // A corrected result carries a CORRECTED document. [1.94.0] Without this the amendment would
    // inherit the original file and the demo would show an "amendment" whose report is identical
    // to the one it replaced — which is exactly the empty-amendment problem the clinic should not
    // be shown, and which the real workflow avoids by attaching the new report.
    const pdf = await reportPdf(v, { text: findings, values, comment: v.category === 'Laboratory' ? findings : remarks });
    body.append(
      'file',
      new Blob([pdf], { type: 'application/pdf' }),
      `${v.category.toLowerCase()}-report-${v.patient.last_name.toLowerCase().replace(/\s+/g, '-')}-corrected.pdf`
    );
    return postResult(v, body);
  };

  const release = async (v) =>
    (await call(`/results/${v.visitTestId}/release`, { method: 'POST', token: modalityToken[v.category] })).data.result;

  /**
   * Every test on a visit resulted by its own department; `byTest` holds options per test name.
   * [1.143.0] X-ray included again: from [1.129.0] its exams were marked done with no report.
   */
  const recordVisit = async (v, byTest = {}) => {
    for (const item of v.items) await recordFindings({ ...v, ...item }, byTest[item.test.name] || {});
  };
  const releaseVisit = async (v) => {
    for (const item of v.items) await release({ ...v, ...item });
  };

  // ── TODAY: the clinic's day so far, created in the order people arrived ───────────────────
  // Created earliest first, so queue and receipt numbers rise with the arrival times set below.
  const today = [];
  const stages = [];
  const note = (v, text) => stages.push(`${v.patient.first_name} ${v.patient.last_name} — ${text}`);

  // 1. The first arrivals, already finished and released.
  {
    const v = await makeVisit({ person: TODAY_POOL.actub, category: 'Laboratory', test: 'Complete Blood Count (CBC)', notes: 'Annual physical exam' });
    await payFor(v, 'Cash');
    await recordFindings(v);
    await release(v);
    today.push({ ...v, stage: 'released' });
    note(v, 'CBC completed and released');
  }
  {
    const v = await makeVisit({ person: TODAY_POOL.sabal, category: 'Ultrasound', test: 'Whole Abdomen', notes: 'Upper abdominal pain on and off' });
    await payFor(v, 'GCash');
    await recordFindings(v, { variant: 'fatty' });
    await release(v);
    today.push({ ...v, stage: 'released' });
    note(v, 'whole abdomen released, mild fatty liver');
  }

  // 2. An AMENDED X-ray report — two versions, so the amendment history has something in it.
  // [1.143.0] Back: from [1.129.0] X-ray kept no report here, and this was an exam marked done.
  {
    // An amendment is re-issued to whoever received the first version, so it needs a referrer.
    const v = await makeVisit({ person: TODAY_POOL.borja, category: 'Xray', test: /chest/i, referrerIndex: 2, notes: 'Cough for two weeks' });
    await payFor(v, 'GCash');
    await recordFindings(v);
    // [1.173.0] The first report goes out, as it did in the clinic, before the correction: it has its
    // own verification code, so a patient holding that printout is told "replaced", not "not found".
    await release(v);
    await amend(v, {
      findings: para('Minimal linear densities are seen in the left lung base. The rest of the lung fields are clear.',
        'The heart is not enlarged. The hemidiaphragms and the costophrenic sulci are intact.',
        'IMPRESSION:\nMINIMAL LEFT BASAL ATELECTASIS. NO CONSOLIDATION.'),
      remarks: 'Corrected on review by the radiologist.',
      reason: 'The first report missed a left basal finding seen on re-review',
    });
    await release(v);
    today.push({ ...v, stage: 'released' });
    note(v, 'AMENDED chest X-ray report (v2), released');
  }

  // 2b. And an amended LABORATORY result. [1.70.0]
  //
  // result-version-timeline.spec looks for one in LABORATORY — it drives the laboratory
  // technician's own history screen, which is where a lab amendment would be read back.
  {
    const v = await makeVisit({ person: TODAY_POOL.llamas, category: 'Laboratory', test: 'Lipid Profile', referrerIndex: 1, notes: 'Hypertension, maintenance medicines' });
    await payFor(v, 'Cash');
    // A comment on both versions as well as the grid (a laboratory form's COMMENT box is
    // `findings`): the superseded version keeps its findings, which is what
    // result-version-timeline.spec reads back and strikes through.
    await recordFindings(v, { values: { cholesterol: 286 }, findings: 'Elevated total cholesterol.' });
    await release(v);
    await amend(v, {
      findings: 'Total cholesterol within the desirable level.',
      values: { cholesterol: 186 },
      reason: 'Cholesterol transcribed as 286; corrected to 186 against the analyser printout',
    });
    await release(v);
    today.push({ ...v, stage: 'released' });
    note(v, 'AMENDED lipid profile (v2), released');
  }

  // 3. A markedly abnormal result, released. The clinic does not call panic values back — the
  // reference range printed beside the figure is what flags it, and the report goes to the
  // doctor who asked for the test.
  {
    // Names a referrer, which is the point of the scenario: a result this far out of range is
    // read by the requesting physician, so that field has to be populated.
    const v = await makeVisit({ person: TODAY_POOL.velez, category: 'Laboratory', test: 'Fasting Blood Sugar (FBS)', referrerIndex: 0, notes: 'Known diabetic, missed medicines' });
    await payFor(v, 'Cash');
    await recordFindings(v, {
      values: { fbs: 452 },
      findings: 'Markedly elevated fasting blood sugar. A repeat run on the same specimen confirms the value. For physician review.',
    });
    await release(v);
    today.push({ ...v, stage: 'released' });
    note(v, 'markedly high fasting blood sugar released to the referring physician');
  }

  // 4. Findings recorded, awaiting authorisation — the 'Waiting for Release' state.
  {
    const v = await makeVisit({ person: TODAY_POOL.pabillore, category: 'Laboratory', test: 'Fasting Blood Sugar (FBS)', notes: 'Company check-up' });
    await payFor(v, 'Cash');
    await recordFindings(v, { values: { fbs: 108 } });
    today.push({ ...v, stage: 'recorded' });
    note(v, 'fasting blood sugar recorded, awaiting release');
  }

  // 5. A senior citizen and a PWD, SETTLED — otherwise the BIR statutory register is empty, since
  //    it reads from payments rather than from entitlements. An empty register looks broken.
  for (const [person, d, label, idNumber, test] of [
    [TODAY_POOL.villareal, senior, 'Senior Citizen', 'OSCA-0412871', 'KUB / Prostate'],
    [TODAY_POOL.ebarle, pwd, 'PWD', 'PWD-10-4305-0001276', 'Pelvic Ultrasound'],
  ]) {
    const v = await makeVisit({ person, category: 'Ultrasound', test });
    await call(`/discounts/visit/${v.visit.id}`, {
      method: 'POST', token: tok.cashier, body: { discountTypeId: d.id, idNumber },
    });
    const paid = await payFor(v, 'Cash');
    today.push({ ...v, stage: 'paid' });
    note(v, `${label} PAID: gross ${v.price.toFixed(2)}, less VAT ${paid.vat_amount}, less 20% ${paid.discount_amount} = ${paid.amount}`);
  }

  // 6. Paid and released to the departments — live on the worklists.
  //
  // These carry a referring physician. They are the tickets a technician actually looks at, and
  // the worklist shows "Ref: Dr. …" beside the test — without one on any live ticket the column
  // is permanently blank and the feature is invisible in a demo.
  for (const [i, [person, category, test, notes]] of [
    [TODAY_POOL.jamis, 'Laboratory', 'Urinalysis', 'Burning sensation on urination'],
    [TODAY_POOL.yap, 'Xray', /chest/i, 'Pre-employment requirement'],
    [TODAY_POOL.lagbas, 'Ultrasound', 'BPS', '34 weeks pregnant, referred by OB-GYN'],
  ].entries()) {
    const v = await makeVisit({ person, category, test, referrerIndex: i, notes });
    await payFor(v, pick(COUNTER_METHODS, i));
    today.push({ ...v, stage: 'paid' });
    note(v, `paid, on the ${v.category} worklist`);
  }

  // 7. An HMO patient with a pending pre-authorisation, for the Service Requests screen.
  {
    // Carries a referring physician: an HMO claim requires one [1.23.0], and this is the visit
    // the Service Requests screen opens, so it is also where Admin sees the field populated.
    const v = await makeVisit({
      person: TODAY_POOL.chaves, category: 'Ultrasound', test: 'Thyroid', patientTypeName: 'HMO', referrerIndex: 3,
      notes: 'Neck swelling, for evaluation',
    });
    const providers = (await call('/hmo/providers', { token: tok.receptionist })).data.providers;
    await call('/hmo/request', {
      method: 'POST', token: tok.receptionist,
      body: { hmoProviderId: providers[0].id, approvalCode: 'LOA-2026-091534', visitTestIds: [v.visitTestId] },
    });
    today.push({ ...v, stage: 'waiting' });
    note(v, `HMO pre-auth pending (${providers[0].name})`);
  }

  // 8. The latest arrivals, awaiting payment — the cashier's billing queue. A senior and a PWD
  //    among them, so the statutory discount and its arithmetic are visible at the till.
  for (const [person, category, test, notes, discount] of [
    [TODAY_POOL.ocampo, 'Ultrasound', 'Whole Abdomen', 'Bloating after meals', [senior, 'OSCA-0398254']],
    [TODAY_POOL.dagondon, 'Laboratory', 'Complete Blood Count (CBC)', 'Easy fatigability', [pwd, 'PWD-10-4305-0002044']],
    [TODAY_POOL.bacarrisas, 'Xray', /chest/i, 'Annual physical exam', null],
    [TODAY_POOL.maglangit, 'Laboratory', 'Lipid Profile', 'Company check-up', null],
    [TODAY_POOL.tagailo, 'Laboratory', 'Blood Typing', 'Pre-employment requirement', null],
  ]) {
    const v = await makeVisit({ person, category, test, notes });
    if (discount) {
      await call(`/discounts/visit/${v.visit.id}`, {
        method: 'POST', token: tok.cashier, body: { discountTypeId: discount[0].id, idNumber: discount[1] },
      });
    }
    today.push({ ...v, stage: 'waiting' });
    note(v, `awaiting payment (${v.test.name})${discount ? `, ${discount[0].name}` : ''}`);
  }

  // Spread today's visits across the clinic's day, in the order they arrived. The API stamped
  // every one with the same minute, which reads as "everyone walked in at once" and gives every
  // department a turnaround of 0 minutes. Skipped before 9 a.m., when there is no day to spread.
  await retimeToday(today);

  // ── HISTORY: two months of finished visits, then backdated [1.125.0] ─────────────────────
  // Without this the revenue trend, staff workload and every date-range report are empty, which
  // reads as broken rather than new. About sixty people over sixty days, one to four visits a day,
  // each visit a mix the clinic really sees, about one in six with something out of range.
  const historical = [];
  // The database's own clock, so the notifications this history raises can be found again below.
  const historyStartedAt = (await db.query('SELECT clock_timestamp() AS t')).rows[0].t;
  const L = (name) => ['Laboratory', name];
  const CBC = L('Complete Blood Count (CBC)');
  const UA = L('Urinalysis');
  const FBS = L('Fasting Blood Sugar (FBS)');
  const LIPID = L('Lipid Profile');
  const CREA = L('Creatinine');
  const BUA = L('Blood Uric Acid (BUA)');
  const SGPT = L('SGPT');
  const ageOf = (birthdate) => {
    const b = new Date(`${birthdate}T12:00:00`);
    const now = new Date();
    return now.getFullYear() - b.getFullYear() - (now < new Date(now.getFullYear(), b.getMonth(), b.getDate()) ? 1 : 0);
  };
  // Why people come, what they are sent for, and who it suits. `sick` is the version of the visit
  // with something out of range, keyed by test name.
  const VISIT_KINDS = [
    { weight: 2, notes: 'Pre-employment requirement', tests: [CBC, UA, L('Stool Exam'), ['Xray', 'Chest PA']], fits: (a) => a >= 18 && a <= 45,
      sick: { 'Stool Exam': { values: { ova_of_parasites: 'ASCARIS LUMBRICOIDES 1-2', consistency: 'SOFT' } } } },
    { weight: 1, notes: 'Annual physical exam', tests: [CBC, FBS, LIPID, CREA, BUA, SGPT, UA, ['Xray', 'Chest PA']], fits: (a) => a >= 30,
      sick: { 'Lipid Profile': { values: { cholesterol: 252, triglycerides: 205, hdl: 40, ldl: 171.0, vldl: 41.0, chol_hdl_ratio: 6.3 } },
        'Chest PA': { variant: 'cardiomegaly' } } },
    { weight: 2, notes: 'Diabetic, maintenance follow-up', tests: [FBS, L('HbA1c'), CREA], fits: (a) => a >= 40, referred: true,
      sick: { 'Fasting Blood Sugar (FBS)': { values: { fbs: 162 } }, HbA1c: { values: { hba1c: 7.9 } } } },
    { weight: 2, notes: 'Hypertensive, routine monitoring', tests: [LIPID, FBS, CREA, BUA], fits: (a) => a >= 40, referred: true,
      sick: { 'Lipid Profile': { values: { cholesterol: 268, triglycerides: 221, hdl: 38, ldl: 185.8, vldl: 44.2, chol_hdl_ratio: 7.1 } },
        'Blood Uric Acid (BUA)': { values: { bua: 8.3 } } } },
    { weight: 2, notes: 'Painful urination', tests: [UA, CBC], fits: () => true,
      sick: { Urinalysis: { values: { appearance: 'TURBID', protein: 'TRACE', wbc: '15-20', rbc: '2-4', bacteria: 'MANY', epithelial_cells: 'MODERATE' } },
        'Complete Blood Count (CBC)': { values: { wbc: 12.6, neutrophils: 74, lymphocytes: 18, monocytes: 5, eosinophils: 2, basophils: 1 } } } },
    { weight: 1, notes: 'Fever for three days', tests: [CBC, L('Clotting Time / Bleeding Time (CT BT)')], fits: () => true, referred: true,
      sick: { 'Complete Blood Count (CBC)': { values: { wbc: 3.6, platelet_count: 96, neutrophils: 42, lymphocytes: 48, monocytes: 7, eosinophils: 2, basophils: 1 } } } },
    { weight: 2, notes: 'Neck swelling, for evaluation', tests: [L('TSH'), L('FT4'), ['Ultrasound', 'Thyroid']], fits: (a) => a >= 20, referred: true,
      sick: { TSH: { values: { tsh: 6.9 } }, FT4: { values: { ft4: 10.4 } }, Thyroid: { variant: 'thyroidNodule' } } },
    { weight: 4, notes: 'Upper abdominal pain on and off', tests: [['Ultrasound', 'Whole Abdomen']], fits: () => true,
      sick: { 'Whole Abdomen': { variant: 'fatty' } } },
    { weight: 3, notes: 'Right upper quadrant pain after fatty meals', tests: [['Ultrasound', 'HBT'], SGPT], fits: (a) => a >= 25,
      sick: { HBT: { variant: 'gallstones' }, SGPT: { values: { sgpt_alt: 68 } } } },
    { weight: 3, notes: 'Flank pain', tests: [['Ultrasound', 'KUB / Prostate'], UA, CREA], fits: () => true, referred: true,
      sick: { 'KUB / Prostate': { variant: 'kidneyStone' }, Urinalysis: { values: { rbc: '10-15' } } } },
    { weight: 3, notes: 'Prenatal check-up', packages: ['A'], fits: (a, sex) => sex === 'Female' && a >= 19 && a <= 38, referred: true,
      always: { 'Pelvic Ultrasound': { variant: 'pregnancy2' } } },
    { weight: 2, notes: 'Missed period, for confirmation', tests: [['Ultrasound', 'Trans-vaginal (TVS)'], CBC, UA], fits: (a, sex) => sex === 'Female' && a >= 19 && a <= 40, referred: true,
      always: { 'Trans-vaginal (TVS)': { variant: 'pregnancy' } } },
    { weight: 3, notes: 'Irregular menstruation', tests: [['Ultrasound', 'Pelvic Ultrasound']], fits: (a, sex) => sex === 'Female' && a >= 20 && a <= 55,
      sick: { 'Pelvic Ultrasound': { variant: 'myoma' } } },
    { weight: 1, notes: 'Low back pain', tests: [['Xray', 'Lumbo-Sacral APL (LS)']], fits: (a) => a >= 35,
      sick: { 'Lumbo-Sacral APL (LS)': { variant: 'spondylosis' } } },
    { weight: 1, notes: 'Knee pain on walking', tests: [['Xray', 'Knee APL'], BUA], fits: (a) => a >= 45,
      sick: { 'Knee APL': { variant: 'osteoarthritis' }, 'Blood Uric Acid (BUA)': { values: { bua: 7.9 } } } },
    { weight: 1, notes: 'Recurring headache and colds', tests: [['Xray', 'Paranasal Sinuses (PNS)']], fits: () => true,
      sick: { 'Paranasal Sinuses (PNS)': { variant: 'sinusitis' } } },
    { weight: 2, notes: 'Cough for two weeks', tests: [['Xray', 'Chest PA'], CBC], fits: () => true, referred: true,
      sick: { 'Chest PA': { variant: 'pneumonia' } } },
    { weight: 2, notes: 'Frequent urination at night', tests: [['Ultrasound', 'KUB / Prostate'], UA], fits: (a, sex) => sex === 'Male' && a >= 50, referred: true,
      sick: { 'KUB / Prostate': { variant: 'prostate' } } },
    { weight: 1, notes: 'Health certificate requirement', tests: [L('Hepatitis B Screening'), L('HIV Screening'), L('VDRL / Syphilis')], fits: (a) => a >= 18 && a <= 50 },
    { weight: 1, notes: 'Blood donation screening', tests: [L('Blood Typing'), CBC], fits: (a) => a >= 18 && a <= 55 },
    { weight: 2, notes: 'Epigastric pain and bloating', tests: [['Ultrasound', 'Upper Abdomen']], fits: (a) => a >= 18,
      sick: { 'Upper Abdomen': { variant: 'gallstones' } } },
    { weight: 2, notes: '33 weeks pregnant, fetal well-being', tests: [['Ultrasound', 'BPS']], fits: (a, sex) => sex === 'Female' && a >= 19 && a <= 38, referred: true },
    { weight: 1, notes: 'Painless scrotal swelling', tests: [['Ultrasound', 'Scrotum']], fits: (a, sex) => sex === 'Male' && a >= 15 },
  ].filter((kind) => (kind.tests || []).every(([c]) => OFFERED.includes(c)));

  // A deck with each kind as many times as its weight, walked with a stride coprime to its length
  // so every card is reached. Stepping 5 through 20 kinds reached only four of them, which made the
  // history mostly annual physicals and chest X-rays at an ultrasound clinic. [1.125.0]
  const KIND_DECK = VISIT_KINDS.flatMap((kd) => Array(kd.weight || 1).fill(kd));
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const STRIDE = [11, 13, 17, 19, 23, 29].find((n) => gcd(n, KIND_DECK.length) === 1);

  const providers = (await call('/hmo/providers', { token: tok.receptionist })).data.providers;
  // [1.178.0] Four months, so the reports have quarters and month-on-month to compare and a
  // returning patient's record goes back more than one visit. Up to yesterday; today is below.
  const HISTORY_DAYS = 120;
  const VISITS_PER_DAY = [2, 3, 1, 3, 2, 4, 2, 3, 1, 2];
  let k = 0;
  for (let daysAgo = HISTORY_DAYS; daysAgo >= 1; daysAgo--) {
    // The clinic is closed on Sundays and shuts at noon on Saturdays, so the history keeps to the
    // days and hours it is open. [1.90.0]
    const day = new Date();
    day.setDate(day.getDate() - daysAgo);
    const weekday = day.getDay();
    if (weekday === 0) continue;
    const perDay = weekday === 6 ? Math.min(2, VISITS_PER_DAY[daysAgo % 10]) : VISITS_PER_DAY[daysAgo % 10];
    for (let i = 0; i < perDay; i++, k++) {
      // Stride 7 through the pool: everyone is seen before anyone returns, about a month apart.
      const person = HISTORY_POOL[(k * 7) % HISTORY_POOL.length];
      const age = ageOf(person[3]);
      const start = (k * STRIDE) % KIND_DECK.length;
      const kind = [...KIND_DECK.slice(start), ...KIND_DECK.slice(0, start)].find((kd) => kd.fits(age, person[2]));
      const sick = (k * 7) % 6 === 0;
      // One member in eight carries HMO cover; their visits are claimed and approved before the till.
      const hmoMember = ((k * 7) % HISTORY_POOL.length) % 8 === 3 && providers.length > 0;
      const referred = hmoMember || kind.referred || k % 3 === 0;

      const v = await makeVisit({
        person, tests: kind.tests || [], packageCodes: kind.packages || [],
        patientTypeName: hmoMember ? 'HMO' : 'Self Pay', referrerIndex: referred ? k : null,
        notes: kind.notes, date: day,
      });

      if (hmoMember) {
        const claim = (await call('/hmo/request', {
          method: 'POST', token: tok.receptionist,
          body: { hmoProviderId: providers[0].id, memberNumber: `1CH-${String(204310 + k * 37).padStart(7, '0')}`, visitTestIds: v.items.map((it) => it.visitTestId) },
        })).data;
        const claimId = claim.request?.id || claim.hmoRequest?.id;
        await call(`/hmo/request/${claimId}/approve`, {
          method: 'PUT', token: tok.admin, body: { approvalCode: `LOA-${day.getFullYear()}-${String(31000 + k * 13)}` },
        });
      } else if (age >= 60 && senior && k % 2 === 0) {
        // Statutory discounts for the seniors, so the BIR register has months behind it.
        await call(`/discounts/visit/${v.visit.id}`, {
          method: 'POST', token: tok.cashier, body: { discountTypeId: senior.id, idNumber: `OSCA-04${String(10000 + k * 97).slice(-5)}` },
        });
      } else if (pwd && k % 23 === 11) {
        await call(`/discounts/visit/${v.visit.id}`, {
          method: 'POST', token: tok.cashier, body: { discountTypeId: pwd.id, idNumber: `PWD-10-4305-${String(1000 + k * 7).padStart(7, '0')}` },
        });
      }

      await payFor(v, k % 4 === 1 ? 'GCash' : k % 9 === 0 ? 'Bank' : CASH_METHOD);
      await recordVisit(v, { ...(kind.always || {}), ...(sick ? (kind.sick || {}) : {}) });
      await releaseVisit(v);
      historical.push({ ...v, daysAgo, slot: i, saturday: weekday === 6 });
    }
  }

  // [1.173.0] The demo patient's own family, as a returning patient's portal looks. Elena Cabrera
  // (client@enlogada.com) had two upcoming bookings and nothing finished, so her Results held two
  // tests marked Pending and no report to open, and her son Noah had nothing at all. They now have
  // past visits through the same path as everyone (paid, a report on the clinic's form, released),
  // backdated with the rest below, on days the clinic is open.
  {
    const familyToken = await login('client@enlogada.com');
    await ensureDemoFamily(familyToken, tok.receptionist);
    const family = (await call('/patients/my-profiles', { token: familyToken })).data.patients || [];
    const openDay = (wanted) => {
      for (let ago = wanted; ; ago++) {
        const d = new Date(); d.setDate(d.getDate() - ago);
        if (d.getDay() !== 0) return { daysAgo: ago, saturday: d.getDay() === 6 };
      }
    };
    const localDate = (value) => {
      const d = new Date(value);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const visitsFor = [
      { who: 0, ago: 12, notes: 'Annual physical exam', tests: [CBC, FBS, LIPID, UA, ['Ultrasound', 'Pelvic Ultrasound']], pay: 'GCash' },
      { who: 0, ago: 36, notes: 'Cholesterol follow-up', tests: [LIPID, FBS], pay: CASH_METHOD },
      { who: 1, ago: 20, notes: 'School requirement', tests: [CBC, UA], pay: CASH_METHOD },
    ];
    for (const [n, plan] of visitsFor.entries()) {
      // By name, not position: another profile on the account would shift the list. [1.186.0]
      const wanted = DEMO_FAMILY[plan.who];
      const prof = family.find((p) => p.first_name === wanted.firstName && p.last_name === wanted.lastName);
      if (!prof) continue;
      const birthdate = localDate(prof.birthdate);
      const key = `${prof.first_name} ${prof.last_name}`;
      if (!records.has(key)) records.set(key, { patient: prof, sex: prof.sex, seed: 900 + n, birthdate });
      try {
        // The visit's own day goes on its reports too, or a report from two weeks ago says today.
        const when = openDay(plan.ago);
        const day = new Date(); day.setDate(day.getDate() - when.daysAgo);
        const v = await makeVisit({ person: [prof.first_name, prof.last_name, prof.sex, birthdate], tests: plan.tests, notes: plan.notes, date: day });
        await payFor(v, plan.pay);
        await recordVisit(v);
        await releaseVisit(v);
        historical.push({ ...v, ...when, slot: n });
      } catch (err) {
        logger.warn(`  ${key}'s past visit skipped: ${err.message}`);
      }
    }
  }

  // [1.178.0] Four of the clinic's own released reports, as the clinic issued them: the scanned page
  // (and for the X-ray the film) is the result file, so the patient's copy, its DIGITAL COPY watermark
  // and its verification code are shown on real documents. Real patients, kept at the clinic's
  // request; the files live in backend/seed-reports/ (git-ignored, never committed) and a missing one
  // is skipped with a warning.
  {
    const dir = path.resolve(__dirname, '..', '..', 'seed-reports');
    const daysAgoOf = (iso) => {
      const [y, m, d] = iso.split('-').map(Number);
      const then = new Date(y, m - 1, d);
      const now = new Date(); now.setHours(0, 0, 0, 0);
      return { daysAgo: Math.round((now - then) / 86400000), saturday: then.getDay() === 6, day: then };
    };
    const REAL = [
      {
        person: ['Melani', 'Capangpangan', 'Female', '1994-03-14'], on: '2026-10-06', notes: 'Left ankle injury',
        tests: [['Xray', 'Ankle APL']], pay: CASH_METHOD,
        pages: ['capangpangan-melani-xray-left-ankle-report.jpg', 'capangpangan-melani-xray-left-ankle-film.png'],
        findings: 'A comminuted fracture is seen at the distal 3rd of the fibula with the distal fractured segment displaced laterally.\nJoint spaces are intact.\nSoft tissue swelling is noted around the ankle joint.\n\nIMPRESSION: FRACTURE, FIBULA, LEFT AS DESCRIBED',
      },
      {
        person: ['Maria Zoe', 'Abao', 'Female', '1998-08-21'], on: '2026-10-08', notes: 'Complete blood count',
        tests: [['Laboratory', 'Complete Blood Count (CBC)']], pay: 'GCash',
        pages: ['abao-maria-zoe-cbc.jpg'],
        findings: 'WBC 3.9 x10^9/L (low); RBC 5.4 x10^12/L; Hemoglobin 15.1 g/dl (high); Hematocrit 41.6 %; MCV 77.3 fL; MCH 28.1 pg; MCHC 36.3 g/dl (high); Platelet count 123 x10^9/L (low).\nDifferential: Neutrophils 22.6 % (low); Lymphocytes 55.4 % (high); Monocytes 16.4 % (high); Eosinophils 5.0 %; Basophils 0.6 %. RDW-CV 12.3 %.',
      },
      {
        // The paper is dated 05 June 2024 (file no. 2024-1371); placed in this history's window.
        person: ['Benvinido', 'Bultron', 'Male', '1975-02-10'], on: '2026-09-10', notes: 'KUB and lower abdomen ultrasound',
        tests: [['Ultrasound', 'KUB / Prostate'], ['Ultrasound', 'Lower Abdomen']], pay: CASH_METHOD,
        pages: ['bultron-benvinido-ultrasound-kub-lower-abdomen.jpg'],
        findings: 'Right kidney 9.89 x 5.45 x 4.55 cm, CT 1.55 cm. Left kidney 10.08 x 5.51 x 5.04 cm, CT 1.38 cm. Prostate gland 3.74 x 3.47 x 3.49 cm (wt. 23.72 gms).\nBoth kidneys are normal in size and echopattern. No lithiasis nor pelvocaliectasia noted. Both ureters are undilated. The urinary bladder is physiologically distended with smooth and not thickened wall. No intravesical lithiasis seen. The prostate gland is not enlarged. However, calcifications are seen. The central and peripheral prostatic zones are devoid of focal mass. The appendix was not visualized due to intervening gas. Bowel loops are unremarkable. No intra-abdominal mass, abscess-formation nor ascites seen.\n\nIMPRESSION: PROSTATIC CONCRETION. NEGATIVE ULTRASOUND STUDY OF BOTH KIDNEYS, URETERS AND URINARY BLADDER',
      },
    ];
    /** One file for the result: an image as it is, or several pages (report and film) as one PDF. */
    const reportFile = async (pages) => {
      const files = pages.map((name) => path.join(dir, name));
      const missing = files.find((f) => !fs.existsSync(f));
      if (missing) throw new Error(`${path.basename(missing)} is not in backend/seed-reports`);
      if (files.length === 1) {
        const png = files[0].endsWith('.png');
        return { bytes: fs.readFileSync(files[0]), type: png ? 'image/png' : 'image/jpeg', name: path.basename(files[0]) };
      }
      const { PDFDocument } = require('pdf-lib');
      const pdf = await PDFDocument.create();
      for (const f of files) {
        const img = f.endsWith('.png') ? await pdf.embedPng(fs.readFileSync(f)) : await pdf.embedJpg(fs.readFileSync(f));
        // A4 width, the image's own proportions.
        const width = 595;
        const height = (img.height / img.width) * width;
        pdf.addPage([width, height]).drawImage(img, { x: 0, y: 0, width, height });
      }
      return { bytes: Buffer.from(await pdf.save()), type: 'application/pdf', name: path.basename(files[0]).replace(/-report\.jpg$/, '.pdf') };
    };
    for (const [n, r] of REAL.entries()) {
      try {
        const file = await reportFile(r.pages);
        const when = daysAgoOf(r.on);
        const v = await makeVisit({ person: r.person, tests: r.tests, notes: r.notes, date: when.day });
        await payFor(v, r.pay);
        for (const item of v.items) {
          // [1.180.0] The scan alone; `findings` stays here only as a transcription for whoever edits this.
          const body = new FormData();
          body.append('file', new Blob([file.bytes], { type: file.type }), file.name);
          await postResult({ ...v, ...item }, body);
        }
        await releaseVisit(v);
        historical.push({ ...v, daysAgo: when.daysAgo, saturday: when.saturday, slot: n });
        stages.push(`${r.person[0]} ${r.person[1]} — ${r.on}, the clinic's own report attached and released`);
      } catch (err) {
        logger.warn(`  ${r.person[0]} ${r.person[1]}'s report skipped: ${err.message}`);
      }
    }
  }

  // Backdate in one transaction. Everything above was created "now" by the API; this is the only
  // step that cannot go through it, because no endpoint legitimately says "this happened last
  // Tuesday" — and rightly so.
  await db.withTransaction(async () => {
    for (const h of historical) {
      const shift = `${h.daysAgo} days`;

      // Spread each visit across a plausible working day instead of collapsing it to the instant
      // the seeder ran. Turnaround and wait-time reporting measures the gap between these
      // timestamps, and a dataset where check-in, payment and release all share one second makes
      // every one of those figures read 0m — which looks like a broken metric rather than an
      // artificial fixture. Measured before this: every category reported "avg 0m median 0m".
      //
      // The numbers are per-modality and roughly what each actually takes: bloods come back
      // inside the hour, a scan needs the room and a radiographer.
      const TURNAROUND_MINUTES = { Laboratory: 45, ECG: 25, Xray: 70, Ultrasound: 95 };
      // 08:00-15:00 on a weekday, 08:00-10:00 on a Saturday; each of a day's visits at its own hour.
      const arrival = h.saturday ? 8 + ((h.daysAgo + h.slot) % 3) : 8 + ((h.daysAgo + h.slot * 3) % 8);
      const waitToPay = 4 + (h.daysAgo % 17);                    // a few minutes at the desk
      const turnaround = TURNAROUND_MINUTES[h.category] ?? 60;
      // ±25% jitter, deterministic per visit so a reseed is reproducible.
      const jitter = 1 + (((h.daysAgo * 7 + h.visit.id) % 50) - 25) / 100;
      const releaseAfter = Math.round(turnaround * jitter);

      await db.query(
        `UPDATE patient_visits
            SET created_at = (CURRENT_DATE - $2::interval) + make_interval(hours => $3),
                updated_at = (CURRENT_DATE - $2::interval) + make_interval(hours => $3)
          WHERE id = $1`,
        [h.visit.id, shift, arrival]
      );
      await db.query(
        `UPDATE visit_tests
            SET created_at = (CURRENT_DATE - $2::interval) + make_interval(hours => $3, mins => 2)
          WHERE patient_visit_id = $1`,
        [h.visit.id, shift, arrival]
      );
      await db.query(
        `UPDATE payments
            SET paid_at = (CURRENT_DATE - $2::interval) + make_interval(hours => $3, mins => $4)
          WHERE patient_visit_id = $1`,
        [h.visit.id, shift, arrival, waitToPay]
      );
      await db.query(
        `UPDATE test_results
            SET released_at    = (CURRENT_DATE - $2::interval) + make_interval(hours => $3, mins => $4),
                authorised_at  = (CURRENT_DATE - $2::interval) + make_interval(hours => $3, mins => $4)
          WHERE visit_test_id IN (SELECT id FROM visit_tests WHERE patient_visit_id = $1)
            AND authorised_at IS NOT NULL`,
        [h.visit.id, shift, arrival, waitToPay + releaseAfter]
      );
      // An HMO claim is filed at the desk and approved before the patient reaches the till.
      await db.query(
        `UPDATE hmo_requests
            SET created_at    = (CURRENT_DATE - $2::interval) + make_interval(hours => $3, mins => 1),
                approved_date = (CURRENT_DATE - $2::interval) + make_interval(hours => $3, mins => 3)
          WHERE id IN (SELECT hrt.hmo_request_id FROM hmo_request_tests hrt
                         JOIN visit_tests vt ON vt.id = hrt.visit_test_id
                        WHERE vt.patient_visit_id = $1)`,
        [h.visit.id, shift, arrival]
      );
    }
  });

  // The staff were told about all of this weeks ago, as it happened. [1.125.0] Raised now, two
  // months of payments, releases and HMO approvals sat unread on every bell (99+), which no clinic
  // opens its morning to. Today's notifications stay.
  await db.query(
    'DELETE FROM notification_reads WHERE event_id IN (SELECT id FROM notification_events WHERE created_at >= $1)',
    [historyStartedAt]
  );
  await db.query('DELETE FROM notification_events WHERE created_at >= $1', [historyStartedAt]);
  // [1.157.0] Nobody confirmed a same-day repeat: these visits are a month apart once backdated.
  await db.query(
    "DELETE FROM audit_log WHERE action = 'visit_test.repeat_confirmed' AND created_at >= $1",
    [historyStartedAt]
  );

  // ── Patient feedback [1.112.0] ────────────────────────────────────────────────────────────
  // The paper forms reception typed in for the fortnight's walk-ins, as the clinic's own form
  // reads: mostly MAAYO, a few OKAY LANG, and two DILI MAAYO worth following up. Comments are
  // what patients write on the slip, in Cebuano. One patient left the name blank. Ratings are in
  // question order; null leaves that row unticked, as patients do.
  const FEEDBACK = [
    { ratings: [3, 3, 3, 3], comment: 'Salamat kaayo, paspas ang serbisyo ug buotan ang mga staff.' },
    { ratings: [3, 2, 3, 3], comment: 'Medyo dugay ang result sa ultrasound pero okay ra.' },
    { ratings: [3, 3, 3, 2], comment: 'Limpyo ang clinic. Ang CR lang kulang ug tissue.' },
    { ratings: [3, 3, 3, 3], comment: null },
    { ratings: [2, 3, 3, 1], comment: 'Walay tubig sa CR pag-abot nako sa buntag.' },
    { ratings: [3, 3, 3, 3], comment: 'Very accommodating ang receptionist. Thank you!' },
    { ratings: [3, 3, 2, null], comment: 'Init kaayo sa waiting area, dugangan unta ug electric fan.', nameHidden: true },
    { ratings: [3, 1, 3, 3], comment: 'Na-delay ug usa ka adlaw ang akong result.' },
    { ratings: [3, 3, 3, 3], comment: 'Maayo kaayo ang pag-atiman sa akong mama.' },
    { ratings: [3, 3, 3, 3], comment: 'Klaro kaayo ang pag-explain sa sonologist.' },
    { ratings: [3, 2, 3, 3], comment: 'Taas ang pila sa buntag pero dali ra ang result.' },
    { ratings: [3, 3, 3, 3], comment: null, nameHidden: true },
    { ratings: [2, 3, 3, 3], comment: 'Sana mas daghan pa ang lingkuranan sa waiting area.' },
    { ratings: [3, 3, 3, 3], comment: 'Nindot ang serbisyo, mobalik ko diri.' },
    { ratings: [3, 3, 2, 3], comment: 'Okay ra tanan, medyo init lang.' },
    { ratings: [3, 3, 3, 3], comment: 'Thank you sa pag-assist sa akong lolo.' },
    { ratings: [1, 3, 3, 3], comment: 'Dugay ko na-entertain sa counter.' },
    { ratings: [3, 3, 3, 3], comment: 'Paspas ang X-ray ug buotan ang radtech.' },
  ];
  const feedbackQuestions = (await call('/feedback/questions', { token: tok.receptionist })).data.questions;
  // [1.173.0] Spread through the recent weeks, as forms come in. The first eighteen of the history
  // were its oldest fortnight, so Patient Feedback, which opens on the last 30 days, read "0 forms".
  // The demo family's visits stay unrated, so the portal still asks Elena how her visit went.
  const rateable = [...historical]
    .filter((h) => !h.patient.user_id)
    .sort((a, b) => a.daysAgo - b.daysAgo);
  const rateStep = Math.max(1, Math.floor((rateable.length * 0.6) / FEEDBACK.length));
  const rated = rateable.filter((_, i) => i % rateStep === 0).slice(0, FEEDBACK.length);
  for (const [i, h] of rated.entries()) {
    const f = FEEDBACK[i];
    const answers = Object.fromEntries(
      feedbackQuestions.map((q, n) => [q.id, f.ratings[n]]).filter(([, rating]) => rating)
    );
    await call(`/feedback/visits/${h.visit.id}/paper`, {
      method: 'POST', token: tok.receptionist,
      body: { answers, comment: f.comment, language: 'ceb', nameHidden: Boolean(f.nameHidden) },
    });
  }
  // Handed back at the end of the visit, so typed in that afternoon rather than today.
  await db.query(
    `UPDATE patient_visits SET feedback_submitted_at = created_at + INTERVAL '3 hours'
      WHERE id = ANY($1::int[])`,
    [rated.map((h) => h.visit.id)]
  );
  // [1.173.0] And its Activity Log line with it: eighteen forms "typed" in the minute the seed ran
  // topped the log, which no front desk does.
  await db.query(
    `UPDATE audit_log al SET created_at = pv.feedback_submitted_at
       FROM patient_visits pv
      WHERE al.action = 'feedback.paper_recorded' AND al.entity_type = 'patient_visit'
        AND al.entity_id = pv.id AND pv.id = ANY($1::int[])`,
    [rated.map((h) => h.visit.id)]
  );

  // ── Appointments: the demo patient's online bookings, and the front desk's ────────────────
  const client = await login('client@enlogada.com');
  // Elena first, by name [1.186.0]: the bookings below take profiles[0], and another profile on the
  // account could sort ahead of her.
  const profiles = [...(await call('/patients/my-profiles', { token: client })).data.patients]
    .sort((a, b) => Number(b.first_name === DEMO_FAMILY[0].firstName && b.last_name === DEMO_FAMILY[0].lastName)
      - Number(a.first_name === DEMO_FAMILY[0].firstName && a.last_name === DEMO_FAMILY[0].lastName));
  // [1.192.0] Arrival windows, measured by the booking's tests when given (a fasting test is morning only).
  const openSlots = async (date, token, after = null, testIds = []) => {
    const slots = (await call(`/appointments/availability?date=${dateStr(date)}${testIds.length ? `&testIds=${testIds.join(',')}` : ''}`, { token })).data.slots || [];
    return slots
      .filter((s) => s && s.available !== false)
      .map((s) => (typeof s === 'string' ? s : s.time))
      .filter((t) => t && (!after || t.slice(0, 5) > after));
  };
  const nextDay = (base, n) => { const d = new Date(base); d.setDate(d.getDate() + n); return d; };

  if (profiles.length > 0) {
    try {
      // Two bookings, because the booking has two states worth seeing side by side: one still to
      // be paid (payment first: it holds its slot for the payment window, then is released) and
      // one already settled online, with its QR pass.
      const bookings = [
        { label: 'waiting to be paid (its slot is held for the payment window)', pay: false },
        { label: 'prepaid', pay: true },
      ];
      // Deliberately a test that NEEDS preparation — a Fasting Blood Sugar if the catalogue has
      // one. It was Laboratory[0], which is a CBC and needs nothing, so the seeded booking
      // showed no preparation note anywhere and the feature was invisible in a demo. FBS is
      // also the honest example: it is exactly the test somebody books online and then forgets
      // to fast for.
      const labTest = catalogue.Laboratory.find((t) => t.preparation) || catalogue.Laboratory[0];
      // On the next two open days, so the two passes read as two visits rather than one day's.
      let offset = 2;
      for (const plan of bookings) {
        let slotDate = null;
        let slots = [];
        for (let tries = 0; !slots.length && tries < 7; tries++, offset++) {
          slotDate = nextDay(new Date(), offset);
          slots = await openSlots(slotDate, client, null, [labTest.id]);
        }
        if (!slots.length) break;
        // [1.106.0] A patient's booking carries the doctor's signed request, which names the test.
        const booking = (await callMultipart('/appointments', {
          token: client,
          // The test goes with the booking: a booking with none is refused. [1.124.0]
          // [1.193.0] A patient's booking carries the dialog's tick: be there by the time shown.
          // Without it the booking is refused 400 and the demo patient had none.
          fields: { patientId: profiles[0].id, scheduledDate: dateStr(slotDate), scheduledTime: slots[0], testIds: [labTest.id], arrivalAcknowledged: 'true' },
          files: {
            doctorRequest: {
              name: 'doctor-request.pdf',
              type: 'application/pdf',
              buffer: doctorRequestPdf({
                patientName: `${profiles[0].first_name} ${profiles[0].last_name}`,
                testName: labTest.name,
                date: dateStr(new Date()),
              }),
            },
          },
        })).data.appointment;
        if (plan.pay) {
          const bill = (await call(`/payments/bill/${booking.patient_visit_id}`, { token: tok.cashier })).data.bill;
          await call('/payments', {
            method: 'POST', token: tok.cashier,
            body: {
              patientVisitId: booking.patient_visit_id, paymentMethod: 'GCash', amount: parseFloat(bill.totalAmount),
              referenceNumber: transferReference(booking.patient_visit_id),
            },
          });
        }
        stages.push(`${profiles[0].first_name} ${profiles[0].last_name} — online appointment ${dateStr(slotDate)}, ${plan.label} (QR booking pass)`);
      }
    } catch (err) {
      logger.warn(`  appointment booking skipped: ${err.message}`);
    }
  }

  // The front desk books ahead for patients at the counter, who pay there and then [1.132.0]. Two
  // of them later TODAY when the day still has room, so the Desk has bookings to check in; the
  // rest over the next working days.
  const nowTime = new Date();
  // [1.178.0] Today's pending work is 11:00 to 12:00, the bookings with it.
  const laterToday = '10:59';
  let dayOffset = 1;
  for (const [i, b] of BOOKING_POOL.entries()) {
    try {
      const { patient } = await patientFor(b.person);
      const booked = b.tests.map((t) => findTest(t instanceof RegExp ? 'Xray' : (/Abdomen|Pelvic|KUB|Trans/.test(t) ? 'Ultrasound' : 'Laboratory'), t));
      const ids = booked.map((t) => t.id);
      let date = null;
      let time = null;
      if (i < 2) {
        const todays = await openSlots(nowTime, tok.receptionist, laterToday, ids);
        if (todays.length) { date = nowTime; time = todays[0]; }
      }
      for (let tries = 0; !date && tries < 7; tries++, dayOffset++) {
        const candidate = nextDay(nowTime, dayOffset);
        const slots = await openSlots(candidate, tok.receptionist, null, ids);
        if (!slots.length) continue;                       // closed that day, or no window has room
        date = candidate;
        time = slots.find((t) => t.slice(0, 5) >= b.time) || slots[0];
        if (i % 2 === 1) dayOffset++;                     // about two bookings a day
      }
      if (!date) continue;
      const amount = booked.reduce((sum, t) => sum + parseFloat(t.price), 0);
      await call('/appointments', {
        method: 'POST', token: tok.desk,
        body: {
          patientId: patient.id, scheduledDate: dateStr(date), scheduledTime: time, notes: b.notes,
          testIds: booked.map((t) => t.id),
          payment: i % 3 === 2
            ? { paymentMethod: 'GCash', amount, referenceNumber: transferReference(5000000 + i) }
            : { paymentMethod: 'Cash', amount },
        },
      });
      stages.push(`${b.person[0]} ${b.person[1]} — booked for ${dateStr(date)} ${time.slice(0, 5)} at the front desk, paid`);
    } catch (err) {
      logger.warn(`  front-desk booking for ${b.person[0]} ${b.person[1]} skipped: ${err.message}`);
    }
  }

  // A booking for a later day was made on an earlier one. [1.90.0] The API stamps a booking with
  // today; moved one to three open days back, the way people book ahead. Since [1.92.0] a booking
  // joins the queue only when it is checked in, so this is about the dates the history and the
  // reports show, not about the queue. A booking for later TODAY keeps today's stamp.
  const seededPatients = [...records.values()].map((r) => r.patient.id);
  if (profiles.length > 0) seededPatients.push(profiles[0].id);
  const { rows: bookings } = await db.query(
    `SELECT a.id, a.patient_visit_id, (a.scheduled_date > CURRENT_DATE) AS ahead
       FROM appointments a JOIN patient_visits pv ON pv.id = a.patient_visit_id
      WHERE pv.patient_id = ANY($1) AND pv.created_at >= NOW() - interval '30 minutes'
      ORDER BY a.id`,
    [seededPatients]
  );
  const stampAppointment = (await db.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'appointments' AND column_name = 'created_at'`
  )).rowCount > 0;
  await db.withTransaction(async () => {
    for (const [i, b] of bookings.filter((row) => row.ahead).entries()) {
      // Made one to three OPEN days back (the clinic is closed on Sunday), inside that day's
      // opening hours, which end at noon on a Saturday. Picked in SQL, on the server's calendar.
      const { rows: [{ at }] } = await db.query(
        `SELECT to_char(day + make_interval(hours => CASE WHEN EXTRACT(DOW FROM day) = 6
                                                          THEN 9 + ($2::int % 3) ELSE 9 + $2::int END),
                        'YYYY-MM-DD HH24:MI:SS') AS at
           FROM (SELECT d::date AS day
                   FROM generate_series(CURRENT_DATE - 7, CURRENT_DATE - 1, interval '1 day') AS d
                  WHERE EXTRACT(DOW FROM d) <> 0
                  ORDER BY d DESC OFFSET $1 LIMIT 1) AS made`,
        [i % 3, i % 7]
      );
      await db.query(
        `UPDATE patient_visits SET created_at = $2::timestamp, updated_at = $2::timestamp WHERE id = $1`,
        [b.patient_visit_id, at]
      );
      if (stampAppointment) {
        await db.query(`UPDATE appointments SET created_at = $2::timestamp WHERE patient_visit_id = $1`, [
          b.patient_visit_id,
          at,
        ]);
      }
      // [1.173.0] Paid as it was made, so its receipt is dated with it. Left at the seed's minute,
      // every booking's receipt read "today, 1:38 PM", in a row, on Transaction History.
      await db.query(`UPDATE payments SET paid_at = $2::timestamp WHERE patient_visit_id = $1`, [b.patient_visit_id, at]);
    }
    // A booking for later today was made this morning, each at its own time, not all at the seed's.
    for (const [i, b] of bookings.filter((row) => !row.ahead).entries()) {
      const { rows: [{ at }] } = await db.query(
        `SELECT to_char(GREATEST(CURRENT_DATE + interval '8 hours 10 minutes',
                                 NOW() - make_interval(mins => 70 + $1::int * 35)), 'YYYY-MM-DD HH24:MI:SS') AS at`,
        [i]
      );
      await db.query(`UPDATE patient_visits SET created_at = $2::timestamp, updated_at = $2::timestamp WHERE id = $1`, [b.patient_visit_id, at]);
      if (stampAppointment) await db.query(`UPDATE appointments SET created_at = $2::timestamp WHERE patient_visit_id = $1`, [b.patient_visit_id, at]);
      await db.query(`UPDATE payments SET paid_at = $2::timestamp WHERE patient_visit_id = $1`, [b.patient_visit_id, at]);
    }
  });

  // Every ticket and receipt this run issued, renumbered to the day it now belongs to.
  await renumberSeeded([
    ...today.map((v) => v.visit.id),
    ...historical.map((h) => h.visit.id),
    ...bookings.map((b) => b.patient_visit_id),
  ]);

  await seedCashCounts();
  await retimeActivity(seedStartedAt);

  // ── Summary ──────────────────────────────────────────────────────────────────────────────
  const counts = await db.query(`
    SELECT
      (SELECT COUNT(*)::int FROM patient_visits WHERE created_at >= CURRENT_DATE AND created_at < CURRENT_DATE + 1) AS visits_today,
      (SELECT COUNT(*)::int FROM patient_visits) AS visits_total,
      (SELECT COUNT(*)::int FROM patients) AS patients,
      (SELECT COUNT(*)::int FROM payments WHERE payment_status = 'Paid' AND paid_at >= CURRENT_DATE AND paid_at < CURRENT_DATE + 1) AS paid_today,
      (SELECT COALESCE(SUM(amount),0)::numeric(10,2) FROM payments WHERE payment_status = 'Paid' AND paid_at >= CURRENT_DATE AND paid_at < CURRENT_DATE + 1) AS revenue_today,
      (SELECT COUNT(*)::int FROM test_results WHERE version > 1) AS amended,
      (SELECT COUNT(*)::int FROM appointments) AS appointments,
      (SELECT COUNT(*)::int FROM patient_visits WHERE feedback_submitted_at IS NOT NULL) AS feedback
  `);
  const c = counts.rows[0];

  logger.info('');
  logger.info("Today's workflow:");
  for (const line of stages) logger.info(`   • ${line}`);
  logger.info('');
  logger.info(`   patients            ${c.patients}`);
  logger.info(`   visits today        ${c.visits_today}   (${c.visits_total} including 120 days of history)`);
  logger.info(`   paid today          ${c.paid_today}   —  PHP ${c.revenue_today}`);
  logger.info(`   amended results     ${c.amended}`);
  logger.info(`   appointments        ${c.appointments}`);
  logger.info(`   feedback forms      ${c.feedback}`);
  logger.info('');
  logger.info('Every "today" screen filters on the current date, so re-run this before a demo.');
  logger.info('Frontend: http://localhost:5173');

  // Every file this run uploaded went to whichever backend answered ${API}. When that is not this
  // checkout's, the rows are here and the files are not, and each report opens on "missing from
  // storage" — 448 of them, silently, before this check existed. Said loudly instead.
  const missing = await findMissingDemoFiles({ afterResultId: before.result_id, afterVisitId: before.visit_id });
  if (missing.results.length || missing.requests.length) {
    logger.error('');
    logger.error(`${missing.results.length} result report(s) and ${missing.requests.length} doctor's request(s) this run created point at files ` +
      `missing from this checkout's uploads folder. The backend at ${API} is not storing files here — stop any other ` +
      'backend and re-run, or see repairMissingDemoFiles.js.');
    process.exit(1);
  }
  process.exit(0);
}

/**
 * Dates each Activity Log line this run wrote to the moment of the record it is about. [1.173.0]
 *
 * The API logs an action when it happens, which for a seed is the minute it ran, so the Activity Log
 * opened on fifty lines at "2:01 PM": discounts given and HMO claims approved two months ago. Run
 * last, once every visit, claim and report has its final time; a line with no record to follow keeps
 * its own.
 */
async function retimeActivity(since) {
  await db.withTransaction(async () => {
    await db.query(
      `UPDATE audit_log al SET created_at = COALESCE(pay.paid_at - interval '1 minute', pv.created_at + interval '3 minutes')
         FROM patient_visits pv
         LEFT JOIN payments pay ON pay.patient_visit_id = pv.id
        WHERE al.created_at >= $1 AND al.action = 'discount.applied'
          AND al.entity_type = 'patient_visit' AND al.entity_id = pv.id`,
      [since]
    );
    await db.query(
      `UPDATE audit_log al
          SET created_at = CASE WHEN al.action = 'hmo_request.approved'
                                THEN COALESCE(hr.approved_date, hr.created_at + interval '2 minutes')
                                ELSE hr.created_at END
         FROM hmo_requests hr
        WHERE al.created_at >= $1 AND al.action LIKE 'hmo_request.%'
          AND al.entity_type = 'hmo_request' AND al.entity_id = hr.id`,
      [since]
    );
    await db.query(
      `UPDATE audit_log al SET created_at = COALESCE(tr.authorised_at, tr.released_at, al.created_at)
         FROM test_results tr
        WHERE al.created_at >= $1 AND al.action LIKE 'result.%'
          AND al.entity_type = 'test_result' AND al.entity_id = tr.id`,
      [since]
    );
  });
}

/**
 * Sets today's arrival, payment and result times across the clinic's day so far. [1.89.0]
 *
 * The day runs from 08:00 to now (or to 17:00, if the seed runs after closing); with less than an
 * hour of it behind us there is nothing to spread and the API's own times stand. Queue tickets and
 * receipts are renumbered afterwards in the order these times give (renumberSeeded).
 */
async function retimeToday(visits) {
  if (visits.length === 0) return;
  const now = new Date();
  const hour = (h, m = 0) => { const d = new Date(now); d.setHours(h, m, 0, 0); return d.getTime(); };
  const open = new Date(hour(8));
  // [1.178.0] The morning's finished work by 11:00, and what is still pending from 11:00 to 12:00, as
  // the clinic asked for its demo, whenever the seed runs. (Run before noon, the pending times are
  // still ahead of the clock.)
  const end = new Date(hour(12));
  const finishedBy = hour(10, 58);

  const TURNAROUND = { Laboratory: 40, Xray: 30, Ultrasound: 45 };
  const at = (ms) => new Date(Math.min(ms, end.getTime()));

  // [1.173.0] Finished work through the morning, and only recent work still waiting. Spread evenly,
  // a test still with its department could land at 08:15, so a seed run at 13:40 opened on a clinic
  // with patients five hours past the 60-minute alert, red on every staff screen. Now nobody is past
  // it when the seed ends; a demo that runs on sees the alert arrive as it would.
  const windows = {
    released: [open.getTime(), hour(9, 50)],
    recorded: [hour(11), hour(11, 20)],
    paid: [hour(11, 10), hour(11, 40)],
    waiting: [hour(11, 30), hour(11, 58)],
  };
  const slotOf = new Map();
  for (const stage of Object.keys(windows)) {
    const group = visits.filter((v) => (windows[v.stage] ? v.stage : 'released') === stage);
    const [from, to] = windows[stage];
    group.forEach((v, k) => slotOf.set(v, from + ((to - from) * (k + 0.5)) / Math.max(group.length, 1)));
  }

  await db.withTransaction(async () => {
    for (const [i, v] of visits.entries()) {
      const arrival = at(Math.max(open.getTime(), slotOf.get(v)));
      const paid = at(arrival.getTime() + 4 * 60000);
      const turnaround = (TURNAROUND[v.category] ?? 40) * 60000 * (0.8 + ((i * 7) % 5) / 10);
      const reported = new Date(Math.min(paid.getTime() + turnaround, finishedBy));

      await db.query('UPDATE patient_visits SET created_at = $2, updated_at = $2 WHERE id = $1', [v.visit.id, arrival]);
      // Cast, or Postgres reads `$2 + interval` as interval arithmetic and refuses the assignment.
      await db.query(`UPDATE visit_tests SET created_at = $2::timestamp + interval '2 minutes' WHERE patient_visit_id = $1`, [v.visit.id, arrival]);
      if (v.stage !== 'waiting') {
        await db.query('UPDATE payments SET paid_at = $2 WHERE patient_visit_id = $1', [v.visit.id, paid]);
      }
      if (v.stage === 'released') {
        // Only what was released (authorised_at; released_at is set on every save), and an earlier
        // version 15 minutes before the one that replaced it. [1.173.0] It stamped every version, so an
        // amended report's draft read as released, with no verification code.
        await db.query(
          `UPDATE test_results tr
              SET authorised_at = $2::timestamp - ((SELECT MAX(version) FROM test_results t2 WHERE t2.visit_test_id = $1) - tr.version) * interval '15 minutes',
                  released_at   = $2::timestamp - ((SELECT MAX(version) FROM test_results t2 WHERE t2.visit_test_id = $1) - tr.version) * interval '15 minutes'
            WHERE tr.visit_test_id = $1 AND tr.authorised_at IS NOT NULL`,
          [v.visitTestId, reported]
        );
      }
    }
  });
}

/** Rows grouped by `key`, in the order they came. */
const groupBy = (rows, key) => {
  const groups = new Map();
  for (const r of rows) groups.set(r[key], [...(groups.get(r[key]) || []), r]);
  return groups;
};

/**
 * Gives the visits this run created the queue tickets and receipt numbers their own days would
 * have issued. [1.90.0]
 *
 * The API numbers everything on the day it runs, so a visit backdated to the 3rd still carried
 * today's ticket #0030 and a receipt dated today, and today's next receipt jumped to #0047 past
 * numbers no longer in use. Each day is renumbered in the order things happened, after anything
 * already on that day that this run did not create, and the day's counters are set to what is now
 * in use, so the next ticket and receipt follow on.
 *
 * Only the rows this run created. A number handed to a real patient must never change, and a
 * counter is never set below a number a surviving row still holds.
 */
async function renumberSeeded(visitIds) {
  if (!visitIds.length) return;
  await db.withTransaction(async () => {
    const setCounter = (day, name, maxSql, params) => db.query(
      `INSERT INTO daily_counters (counter_date, counter_name, last_number)
       SELECT $1::date, '${name}', COALESCE((${maxSql}), 0)
       ON CONFLICT (counter_date, counter_name) DO UPDATE SET last_number = EXCLUDED.last_number`,
      [day, ...params]
    );

    // Queue tickets, by the day of the visit. Parked on a placeholder first, so no two rows ever
    // hold the same ticket on the same day while they move.
    const visits = (await db.query(
      `SELECT id, to_char(created_at, 'YYYY-MM-DD') AS day FROM patient_visits
        WHERE id = ANY($1) AND queue_number IS NOT NULL ORDER BY created_at, id`,
      [visitIds]
    )).rows;
    await db.query(
      `UPDATE patient_visits SET queue_number = 'S' || id WHERE id = ANY($1) AND queue_number IS NOT NULL`,
      [visitIds]
    );
    const maxTicket = `SELECT MAX(queue_number::int) FROM patient_visits
      WHERE created_at >= $1::date AND created_at < $1::date + 1 AND queue_number ~ '^[0-9]+$'`;
    for (const [day, list] of groupBy(visits, 'day')) {
      const base = Number((await db.query(`${maxTicket}`, [day])).rows[0].max) || 0;
      for (const [i, v] of list.entries()) {
        await db.query('UPDATE patient_visits SET queue_number = $2 WHERE id = $1', [v.id, String(base + i + 1).padStart(4, '0')]);
      }
      await setCounter(day, 'queue', maxTicket, []);
    }

    // Receipts, by the day they were paid, in the clinic's RCT-YYYYMMDD-NNNN form.
    const receipts = (await db.query(
      `SELECT id, to_char(paid_at, 'YYYY-MM-DD') AS day, to_char(paid_at, 'YYYYMMDD') AS stamp FROM payments
        WHERE patient_visit_id = ANY($1) AND receipt_number IS NOT NULL ORDER BY paid_at, id`,
      [visitIds]
    )).rows;
    await db.query(
      `UPDATE payments SET receipt_number = 'SEED-' || id WHERE patient_visit_id = ANY($1) AND receipt_number IS NOT NULL`,
      [visitIds]
    );
    const maxReceipt = `SELECT MAX(substring(receipt_number from '-([0-9]+)$')::int) FROM payments WHERE receipt_number LIKE $2`;
    for (const [day, list] of groupBy(receipts, 'day')) {
      const prefix = `RCT-${list[0].stamp}-`;
      const base = Number((await db.query(maxReceipt.replace('$2', '$1'), [`${prefix}%`])).rows[0].max) || 0;
      for (const [i, p] of list.entries()) {
        await db.query('UPDATE payments SET receipt_number = $2 WHERE id = $1', [p.id, `${prefix}${String(base + i + 1).padStart(4, '0')}`]);
      }
      await setCounter(day, 'receipt', maxReceipt, [`${prefix}%`]);
    }
  });
}

/** A GCash or bank reference: thirteen digits, as the app shows one, different for each visit. */
function transferReference(seed) {
  return String(1000000000000 + (Number(seed) * 7919) % 8999999999999);
}

/** Notes and coins for an amount, largest first, with any centavos as other coins. */
function piecesFor(amount) {
  const pieces = {};
  let left = Math.round(amount * 100);
  for (const value of DENOMINATIONS) {
    const each = Math.round(value * 100);
    const count = Math.floor(left / each);
    if (count > 0) pieces[value] = count;
    left -= count * each;
  }
  return left > 0 ? { ...pieces, loose: left / 100 } : pieces;
}

/**
 * The drawer counted at each past day's close, so Cashier Monitoring has a history. [1.150.0] Nearly
 * every day balances, as a well-run till does; a couple are a few pesos out, with the cashier's note;
 * one, about a week back, was never counted, which is what that looks like.
 */
async function seedCashCounts() {
  const cashier = (await db.query(`SELECT id FROM users WHERE email = 'cashier@enlogada.com'`)).rows[0];
  const { rows: days } = await db.query(
    `SELECT to_char(pay.paid_at, 'YYYY-MM-DD') AS day,
            COUNT(*)::int AS receipts,
            COALESCE(SUM(pay.amount) FILTER (WHERE pay.payment_method = 'Cash'), 0)::numeric(12,2) AS cash,
            COALESCE(SUM(pay.amount) FILTER (WHERE pay.payment_method = 'GCash'), 0)::numeric(12,2) AS gcash,
            COALESCE(SUM(pay.amount) FILTER (WHERE pay.payment_method = 'Bank'), 0)::numeric(12,2) AS bank
       FROM payments pay
      WHERE pay.payment_status = 'Paid' AND pay.receipt_number IS NOT NULL AND pay.paid_at < CURRENT_DATE
      GROUP BY 1
      ORDER BY 1`
  );
  const CHANGE_FUND = 1000;
  // [1.178.0] Four months of days, so the report's cash count section has every kind of day: short
  // and over with the cashier's note, two never counted, and a recount with the count it replaced.
  const OUT = {
    11: [-20, 'Short by twenty pesos: change given twice to one patient, noticed at closing.'],
    23: [10, 'Over by ten pesos: a patient left their change on the counter.'],
    38: [-100, 'Short by one hundred pesos: a ₱100 note missing from the ₱1,000 bundle. Reported to the clinic admin.'],
    52: [50, 'Over by fifty pesos: a patient paid ₱500 for a ₱450 bill and left before the change was given.'],
    67: [-5, 'Short by five pesos: coins given as change for a ₱1,000 note, miscounted.'],
  };
  const NOT_COUNTED = new Set([days.length - 7, 30]);
  const RECOUNTED = 60;
  for (const [i, d] of days.entries()) {
    if (NOT_COUNTED.has(i)) continue;
    if (i === RECOUNTED) {
      // The first count came up ₱200 short; the bundle was found in the drawer's back tray and the
      // drawer counted again. Both counts stay: the first marked replaced.
      const first = CHANGE_FUND + Number(d.cash) - 200;
      await db.query(
        `INSERT INTO cash_counts
           (business_date, change_fund, expected_cash, expected_gcash, expected_bank, receipts, counted_cash, pieces, note, counted_by, counted_at, is_current)
         VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $1::date + TIME '17:05', FALSE)`,
        [d.day, CHANGE_FUND, d.cash, d.gcash, d.bank, d.receipts, first, JSON.stringify(piecesFor(first)),
          'Short by two hundred pesos at the first count.', cashier?.id ?? null]
      );
    }
    const [off, note] = i === RECOUNTED
      ? [0, 'Recounted: two ₱100 notes were in the back tray of the drawer. Balanced.']
      : OUT[i] || [0, null];
    const counted = CHANGE_FUND + Number(d.cash) + off;
    await db.query(
      `INSERT INTO cash_counts
         (business_date, change_fund, expected_cash, expected_gcash, expected_bank, receipts, counted_cash, pieces, note, counted_by, counted_at)
       VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $1::date + TIME '17:10')`,
      [d.day, CHANGE_FUND, d.cash, d.gcash, d.bank, d.receipts, counted, JSON.stringify(piecesFor(counted)), note, cashier?.id ?? null]
    );
  }
}

// Run as a script; required, it lends the report helpers to redrawDemoReports.js. [1.141.0]
if (require.main === module) {
  main().catch((err) => {
    logger.error(`Seeding failed: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { labFormFor, labReportRows, signatoriesFor, splitImpression, FORM_PATIENT_TYPE, ULTRASOUND_REPORT, seedCashCounts };

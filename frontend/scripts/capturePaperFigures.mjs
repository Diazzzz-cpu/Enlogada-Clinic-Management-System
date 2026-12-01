/**
 * The paper's screenshots (Appendix D and E), taken the same way every time. [1.205.0]
 *
 *   node scripts/capturePaperFigures.mjs                 every figure
 *   ONLY=D.3,D.4a node scripts/capturePaperFigures.mjs   just these
 *
 * Needs both dev servers and the demo seed of the same day (`cd backend && npm run demo`): every
 * "today" screen reads the current date. CAPTURE_URL points at the frontend (default
 * http://localhost:5173). Writes docs/paper-figures/<figure>.png.
 *
 * The frame is the paper's: 1280 x 640 CSS pixels at twice the pixel density (a 2560 x 1280 image,
 * which Google Docs shows at the 2:1 the existing figures have), light theme, Normal text size, and
 * an en-US browser, so the app's dates read "Tue, Dec 1" as the existing figures' do. Their date
 * FIELDS read dd/mm/yyyy because Chrome on Windows draws those in the PC's regional format; a
 * headless browser draws them in its one locale, so here they read mm/dd/yyyy.
 * Staff sign in through two-step like a person (tests/e2e/helpers/twoStep.js, fixture accounts only).
 *
 * No real patient may appear. The demo seed adds the clinic's three real patients only when their
 * scans are in backend/seed-reports/; the script refuses to run while any of them is on file.
 *
 * Nothing here is a test: a figure that cannot be reached is reported and the rest carry on.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pw from 'playwright';
import { completeTwoStepInBrowser } from '../tests/e2e/helpers/twoStep.js';
import { runScript } from '../tests/e2e/helpers/backendScript.js';

const { chromium } = pw;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', '..', 'docs', 'paper-figures');
const BASE = process.env.CAPTURE_URL || 'http://localhost:5173';
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',').map((s) => s.trim())) : null;
const PASSWORD = 'Password123!';
const REAL_PATIENTS = ['Capangpangan', 'Abao', 'Bultron'];

const wanted = (fig) => !ONLY || ONLY.has(fig);
const pause = (page, ms = 900) => page.waitForTimeout(ms);
const done = [], failed = [];
let PAGE = null;

function workingDay(n) {
  const d = new Date();
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0) left -= 1;          // the clinic is closed on Sundays
  }
  const p = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function shot(page, fig) {
  await pause(page, 700);
  await page.screenshot({ path: path.join(OUT, `${fig}.png`) });
  done.push(fig);
  console.log(`  ${fig}`);
}

/** Scroll the nearest scrolling box inside `root` (or the page) to its end. */
async function scrollToEnd(page, root = null) {
  const handle = root ? await root.elementHandle() : null;
  await page.evaluate((el) => {
    const scrollable = (n) => {
      const cs = getComputedStyle(n);
      return /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 4;
    };
    const boxes = [...(el || document).querySelectorAll('*')].filter(scrollable);
    if (el && scrollable(el)) boxes.unshift(el);
    // The outermost (tallest on screen): the sheet or dialog itself, not a list inside it.
    if (boxes.length) boxes.sort((a, b) => b.clientHeight - a.clientHeight)[0].scrollTop = 1e6;
    else window.scrollTo(0, document.documentElement.scrollHeight);
  }, handle);
  await pause(page, 600);
}

/** Every scrolling box in the open dialog, and the dialog itself, back to its top. */
async function toTop(page) {
  await page.evaluate(() => document.querySelectorAll('[role="dialog"], [role="dialog"] *').forEach((n) => { n.scrollTop = 0; }));
  await pause(page, 500);
}

async function signIn(page, email) {
  await page.goto(BASE);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('enlogada.theme', 'light'); });
  await page.goto(BASE);
  await page.getByText('Sign In', { exact: true }).first().click();
  await pause(page, 1200);
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', PASSWORD);
  await page.locator('button[type="submit"]').last().click();
  await completeTwoStepInBrowser(page, email);
  await page.waitForFunction(() => localStorage.getItem('token'), null, { timeout: 30000 });
  await pause(page, 2500);
  // The portal's guided tour opens by itself for an account that has not seen it.
  const tour = page.getByRole('dialog');
  if (await tour.isVisible().catch(() => false)) {
    await page.keyboard.press('Escape');
    await pause(page, 500);
  }
}

const nav = async (page, name) => {
  await page.getByRole('button', { name, exact: true }).first().click({ timeout: 20000 });
  await pause(page, 2200);
};
const tab = async (page, name) => {
  await page.getByRole('tab', { name, exact: true }).first().click({ timeout: 20000 });
  await pause(page, 1800);
};

async function step(fig, fn) {
  const figs = Array.isArray(fig) ? fig : [fig];
  if (!figs.some(wanted)) return;
  try { await fn(); } catch (err) {
    // A dialog left open by the failure would stop every step after it.
    await PAGE.keyboard.press('Escape').catch(() => {});
    await PAGE.keyboard.press('Escape').catch(() => {});
    figs.forEach((f) => { if (!done.includes(f)) failed.push(`${f}: ${err.message.split('\n')[0]}`); });
    console.log(`  FAILED ${figs.join(', ')}: ${err.message.split('\n')[0]}`);
  }
}

// ── The patient portal ───────────────────────────────────────────────────────────────────────────
async function portal(page) {
  if (!['D.3', 'D.4a', 'D.4b', 'D.5', 'D.18', 'D.19a', 'D.19b', 'D.20', 'E.4'].some(wanted)) return;
  console.log('client@enlogada.com');
  await signIn(page, 'client@enlogada.com');

  await step('D.18', async () => { await tab(page, 'Home'); await shot(page, 'D.18'); });

  await step('D.3', async () => {
    await tab(page, 'Profile');
    await page.getByRole('button', { name: 'Add a profile' }).click();
    const d = page.getByRole('dialog');
    await d.waitFor();
    const child = d.getByRole('radio', { name: /child/i });
    if (await child.count()) await child.first().check({ force: true }).catch(() => {});
    await d.getByLabel('First name').fill('Noel');
    await d.getByLabel('Last name').fill('Cabrera');
    await d.getByLabel('Birthdate').fill('2016-07-09');
    await d.getByLabel('Sex').selectOption({ label: 'Male' }).catch(async () => {
      await d.getByLabel('Sex').click(); await page.getByRole('option', { name: 'Male', exact: true }).click();
    });
    await d.getByLabel('First name').focus();
    await shot(page, 'D.3');
    await page.keyboard.press('Escape');
  });

  // The booking wizard: step 1 at its top, step 1 at its foot, step 2, then the confirmation.
  await step(['D.4a', 'D.4b', 'D.5', 'D.19a', 'D.19b'], async () => {
    await tab(page, 'Home');
    await page.getByRole('button', { name: 'Book a visit' }).first().click();
    const d = page.getByRole('dialog');
    await d.waitFor();
    await pause(page, 1200);
    await d.locator('input[type="date"]').first().fill(workingDay(6));   // a day the demo patient has nothing booked
    await pause(page, 1800);
    await d.locator('[data-testid^="slot-"]:not([disabled])').first().click();
    await pause(page, 800);
    const cbc = d.getByText('Complete Blood Count (CBC)', { exact: true }).first();
    if (!(await cbc.isVisible().catch(() => false))) await d.getByText(/^Laboratory$/i).first().click().catch(() => {});
    await cbc.click();
    await pause(page, 600);
    await d.getByText('Urinalysis', { exact: true }).first().click().catch(() => {});
    await pause(page, 600);
    // Back to the top of the step for the first frame.
    await toTop(page);
    await shot(page, 'D.4a');
    // The dialog at its foot, with the ticked test in view in the list, as the paper's frame has it.
    await page.evaluate(() => { const dlg = document.querySelector('[role="dialog"]'); dlg.scrollTop = 1e6; });
    await cbc.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => { const dlg = document.querySelector('[role="dialog"]'); dlg.scrollTop = 1e6; });
    await pause(page, 600);
    await shot(page, 'D.4b');
    await d.getByRole('button', { name: /^2\. HMO & Doctor's Notes/i }).click();
    await pause(page, 1200);
    await shot(page, 'D.5');
    const tick = d.getByTestId('arrival-acknowledgement').locator('input[type="checkbox"]');
    await tick.scrollIntoViewIfNeeded();
    await tick.check();
    await d.getByRole('button', { name: 'Submit Schedule Request' }).click();
    await pause(page, 3500);
    await toTop(page);
    await shot(page, 'D.19a');
    await scrollToEnd(page, page.getByRole('dialog'));
    await shot(page, 'D.19b');
    await page.keyboard.press('Escape');
    await pause(page, 800);
  });

  // The pass is on the paid booking.
  await step('D.20', async () => {
    await page.reload(); await pause(page, 2500);
    await tab(page, 'Visits');
    const paid = page.getByTestId('appointment-card').filter({ hasText: /Paid/ }).first();
    await paid.scrollIntoViewIfNeeded();
    // Its date just under the sticky header, as the paper's figure has it.
    const top = await paid.evaluate((el) => el.getBoundingClientRect().top);
    await page.evaluate((dy) => window.scrollBy(0, dy), top - 96);
    await shot(page, 'D.20');
  });

  await step('E.4', async () => {
    await tab(page, 'Visits');
    const paid = page.getByTestId('appointment-card').filter({ hasText: /Paid/ }).first();
    await paid.getByRole('button', { name: 'Reschedule' }).click();
    const d = page.getByRole('dialog');
    await d.waitFor();
    await pause(page, 1200);
    await d.locator('input[type="date"]').first().fill(workingDay(5));
    await pause(page, 1800);
    await d.locator('[data-testid^="slot-"]:not([disabled])').first().click().catch(() => {});
    const reason = d.locator('textarea').first();
    if (await reason.count()) await reason.fill('I have a school meeting that morning.');
    await toTop(page);
    await shot(page, 'E.4');
    await page.keyboard.press('Escape');
  });
}

// ── The front desk ───────────────────────────────────────────────────────────────────────────────
async function desk(page) {
  if (!['D.7a', 'D.7b', 'D.22', 'E.6', 'E.7'].some(wanted)) return;
  console.log('receptionist@enlogada.com');
  await signIn(page, 'receptionist@enlogada.com');
  await step('D.22', async () => { await nav(page, 'Desk'); await shot(page, 'D.22'); });

  await step(['D.7a', 'D.7b'], async () => {
    await nav(page, 'Desk');
    await page.getByRole('button', { name: 'Register Walk-In', exact: true }).first().click();
    const s = page.getByRole('dialog');
    await s.waitFor();
    await pause(page, 1000);
    await s.locator('#wi-first').fill('Lorna');
    await s.locator('#wi-last').fill('Ybanez');
    await s.locator('#wi-birthdate').fill('1990-02-21');
    await s.getByLabel(/^Sex/).click().catch(() => {});
    await page.getByRole('option', { name: 'Female', exact: true }).click().catch(() => {});
    await s.locator('#wi-contact').fill('09351204417');
    await s.locator('#receptionistdashboard-patient-type').click().catch(() => {});
    await page.getByRole('option', { name: 'Self Pay', exact: true }).click().catch(() => {});
    await s.locator('#wi-address').fill('Bugo, Cagayan de Oro City');
    await s.getByText('Complete Blood Count (CBC)', { exact: true }).first().click().catch(() => {});
    await toTop(page);
    await shot(page, 'D.7a');
    await scrollToEnd(page, s);
    await shot(page, 'D.7b');
    await page.keyboard.press('Escape');
  });

  // The demo patient's booking, found by name at Who's here? as the paper's figure has it.
  await step('E.6', async () => {
    await nav(page, 'Desk');
    await page.getByRole('searchbox', { name: "Who's here?" }).fill('Cabrera');
    await pause(page, 2500);
    if (!(await page.getByTestId('booking-card').count())) {
      await page.getByTestId('desk-match').getByRole('button', { name: /Check in/ }).first().click();
      await pause(page, 1500);
    }
    await page.getByTestId('booking-card').first().scrollIntoViewIfNeeded();
    await page.evaluate(() => { const m = document.querySelector('main'); if (m) m.scrollTop = 0; window.scrollTo(0, 0); });
    await shot(page, 'E.6');
  });

  await step('E.7', async () => { await nav(page, 'Patient Records'); await shot(page, 'E.7'); });
}

// ── A department ─────────────────────────────────────────────────────────────────────────────────
async function department(page) {
  if (!['D.11', 'D.23', 'E.12'].some(wanted)) return;
  console.log('lab@enlogada.com');
  await signIn(page, 'lab@enlogada.com');
  await step('D.23', async () => { await nav(page, 'Laboratory Worklist'); await shot(page, 'D.23'); });
  await step('D.11', async () => {
    await nav(page, 'Laboratory Worklist');
    await page.getByRole('button', { name: 'Attach Report' }).first().click();
    await page.getByRole('dialog').waitFor();
    await shot(page, 'D.11');
    await page.keyboard.press('Escape');
  });
  await step('E.12', async () => { await nav(page, 'Laboratory History'); await shot(page, 'E.12'); });
}

// ── The Admin ────────────────────────────────────────────────────────────────────────────────────
async function admin(page) {
  if (!['D.13a', 'D.13b', 'D.14', 'D.15a', 'D.15b', 'D.17', 'E.14', 'E.15'].some(wanted)) return;
  console.log('clinicadmin@enlogada.com');
  await signIn(page, 'clinicadmin@enlogada.com');
  await step('D.17', async () => { await nav(page, 'Today'); await shot(page, 'D.17'); });
  await step('E.14', async () => { await nav(page, 'Services Catalog'); await shot(page, 'E.14'); });
  await step(['D.13a', 'D.13b'], async () => {
    await nav(page, 'Services Catalog');
    await page.getByRole('button', { name: 'Add New Service' }).first().click();
    const d = page.getByRole('dialog');
    await d.waitFor();
    await pause(page, 800);
    // The form opens on the first category, ECG, which the clinic no longer offers.
    await d.getByLabel(/Diagnostic Category/).click().catch(() => {});
    await page.getByRole('option', { name: 'Laboratory', exact: true }).click().catch(() => {});
    await pause(page, 500);
    await shot(page, 'D.13a');
    await scrollToEnd(page, d);
    await shot(page, 'D.13b');
    await page.keyboard.press('Escape');
  });
  await step('E.15', async () => { await nav(page, 'Staff Accounts'); await shot(page, 'E.15'); });
  await step('D.14', async () => {
    await nav(page, 'Staff Accounts');
    await page.getByRole('button', { name: 'Add Staff Account' }).first().click();
    await page.getByRole('dialog').waitFor();
    await shot(page, 'D.14');
    await page.keyboard.press('Escape');
  });
  await step(['D.15a', 'D.15b'], async () => {
    await nav(page, 'Clinic Schedule');
    await shot(page, 'D.15a');
    await scrollToEnd(page);
    await shot(page, 'D.15b');
  });
}

// ── Run ──────────────────────────────────────────────────────────────────────────────────────────
const onFile = JSON.parse(runScript('capturePaperGuard.js', [`--names=${REAL_PATIENTS.join(',')}`], 'real-patient check').trim().split('\n').pop());
if (onFile.length) {
  console.error(`Refusing: a real patient is on file (${onFile.join(', ')}). Re-seed without backend/seed-reports/.`);
  process.exit(1);
}
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 2, colorScheme: 'light', locale: 'en-US', timezoneId: 'Asia/Manila' });
const page = await ctx.newPage();
PAGE = page;
page.setDefaultTimeout(15000);
for (const part of [portal, desk, department, admin]) {
  try { await part(page); } catch (err) { console.log(`  ${part.name} stopped: ${err.message.split('\n')[0]}`); }
}
await browser.close();
console.log(`\n${done.length} written to ${OUT}`);
if (failed.length) { console.log(`${failed.length} not written:\n  ${failed.join('\n  ')}`); process.exit(1); }

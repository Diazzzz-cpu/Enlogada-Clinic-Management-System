// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInOnPhone } from './helpers/auth.js';
import { patientTypeId } from './helpers/patients.js';
import { fixturePerson, FIXTURE_CONTACT } from './helpers/people.js';
import { removeUnpaid, appointmentForm, bookableTestId } from './helpers/booking.js';
import { registerClient } from './helpers/accounts.js';
import { fixtureEmail } from './helpers/people.js';
import { payAndReleaseWalkIn } from './helpers/ticketRelease.js';
import { billedVisit, loginAs, CREDS } from './helpers/payments.js';
import { reportPart } from './helpers/reportFile.js';
import { openPortalTab, openBooking, BOOKING_STEP_TWO } from './helpers/portal.js';
import { nthWorkingDay } from './helpers/dates.js';
import { signInApi, totpCode } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * Nothing on a phone scrolls sideways, and nothing is cut by the screen's edge. [1.174.0]
 *
 * checkWidths.mjs opens every screen, but not the panels that only appear when someone acts: the
 * cashier's bill and the notification tray, which were the two worst. On a 360 px phone the bill's
 * Take Payment ran off the card, its services table scrolled sideways inside it and the cash
 * buttons were clipped; the tray started 140 px off the left of a 320 px screen. Side-by-side date
 * fields hid the year under the calendar button, a sentence on Patient Records was laid out as
 * three columns, filter bars left one option alone on a row, and "Who sees what" was a grid three
 * screens wide that the reader had to swipe.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });

// Placeholders other specs find their field by. Shortening them would move a contract, so they
// are allowed to lose their last word at 320 px.
const CONTRACT_PLACEHOLDERS = ['Search ticket # or name...', 'Search patient, test, queue...'];

test.use({ viewport: { width: 360, height: 800 } });

/** Everything on screen that scrolls sideways, reaches past the edge, or has its hint cut. */
const sideways = (page) => page.evaluate((allowed) => {
  const vw = document.documentElement.clientWidth;
  const out = [];
  const name = (e) => `${e.tagName.toLowerCase()}${e.dataset.testid ? `[${e.dataset.testid}]` : ''} "${(e.innerText || e.getAttribute('aria-label') || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
  // A stacked table keeps its header for screen readers, clipped to a pixel; sr-only text too. A
  // public section waiting to be revealed is invisible and slid sideways until it is scrolled to.
  const transparent = (e) => { for (let a = e; a; a = a.parentElement) if (getComputedStyle(a).opacity === '0') return true; return false; };
  const unseen = (e) => e.closest('[aria-hidden="true"], .sr-only, table[data-stack="true"] thead') || getComputedStyle(e).visibility === 'hidden' || transparent(e);
  if (document.documentElement.scrollWidth > vw + 1) out.push(`the page scrolls sideways (${document.documentElement.scrollWidth} > ${vw})`);
  const ctx = document.createElement('canvas').getContext('2d');
  for (const e of document.body.querySelectorAll('*')) {
    if (unseen(e)) continue;
    const cs = getComputedStyle(e);
    if (/(auto|scroll)/.test(cs.overflowX) && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) {
      out.push(`scrolls sideways: ${name(e)}`);
    }
    const ownText = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (ownText || e.matches('button, input, select, textarea, a[href]')) {
      const r = e.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && (r.right > vw + 1 || r.left < -1)) out.push(`past the edge: ${name(e)}`);
    }
    // Hints are held to 360 px, the common phone. At 320 a search box has room for about thirteen
    // characters, and every box is labelled for a screen reader whatever its hint says.
    if (vw >= 350 && e.matches('input[placeholder]') && !e.value && !allowed.includes(e.placeholder)) {
      ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = e.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (e.clientWidth > 0 && ctx.measureText(e.placeholder).width > room + 1) out.push(`placeholder cut: "${e.placeholder}"`);
    }
  }
  return [...new Set(out)];
}, CONTRACT_PLACEHOLDERS);

/** The staff menu is a drawer at this width. */
async function openOnPhone(page, navId) {
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const item = page.locator(`[data-nav-id="${navId}"]:visible`).first();
  const label = (await item.innerText()).split('\n')[0].trim();
  await item.click();
  // The screen being left stays up until the next one arrives (startTransition), so wait for the
  // new screen's own heading, which is its sidebar name [1.79.0]. Today greets instead.
  if (navId !== 'today') {
    await expect(page.locator('main h1').filter({ hasText: label }).first()).toBeVisible({ timeout: 20000 });
  }
  await page.waitForLoadState('networkidle');
  // A panel's own data can land a moment after the heading; "Who sees what" did, and was missed.
  await page.waitForTimeout(800);
}

let walkIn; // { visitId, person }

test.beforeAll(async () => {
  const ctx = await request.newContext();
  const reception = (await (await signInApi(ctx, `${API}/auth/login`, {
    data: { email: 'receptionist@enlogada.com', password: PASSWORD },
  })).json()).data.token;
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  const labTest = tests.find((t) => t.category_name === 'Laboratory' && t.is_active !== false);
  const person = fixturePerson();
  const created = await ctx.post(`${API}/visits`, {
    headers: auth(reception),
    data: {
      visitType: 'Walk in',
      testIds: [labTest.id],
      patient: {
        firstName: person.firstName, lastName: person.lastName, birthdate: '1980-05-05', sex: 'Female',
        patientTypeId: await patientTypeId(ctx, API, reception, 'Self Pay'), contactNumber: FIXTURE_CONTACT,
      },
    },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { visit } = (await created.json()).data;
  walkIn = { visitId: visit.id, patientId: visit.patient_id, person };
  expect(walkIn.patientId, 'the walk-in\'s own patient record').toBeTruthy();
  await ctx.dispose();
});

test.afterAll(() => {
  if (walkIn) removeUnpaid(walkIn.visitId, { visit: true });
});

test('no staff or patient screen scrolls sideways or reaches past the edge at 320 px', async ({ page }) => {
  test.setTimeout(420000);
  await page.setViewportSize({ width: 320, height: 720 });
  const found = [];
  for (const q of ['/', '/?legal=privacy', '/?verify=ABCDE-12345']) {
    await page.goto(q);
    await page.waitForLoadState('networkidle');
    for (const f of await sideways(page)) found.push(`public ${q}: ${f}`);
  }
  for (const email of ['multirole@enlogada.com', 'lab@enlogada.com', 'clinicadmin@enlogada.com', 'admin@enlogada.com']) {
    await signInOnPhone(page, email);
    // The menu is a drawer at this width, and its items exist only while it is open.
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const ids = await page.locator('[data-nav-id]:visible').evaluateAll((els) => [...new Set(els.map((e) => e.dataset.navId))]);
    expect(ids.length, `${email} has screens to check`).toBeGreaterThan(2);
    await page.locator('[data-nav-id="today"]:visible').first().click();
    for (const id of ids) {
      await openOnPhone(page, id);
      for (const f of await sideways(page)) found.push(`${email.split('@')[0]} ${id}: ${f}`);
    }
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  }
  await signInOnPhone(page, 'client@enlogada.com');
  const bar = page.getByTestId('portal-tab-bar');
  for (const tab of ['Home', 'Visits', 'Results', 'Payments', 'Profile']) {
    await bar.getByRole('tab', { name: tab, exact: true }).click();
    await page.waitForLoadState('networkidle');
    for (const f of await sideways(page)) found.push(`client ${tab}: ${f}`);
  }
  expect(found, found.join('\n')).toEqual([]);
});

test('search hints fit a 360 px phone', async ({ page }) => {
  test.setTimeout(180000);
  const found = [];
  for (const [email, ids] of [
    ['multirole@enlogada.com', ['reception-history', 'patient-records', 'cashier-queue', 'cashier-history']],
    ['lab@enlogada.com', ['lab-ops', 'lab-history', 'patient-records']],
  ]) {
    await signInOnPhone(page, email);
    for (const id of ids) {
      await openOnPhone(page, id);
      for (const f of await sideways(page)) found.push(`${email.split('@')[0]} ${id}: ${f}`);
    }
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  }
  expect(found, found.join('\n')).toEqual([]);
});

test('the notification tray opens inside the screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signInOnPhone(page, 'multirole@enlogada.com');
  await page.getByRole('button', { name: /^Notifications/ }).click();
  const tray = page.locator('[data-notification-tray] > div').filter({ hasText: 'Notifications' });
  await expect(tray).toBeVisible();
  const box = await tray.boundingBox();
  expect(box.x, 'left edge on screen').toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, 'right edge on screen').toBeLessThanOrEqual(320);
});

test('the Desk gives a visit\'s tests the card\'s width, and its HMO button a finger\'s', async ({ page }) => {
  await signInOnPhone(page, 'multirole@enlogada.com');
  await openOnPhone(page, 'reception-queue');
  await page.getByRole('searchbox', { name: "Who's here?" }).fill(walkIn.person.lastName);
  const row = page.locator('tr').filter({ hasText: walkIn.person.fullName }).first();
  await expect(row).toBeVisible({ timeout: 20000 });
  const cell = row.locator('td[data-label="Assigned Tests"]');
  const [cellBox, testsBox] = [await cell.boundingBox(), await cell.locator('> div').first().boundingBox()];
  expect(testsBox.width, 'the tests use the card\'s width, not what the label leaves').toBeGreaterThan(cellBox.width * 0.8);
  const shield = row.getByRole('button', { name: /Log HMO pre-authorization/ }).first();
  const s = await shield.boundingBox();
  expect(Math.min(s.width, s.height), 'at least 24 px, the WCAG 2.2 minimum').toBeGreaterThanOrEqual(24);
});

test('opening a bill on a phone shows the bill, whole', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signInOnPhone(page, 'cashier@enlogada.com');
  await openOnPhone(page, 'cashier-queue');
  await page.getByPlaceholder('Search ticket # or name...').fill(walkIn.person.lastName);
  const card = page.getByRole('button', { name: new RegExp(walkIn.person.fullName) }).first();
  await card.click({ timeout: 20000 });

  const take = page.getByRole('button', { name: 'Take Payment' });
  await expect(take).toBeVisible();
  await expect(card.getByText('Bill open below'), 'the card says where the bill is').toBeVisible();
  await expect(card.getByText('Bill open on the right'), 'not where a computer puts it').toBeHidden();
  await expect(take, 'the bill comes into view; the cashier does not hunt for it').toBeInViewport();

  const t = await take.boundingBox();
  expect(t.x + t.width, 'Take Payment on screen').toBeLessThanOrEqual(320);
  const exact = page.getByRole('button', { name: 'Exact' });
  await exact.scrollIntoViewIfNeeded();
  const e = await exact.boundingBox();
  expect(e.x + e.width, 'the last cash button on screen').toBeLessThanOrEqual(320);
  expect(await sideways(page)).toEqual([]);
});

test('a date range shows the whole of both dates', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signInOnPhone(page, 'multirole@enlogada.com');
  for (const id of ['reception-history', 'cashier-history', 'patient-records']) {
    await openOnPhone(page, id);
    const fields = page.locator('main [data-datefield] input[type="date"]');
    await expect(fields.first()).toBeVisible();
    for (const box of await fields.evaluateAll((els) => els.map((e) => e.clientWidth))) {
      // 12 px of padding, 36 px for the calendar button, and room for "11/24/2026".
      expect(box, `${id}: a date field wide enough for its date`).toBeGreaterThanOrEqual(140);
    }
  }
});

test('the department note on Patient Records reads as one sentence', async ({ page }) => {
  await signInOnPhone(page, 'lab@enlogada.com');
  await openOnPhone(page, 'patient-records');
  const strong = page.locator('main p', { hasText: 'work only' }).locator('strong');
  await expect(strong).toBeVisible();
  const display = await strong.evaluate((e) => getComputedStyle(e.parentElement).display);
  expect(display, 'the words are not laid out as columns').not.toMatch(/flex|grid/);
});

test('a filter bar that wraps fills each row it takes', async ({ page }) => {
  await signInOnPhone(page, 'multirole@enlogada.com');
  await openOnPhone(page, 'reception-history');
  for (const bar of await page.locator('main [role="tablist"]').all()) {
    const rows = await bar.evaluate((el) => {
      const inner = el.clientWidth - 4;
      const byTop = new Map();
      for (const b of el.querySelectorAll('[role="tab"]')) {
        const r = b.getBoundingClientRect();
        byTop.set(Math.round(r.top), (byTop.get(Math.round(r.top)) || 0) + r.width);
      }
      return [...byTop.values()].map((w) => w / inner);
    });
    for (const share of rows) expect(share, 'no option left alone at the start of a row').toBeGreaterThan(0.9);
  }
});

test('Transaction History keeps its copy button on screen at a phone\'s larger text', async ({ page }) => {
  // Its own receipt for today, through the payment specs' helpers, so the list is never empty
  // because of the hour or of what ran before. The purge removes it with the rest of the run.
  const ctx = await request.newContext();
  const { visit } = await billedVisit(ctx, await loginAs(ctx, CREDS.receptionist));
  const paid = await payAndReleaseWalkIn(ctx, API, visit.id, await loginAs(ctx, CREDS.cashier));
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  await ctx.dispose();
  await signInOnPhone(page, 'multirole@enlogada.com');
  await page.addStyleTag({ content: 'html{font-size:130% !important}' });
  await openOnPhone(page, 'cashier-history');
  const copy = page.getByRole('button', { name: 'Copy Receipt number' }).first();
  await expect(copy).toBeVisible({ timeout: 20000 });
  const b = await copy.boundingBox();
  const card = await copy.locator('xpath=ancestor::tr[1]').boundingBox();
  expect(b.x + b.width, 'inside its own card, not cut by its edge').toBeLessThanOrEqual(card.x + card.width);
});

test('Who sees what shows one staff column at a time on a phone, chosen by the reader', async ({ page }) => {
  await signInOnPhone(page, 'admin@enlogada.com');
  await openOnPhone(page, 'superadmin');
  const grid = page.getByTestId('who-sees-what');
  await expect(grid).toBeVisible();
  expect(await sideways(page)).toEqual([]);
  // Opened, each row adds a line of switches with its own indent; that must fit too.
  await grid.getByRole('button', { name: 'Open every row' }).click();
  await expect(grid.locator('[data-testid="who-permission"]').first()).toBeVisible();
  expect(await sideways(page), 'with every row open').toEqual([]);

  await grid.getByRole('combobox', { name: 'Staff column to show' }).click();
  await page.getByRole('option', { name: 'Cashier', exact: true }).click();
  const shown = await grid.locator('[data-testid="who-cell"]:visible').evaluateAll((els) => [...new Set(els.map((e) => e.dataset.column))]);
  expect(shown).toEqual(['till']);
});

test('a phone held sideways can still reach Sign In in the menu', async ({ page }) => {
  // 740 x 360 is above `sm`: none of the phone-only rules apply, and the screen is 360 px tall.
  await page.setViewportSize({ width: 740, height: 360 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click();
  const signIn = page.getByTestId('public-menu').getByRole('button', { name: 'Sign In' });
  await signIn.scrollIntoViewIfNeeded();
  await expect(signIn, 'the menu scrolls to its last button').toBeInViewport();
  const create = page.getByTestId('public-menu').getByRole('button', { name: 'Create Account' });
  await create.scrollIntoViewIfNeeded();
  await expect(create).toBeInViewport();
});

test('Who sees what does not scroll sideways on a phone held sideways or a tablet', async ({ page }) => {
  await signInOnPhone(page, 'admin@enlogada.com');
  for (const size of [{ width: 740, height: 360 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(size);
    await openOnPhone(page, 'superadmin');
    const grid = page.getByTestId('who-sees-what');
    await expect(grid).toBeVisible();
    expect(await sideways(page), `${size.width} px`).toEqual([]);
  }
});

test('a long email address in the Activity Log wraps instead of pushing the screen sideways', async ({ page }) => {
  // An ordinary address can be longer than a 320 px line; a fixture's is, and its sign-up writes
  // "Created an account for <address>" to the log.
  const ctx = await request.newContext();
  const person = fixturePerson();
  await registerClient(ctx, { ...person, email: fixtureEmail(person), password: PASSWORD });
  await ctx.dispose();
  await page.setViewportSize({ width: 320, height: 720 });
  await signInOnPhone(page, 'admin@enlogada.com');
  await openOnPhone(page, 'activity');
  await expect(page.locator('main').getByText('Created an account for').first()).toBeVisible();
  expect(await sideways(page)).toEqual([]);
});

test('a folding phone\'s outer screen (280 px): nothing scrolls sideways', async ({ page }) => {
  test.setTimeout(180000);
  await page.setViewportSize({ width: 280, height: 653 });
  await signInOnPhone(page, 'multirole@enlogada.com');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const ids = await page.locator('[data-nav-id]:visible').evaluateAll((els) => [...new Set(els.map((e) => e.dataset.navId))]);
  await page.locator('[data-nav-id="today"]:visible').first().click();
  const found = [];
  for (const id of ids) {
    await openOnPhone(page, id);
    for (const f of await sideways(page)) found.push(`${id}: ${f}`);
  }
  expect(found, found.join('\n')).toEqual([]);
});

// ── [1.182.0] – [1.184.0] ──────────────────────────────────────────────────────────────────

test('the Services page at 320 and 360 px: one package at a time, the price lists as cards', async ({ page }) => {
  test.setTimeout(120000);
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 760 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByTestId('public-menu').getByRole('button', { name: 'Services', exact: true }).click();
    const comparison = page.getByTestId('package-comparison');
    await expect(comparison).toBeVisible({ timeout: 20000 });
    await comparison.scrollIntoViewIfNeeded();
    // The table shows the test column and one package; the Select picks which.
    const shown = await comparison.locator('th[data-package]:visible').count();
    expect(shown, `${width} px: one package column`).toBe(1);
    await comparison.getByRole('combobox', { name: 'Package to show' }).click();
    await page.getByRole('option', { name: /^Package E/ }).click();
    await expect(comparison.locator('th[data-package]:visible')).toContainText('Package E');
    // Scroll through, so every section's Reveal has run before it is measured.
    await page.evaluate(async () => {
      for (let y = 0; y < document.body.scrollHeight; y += 400) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); }
    });
    await page.waitForTimeout(600);
    const found = await sideways(page);
    expect(found, `${width} px\n${found.join('\n')}`).toEqual([]);
  }
});

test('the licence form and its removal fit a 320 px phone', async ({ page }) => {
  // A licence of its own, so the removal half always runs rather than only when one was left on
  // file; an E2E- number, which the purge also removes. Deleted again below.
  const ctx = await request.newContext();
  const admin = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'clinicadmin@enlogada.com', password: PASSWORD } })).json()).data.token;
  const person = fixturePerson();
  const made = await ctx.post(`${API}/admin/licenses`, {
    headers: auth(admin),
    data: { holderName: `${person.firstName} ${person.lastName}`, profession: 'Pathologist', licenseNumber: `E2E-${Date.now().toString(36)}`, expiresOn: nthWorkingDay(200), signsFor: ['Laboratory'] },
  });
  expect(made.status(), await made.text()).toBe(201);
  const licenceId = (await made.json()).data.license.id;
  try {
    await page.setViewportSize({ width: 320, height: 720 });
    await signInOnPhone(page, 'clinicadmin@enlogada.com');
    await openOnPhone(page, 'staff');
    await page.getByTestId('licence-row').first().waitFor({ timeout: 15000 });
    await page.getByTestId('licence-add').click();
    const form = page.getByTestId('licence-form');
    await expect(form).toBeVisible();
    expect(await sideways(page), 'the licence form').toEqual([]);
    await form.getByRole('button', { name: 'Cancel' }).click();
    const row = page.getByTestId('licence-row').first();
    if (await row.count()) {
      await row.getByRole('button', { name: /^Remove/ }).click();
      await expect(page.getByRole('dialog')).toContainText('Remove');
      expect(await sideways(page), 'the removal confirmation').toEqual([]);
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    }
  } finally {
    await ctx.delete(`${API}/admin/licenses/${licenceId}`, { headers: auth(admin) });
    await ctx.dispose();
  }
});

test('the desk\'s reason for a test meant for the other sex fits a 320 px phone', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 320, height: 720 });
  await signInOnPhone(page, 'receptionist@enlogada.com');
  await openOnPhone(page, 'reception-queue');
  await page.getByRole('button', { name: 'Register Walk-In', exact: true }).first().click();
  const sheet = page.getByRole('dialog');
  const person = fixturePerson();
  await sheet.getByPlaceholder('Juan', { exact: true }).fill(person.firstName);
  await sheet.getByPlaceholder('Dela Cruz', { exact: true }).fill(person.lastName);
  await sheet.locator('input[type="date"]:visible').first().fill('1979-11-02');
  await sheet.getByRole('combobox').filter({ hasText: /patient type/i }).first().click();
  await page.getByRole('option', { name: 'Self Pay', exact: true }).click();
  await sheet.locator('button[aria-expanded]').filter({ hasText: /^Ultrasound/i }).click();
  await sheet.locator('label[data-sex-limit="Female"]').filter({ hasText: 'Trans-vaginal (TVS)' }).locator('input').check();
  expect(await sideways(page), 'the picker with its chips').toEqual([]);
  await sheet.getByRole('button', { name: 'Register Walk-In & Issue Queue Ticket' }).click();
  await expect(sheet.getByTestId('sex-limit-prompt')).toBeVisible({ timeout: 15000 });
  expect(await sideways(page), 'the reason prompt').toEqual([]);
  const go = sheet.getByTestId('sex-limit-prompt').getByRole('button', { name: 'Add with this reason' });
  const g = await go.boundingBox();
  expect(Math.min(g.width, g.height), 'at least 24 px').toBeGreaterThanOrEqual(24);
});

test('a patient\'s picker says which tests are for the other sex, at 320 px', async ({ page }) => {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: person.firstName, lastName: person.lastName, birthdate: '1990-07-21', sex: 'Male', thisIsMe: true } });
  await ctx.dispose();
  await page.setViewportSize({ width: 320, height: 720 });
  await signInOnPhone(page, email, PASSWORD);
  await page.getByRole('button', { name: 'Book a visit' }).first().click({ timeout: 20000 });
  const dialog = page.getByRole('dialog');
  await dialog.locator('button[aria-expanded]').filter({ hasText: /^Ultrasound/i }).click();
  await expect(dialog.getByTestId('picker-sex-limit').first()).toBeVisible();
  // [1.202.0] Every package is for female patients now, so each says so; the first is enough here.
  await expect(dialog.getByTestId('package-sex-limit').first()).toBeVisible();
  expect(await sideways(page)).toEqual([]);
});

// [1.187.0]-[1.188.0] Phase 2's new parts, at 320 px and at a phone's larger text.
/**
 * 130% text, as a phone's own font-size setting gives it and as checkWidths.mjs applies it: a stylesheet
 * on every page this test opens. It used to set the inline style, which the app's own text size
 * (lib/textScale.js) rewrites, so the "130%" tests ran at 18 px. Opens the site once and asserts the
 * root really is 20.8 px, so it cannot drift again. Call it on a fresh page, before signing in.
 */
async function bigText(page) {
  await page.addInitScript(() => {
    const put = () => { const st = document.createElement('style'); st.textContent = 'html{font-size:130% !important}'; document.head.appendChild(st); };
    if (document.head) put(); else document.addEventListener('DOMContentLoaded', put);
  });
  await page.goto('/');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize), 'the text really is 130%').toBe('20.8px');
}

test('"Whose profile is this?" fits a 320 px phone at 130% text', async ({ page }) => {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  await registerClient(ctx, { ...person, email, password: PASSWORD });
  await ctx.dispose();
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, email, PASSWORD);
  await page.getByTestId('portal-need').filter({ hasText: 'Add a patient profile' }).getByRole('button').first().click({ timeout: 20000 });
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByTestId('this-is-me')).toBeVisible();
  expect(await sideways(page), 'the profile form, "This is me"').toEqual([]);
  await dialog.getByTestId('this-is-me').locator('input[type="radio"]').nth(1).check();
  await expect(dialog.getByTestId('own-account-rule')).toBeVisible();
  expect(await sideways(page), 'the profile form, someone else').toEqual([]);
});

test('Portal access says an adult goes to their own account, and fits a 320 px phone at 130% text', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, 'receptionist@enlogada.com');
  await openOnPhone(page, 'patient-records');
  // Its own walk-in, by full name and then by record id: the first surname match could be a
  // patient another run or the demo left behind.
  await page.getByLabel('Search patient records').fill(walkIn.person.fullName);
  const row = page.locator(`[data-testid="patient-row"][data-patient-id="${walkIn.patientId}"]`).getByTestId('patient-row-invite');
  await expect(row).toBeVisible({ timeout: 15000 });
  await row.click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#portal-access-email').fill(`phone-${Date.now()}@enlogada-e2e.test`);
  await dialog.getByTestId('portal-access-whose').locator('input[type="radio"]').nth(1).check();
  await expect(dialog.getByTestId('invite-own-account-rule')).toBeVisible();
  expect(await sideways(page), 'the Portal access dialog').toEqual([]);
});

test('a result given at the clinic only reads as such on a 320 px phone at 130% text', async ({ page }) => {
  test.setTimeout(120000);
  const ctx = await request.newContext();
  const login = async (who) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: who, password: PASSWORD } })).json()).data.token;
  const [reception, cashier, lab] = [await login('receptionist@enlogada.com'), await login('cashier@enlogada.com'), await login('lab@enlogada.com')];
  const hiv = (await (await ctx.get(`${API}/tests`)).json()).data.tests.find((t) => t.name === 'HIV Screening');
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  const own = (await (await postProfile(ctx,`${API}/patients`, {
    headers: auth(token), data: { firstName: person.firstName, lastName: person.lastName, birthdate: '1987-06-06', sex: 'Female', thisIsMe: true },
  })).json()).data.patient;
  const visitId = (await (await ctx.post(`${API}/visits`, { headers: auth(reception), data: { patientId: own.id, visitType: 'Walk in', testIds: [hiv.id] } })).json()).data.visit.id;
  await payAndReleaseWalkIn(ctx, API, visitId, cashier);
  const [vt] = (await (await ctx.get(`${API}/tests/visit-tests/${visitId}`, { headers: auth(reception) })).json()).data.visitTests;
  expect((await ctx.post(`${API}/results/${vt.id}`, { headers: auth(lab), multipart: { file: reportPart('hiv') } })).status()).toBe(201);
  expect((await ctx.post(`${API}/results/${vt.id}/release`, { headers: auth(lab) })).status()).toBe(200);
  await ctx.dispose();

  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, email, PASSWORD);
  await openPortalTab(page, 'results');
  await expect(page.getByTestId('result-clinic-only').first()).toBeVisible({ timeout: 20000 });
  expect(await sideways(page), 'Results, with a clinic-only row').toEqual([]);
});

// [1.192.0] Arrival windows: the booking dialog's windows, the catalogue's new fields and the booking
// minutes on Clinic Schedule, at 320 px and a phone's larger text.
test('the arrival windows fit a 320 px phone at 130% text', async ({ page }) => {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1986-04-12', sex: 'Female' } });
  await ctx.dispose();
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, email, PASSWORD);
  const dialog = await openBooking(page);
  await dialog.locator('#slotpicker-label').fill(nthWorkingDay(40));
  await expect(dialog.locator('[data-testid^="slot-"]').first()).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByTestId('slots-arrival-note')).toContainText('served in the order they arrive');
  expect(await sideways(page), 'the windows').toEqual([]);
});

test('the catalogue form and the booking minutes fit a 320 px phone at 130% text', async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, 'clinicadmin@enlogada.com');
  await openOnPhone(page, 'services-cat');
  await page.getByRole('button', { name: 'Add New Service' }).first().click();
  const form = page.getByRole('dialog');
  await expect(form.locator('#servicescatalog-minutes')).toBeVisible();
  await expect(form.locator('#servicescatalog-window-limit')).toBeVisible();
  expect(await sideways(page), 'the service form').toEqual([]);
  await page.keyboard.press('Escape');
  await openOnPhone(page, 'clinic-schedule');
  await expect(page.getByTestId('booking-minutes-row').first()).toBeVisible({ timeout: 15000 });
  expect(await sideways(page), 'Clinic Schedule with the booking minutes').toEqual([]);
});

// [1.193.0] A booking card says its arrival window and that patients are served in order of arrival.
test('a booking card with its arrival window fits a 320 px phone at 130% text', async ({ page }) => {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  const own = (await (await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1984-09-09', sex: 'Male' } })).json()).data.patient;
  // A day whose 10:00 window is free for this test, asked of availability as the booking specs
  // claim theirs: a fixed day could already be full from another run or the demo.
  const testId = await bookableTestId(ctx);
  let day = null;
  for (let n = 41; n < 41 + 30 && !day; n += 1) {
    const slots = (await (await ctx.get(`${API}/appointments/availability?date=${nthWorkingDay(n)}&testIds=${testId}`, { headers: auth(token) })).json()).data.slots;
    if (slots.some((s) => s.time === '10:00' && s.available)) day = nthWorkingDay(n);
  }
  expect(day, 'a working day with the 10:00 window free').toBeTruthy();
  const booked = await ctx.post(`${API}/appointments`, {
    headers: auth(token),
    multipart: appointmentForm({ patientId: own.id, scheduledDate: day, scheduledTime: '10:00', testIds: [testId] }, { doctorRequest: false }),
  });
  expect(booked.status(), await booked.text()).toBe(201);
  const appointmentId = (await booked.json()).data.appointment.id;
  await ctx.dispose();
  try {
    await page.setViewportSize({ width: 320, height: 720 });
    await bigText(page);
    await signInOnPhone(page, email, PASSWORD);
    await openPortalTab(page, 'appointments');
    const card = page.getByTestId('appointment-card').first();
    await expect(card.getByTestId('appointment-scheduled-time')).toHaveText('10:00 AM to 12:00 PM', { timeout: 15000 });
    // [1.202.0] The time to be there stands out on the card, and fits the phone too.
    await expect(card.getByTestId('be-there-by')).toContainText('Be at the clinic by 9:40 AM');
    await expect(card.getByTestId('appointment-arrival-note')).toContainText('served in the order they arrive');
    expect(await sideways(page), 'the booking card').toEqual([]);
  } finally {
    removeUnpaid(appointmentId);
  }
});

// [1.194.0] Priority in the queue: the badge and the order note on the Desk, the walk-in sheet's
// "Pregnant", at 320 px and a phone's larger text.
test('the Desk queue with a priority patient, and the walk-in sheet, fit a 320 px phone at 130% text', async ({ page }) => {
  test.setTimeout(90000);
  const ctx = await request.newContext();
  const reception = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'receptionist@enlogada.com', password: PASSWORD } })).json()).data.token;
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  const labTest = tests.find((t) => t.category_name === 'Laboratory' && t.is_active && !t.window_limit && !t.release_in_person_only);
  const person = fixturePerson();
  const created = await ctx.post(`${API}/visits`, {
    headers: auth(reception),
    data: { visitType: 'Walk in', testIds: [labTest.id], patient: { ...person, birthdate: '1950-02-02', sex: 'Female', contactNumber: FIXTURE_CONTACT, patientTypeId: await patientTypeId(ctx, API, reception, 'Self Pay') } },
  });
  expect(created.status(), await created.text()).toBe(201);
  const visitId = (await created.json()).data.visit.id;
  await ctx.dispose();
  try {
    await page.setViewportSize({ width: 320, height: 720 });
    await bigText(page);
    await signInOnPhone(page, 'receptionist@enlogada.com');
    await openOnPhone(page, 'reception-queue');
    await expect(page.getByTestId('priority-badge').first()).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('queue-order-note')).toBeVisible();
    expect(await sideways(page), 'the Desk queue with a priority patient').toEqual([]);
    await page.getByRole('button', { name: 'Register Walk-In', exact: true }).first().click();
    await expect(page.locator('#wi-pregnant')).toBeVisible();
    expect(await sideways(page), 'the walk-in sheet with Pregnant').toEqual([]);
  } finally {
    removeUnpaid(visitId, { visit: true });
  }
});

test('Regulatory Reports fits a 320 px phone at 130% text: the month table goes to cards, nothing scrolls sideways', async ({ page }) => {
  // [1.197.0]
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, 'admin@enlogada.com');
  await openOnPhone(page, 'superadmin');
  await page.getByRole('tab', { name: 'Regulatory Reports' }).click();
  const panel = page.getByTestId('regulatory-reports');
  await expect(panel.getByText('Licensed staff roster', { exact: true }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await sideways(page), 'Regulatory Reports at 320 px').toEqual([]);
});

test('two-step sign-in: the setup screen and the recovery codes fit a 320 px phone at 130% text', async ({ page }) => {
  // [1.198.0] A new Laboratory Staff account sets the second step up at its first sign-in.
  const ctx = await request.newContext();
  const admin = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'clinicadmin@enlogada.com', password: PASSWORD } })).json()).data.token;
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const made = await ctx.post(`${API}/admin/staff`, {
    headers: auth(admin),
    data: { firstName: person.firstName, lastName: person.lastName, email, contactNumber: '', password: PASSWORD, roles: ['Laboratory Staff'] },
  });
  expect(made.status(), await made.text()).toBe(201);
  await ctx.dispose();

  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByTestId('public-menu').getByRole('button', { name: 'Sign In' }).click();
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByTestId('two-step-qr')).toBeVisible({ timeout: 15000 });
  expect(await sideways(page), 'the setup screen').toEqual([]);
  const key = await page.getByTestId('two-step-key').getAttribute('data-key');
  await page.locator('#two-step-code').fill(totpCode(key));
  await expect(page.getByTestId('two-step-recovery-codes')).toBeVisible({ timeout: 15000 });
  expect(await sideways(page), 'the recovery codes').toEqual([]);
});

test('a package name in the booking test list wraps between words, never inside one, at 320 and 360 px and 130% text', async ({ page }) => {
  // It broke as "Pack / age": the price beside it left the name narrower than one word.
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1986-04-12', sex: 'Female' } });
  await ctx.dispose();
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, email, PASSWORD);
  const dialog = await openBooking(page);
  const names = dialog.getByTestId('package-name');
  await expect(names.first()).toBeVisible({ timeout: 15000 });
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 720 });
    await page.waitForTimeout(300);
    const broken = await names.evaluateAll((els) => els.flatMap((el) => {
      const text = el.firstChild;
      if (!text || text.nodeType !== Node.TEXT_NODE) return [`no name text in "${el.innerText}"`];
      const out = [];
      if (el.scrollWidth > el.clientWidth + 1) out.push(`"${text.textContent}" wider than its box`);
      if (getComputedStyle(el).textOverflow === 'ellipsis') out.push(`"${text.textContent}" truncated`);
      // Each word is one line box: a word broken across two lines has two.
      const re = /\S+/g;
      let m;
      while ((m = re.exec(text.textContent))) {
        const range = document.createRange();
        range.setStart(text, m.index);
        range.setEnd(text, m.index + m[0].length);
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
        if (lines.size > 1) out.push(`"${m[0]}" in "${text.textContent}" broken across lines`);
      }
      return out;
    }));
    expect(broken, `package names at ${width} px`).toEqual([]);
    expect(await sideways(page), `the test list at ${width} px`).toEqual([]);
  }
});


// [1.203.0] The Senior Citizen choice for a profile under 60: shown, disabled, and the reason readable on a
// 320 px phone at 130% text, without hovering and without anything scrolling sideways.
test('the disabled Senior Citizen choice and its reason fit a 320 px phone at 130% text', async ({ page }) => {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1999-04-04', sex: 'Male' } });
  await ctx.dispose();
  await page.setViewportSize({ width: 320, height: 720 });
  await bigText(page);
  await signInOnPhone(page, email, PASSWORD);
  const dialog = await openBooking(page);
  await dialog.getByRole('button', { name: BOOKING_STEP_TWO }).click();
  const senior = dialog.getByRole('radio', { name: /senior citizen/i });
  await expect(senior).toBeVisible({ timeout: 15000 });
  await expect(senior).toBeDisabled();
  const reason = dialog.getByTestId('booking-senior-reason');
  await reason.scrollIntoViewIfNeeded();
  await expect(reason).toBeVisible();
  await expect(reason).toContainText('The Senior Citizen discount is for patients 60 and over (RA 9994). This profile is');
  expect(await sideways(page), 'the booking dialog with the disabled Senior Citizen choice').toEqual([]);
});

// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInOnPhone } from './helpers/auth.js';
import { openBooking } from './helpers/portal.js';
import { patientTypeId } from './helpers/patients.js';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { postProfile } from './helpers/patients.js';

/**
 * The booking's test list on a phone. [1.174.0]
 *
 * "in Package A" broke onto three lines beside a long test name (Complete Blood Count (CBC),
 * Hepatitis B Screening): the chip could shrink and the name beside it could not. Now the name
 * wraps, the chip and the price never shrink, and a chip with no room beside the name goes beneath
 * it, whole. And every department's sticky heading rested 20 px below the top of the dialog (its
 * max-sm:pt-5), with rows that had scrolled past showing through above it: it sits flush now.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';

/** Each chip and price: one line, not squeezed, not on top of each other; each name inside its row. */
const rowsRead = (dialog) => dialog.locator('label:has([data-testid="picker-chip"])').evaluateAll((rows) => rows.map((row) => {
  const lines = (el) => {
    const s = getComputedStyle(el);
    const h = el.getBoundingClientRect().height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
    return Math.round(h / parseFloat(s.lineHeight));
  };
  const chip = row.querySelector('[data-testid="picker-chip"]');
  const price = row.querySelector('[data-testid="picker-price"]');
  const name = chip.parentElement.firstElementChild;
  const [c, p, r] = [chip.getBoundingClientRect(), price.getBoundingClientRect(), row.getBoundingClientRect()];
  return {
    name: name.textContent,
    chipLines: lines(chip),
    chipSqueezed: chip.scrollWidth > chip.clientWidth + 1,
    priceLines: lines(price),
    priceSqueezed: price.scrollWidth > price.clientWidth + 1,
    overlap: c.right > p.left + 0.5 && c.bottom > p.top && c.top < p.bottom,
    nameSpills: name.scrollWidth > name.clientWidth + 1,
    outside: p.right > r.right + 1 || c.right > r.right + 1,
  };
}));

/** For each department: scroll its rows past the top, then where its heading rests, and what shows above it. */
const headingsRest = (dialog) => dialog.evaluate(async (box) => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const headings = [...box.querySelectorAll('button[aria-controls^="testpicker-"]')];
  const out = [];
  for (const heading of headings) {
    const section = heading.parentElement;
    const room = section.getBoundingClientRect().height - heading.getBoundingClientRect().height - 10;
    if (room < 40) continue;
    const top = box.getBoundingClientRect().top;
    box.scrollTop += section.getBoundingClientRect().top - top + Math.min(160, room);
    await frame();
    const h = heading.getBoundingClientRect();
    const above = document.elementFromPoint(h.left + h.width / 2, top + 1);
    out.push({ name: heading.textContent.trim(), gap: Math.round(h.top - top), coveredAtTop: heading.contains(above) });
  }
  return out;
});

async function phoneBooking(page) {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  await postProfile(ctx,`${API}/patients`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { thisIsMe: true, patientTypeId: await patientTypeId(ctx, API, token), ...person, birthdate: '1990-01-01', sex: 'Female', contactNumber: FIXTURE_CONTACT }, // [1.202.0] packages are for female patients
  });
  await ctx.dispose();

  await signInOnPhone(page, email, PASSWORD);
  const dialog = await openBooking(page);
  const pkg = dialog.getByTestId('picker-package').first();
  await expect(pkg).toBeVisible({ timeout: 15000 });
  await pkg.getByRole('checkbox').check();
  // Opened without a pointer: on a phone the pinned total bar may lie over a heading lower down.
  await dialog.locator('button[aria-controls^="testpicker-"][aria-expanded="false"]').evaluateAll((all) => all.forEach((b) => b.click()));
  await expect(dialog.locator('button[aria-controls^="testpicker-"][aria-expanded="false"]')).toHaveCount(0);
  await expect(dialog.getByTestId('picker-chip').first()).toBeVisible();
  return dialog;
}

async function expectRowsAndHeadings(page) {
  const dialog = await phoneBooking(page);
  const rows = await rowsRead(dialog);
  expect(rows.length, 'the package\'s tests carry its chip').toBeGreaterThan(0);
  for (const row of rows) {
    expect(row.chipLines, `${row.name}: the chip reads on one line`).toBe(1);
    expect(row.chipSqueezed, `${row.name}: the chip is not squeezed`).toBe(false);
    expect(row.priceLines, `${row.name}: the price is on one line`).toBe(1);
    expect(row.priceSqueezed, `${row.name}: the price is not squeezed`).toBe(false);
    expect(row.overlap, `${row.name}: chip and price do not overlap`).toBe(false);
    expect(row.nameSpills, `${row.name}: the name wraps inside its row`).toBe(false);
    expect(row.outside, `${row.name}: nothing past the row's edge`).toBe(false);
  }

  const headings = await headingsRest(dialog);
  expect(headings.length, 'every department was scrolled through').toBeGreaterThan(0);
  for (const h of headings) {
    expect(h.gap, `${h.name}: flush with the top of the dialog`).toBeLessThanOrEqual(0);
    expect(h.gap, `${h.name}: not above it either`).toBeGreaterThanOrEqual(-1);
    expect(h.coveredAtTop, `${h.name}: nothing shows through above the heading`).toBe(true);
  }
}

for (const width of [320, 360]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 740 } });
    test('the package chip stays on one line and the department headings sit flush', async ({ page }) => {
      test.setTimeout(90000);
      await expectRowsAndHeadings(page);
    });
  });
}

test.describe('at 360 px with the phone\'s text at 130%', () => {
  test.use({ viewport: { width: 360, height: 740 } });
  test('the same, at the large text size', async ({ page }) => {
    test.setTimeout(90000);
    await page.addInitScript(() => {
      const put = () => { const st = document.createElement('style'); st.textContent = 'html{font-size:130% !important}'; document.head.appendChild(st); };
      if (document.head) put(); else document.addEventListener('DOMContentLoaded', put);
    });
    await expectRowsAndHeadings(page);
  });
});

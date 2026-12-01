// @ts-check
import { test, expect, request } from 'playwright/test';
import { signIn } from './helpers/auth.js';
import { dayWithNoBooking } from './helpers/booking.js';
import { openBooking as openBookingDialog, attachDoctorRequest } from './helpers/portal.js';
import { signInApi } from './helpers/twoStep.js';

/**
 * Choosing what to book, from the patient's side. [1.54.0]
 *
 * The portal's booking dialog carried its OWN test list — 65 services in a 176px scroll box,
 * ungrouped and unsearchable — while reception used the shared `TestPicker`. Two lists for one
 * job, and they had drifted: the portal's never offered PACKAGES at all.
 *
 * That is not a cosmetic gap. The clinic sells five fixed-price bundles precisely because they
 * cost less than buying the same work test by test. Reception could sell one; a patient booking
 * online could not buy one. The cheaper option existed and was reachable only by telephone.
 *
 * Both screens share one control now, so the lists cannot drift again, and the picker collapses
 * by department instead of asking a patient to scroll past every blood test to reach an X-ray.
 */

const BACKEND_URL = process.env.E2E_API_URL || 'http://localhost:5000';
const API = `${BACKEND_URL}/api`;

/** Heights of every disclosure in the dialog — 0 when collapsed, its content height when open. */
const disclosureHeights = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="dialog"] .disclosure')].map((d) => ({
      open: d.dataset.open === 'true',
      height: Math.round(d.getBoundingClientRect().height),
    }))
  );

async function openBooking(page) {
  await signIn(page, 'client@enlogada.com');
  const dialog = await openBookingDialog(page);
  await expect(dialog.getByPlaceholder(/filter tests/i)).toBeVisible({ timeout: 15000 });
  return dialog;
}

test.describe('Booking: choosing what to book', () => {
  test('one department is open and the rest are clipped away', async ({ page }) => {
    const dialog = await openBooking(page);

    // Exactly one open, deliberately. Everything collapsed is right for browsing and wrong for
    // working — reception attaches tests dozens of times a day and should not have to click a
    // header to see a single checkbox. Everything OPEN is the 65-row scroll box this replaced.
    const rows = await disclosureHeights(page);
    expect(rows.length, 'the picker should render collapsible sections').toBeGreaterThan(1);

    const open = rows.filter((d) => d.open);
    expect(open.length, 'exactly one section should start open').toBe(1);
    expect(open[0].height, 'the open section must actually show its tests').toBeGreaterThan(100);

    // Collapsed means CLIPPED, not merely styled. `display` is untouched and the rows are still in
    // the DOM, so only a measured height proves they are not occupying the picker.
    expect(
      rows.filter((d) => !d.open).every((d) => d.height === 0),
      'every other section must be clipped to zero'
    ).toBeTruthy();

    // And a closed DEPARTMENT opens on demand. Scoped by name rather than by position: the
    // package rows carry `aria-expanded` too, for their own "what's included" control, so
    // `button[aria-expanded="false"]` first-match is a package and not a department at all.
    const closedDept = dialog
      .locator('button[aria-expanded="false"]')
      .filter({ hasText: /Laboratory|Ultrasound|X-?ray|ECG/i })
      .first();
    await expect(closedDept, 'there should be a second department to open').toBeVisible();
    await closedDept.click();

    await expect
      .poll(async () => (await disclosureHeights(page)).filter((d) => d.open).length, { timeout: 5000 })
      .toBe(2);
  });

  test('searching opens every section, so a match is never hidden behind a collapsed header', async ({ page }) => {
    const dialog = await openBooking(page);
    await dialog.getByPlaceholder(/filter tests/i).fill('blood');

    // A filter that leaves its own matches collapsed reads as "no results" — the search would be
    // lying about the catalogue. The headers are disabled while searching for the same reason:
    // nothing should be closeable back over a result.
    await expect
      .poll(async () => {
        const rows = await disclosureHeights(page);
        return rows.length > 0 && rows.filter((d) => d.open).every((d) => d.height > 0);
      }, { timeout: 5000 })
      .toBeTruthy();

    await expect(dialog.getByText(/Blood Typing/i).first()).toBeVisible();
  });

  test('a patient is offered the clinic\'s package deals', async ({ page }) => {
    const ctx = await request.newContext();
    const active = (await (await ctx.get(`${API}/packages`)).json()).data.packages;
    await ctx.dispose();
    test.skip(active.length === 0, 'Need at least one active package — run seedRealCatalogue.js.');

    const dialog = await openBooking(page);
    // [1.202.0] The packages are prenatal packages (the clinic's answer); the heading follows the rule.
    await expect(dialog.getByText(/Prenatal packages/i)).toBeVisible();

    for (const p of active) {
      await expect(
        dialog.getByText(p.name, { exact: false }).first(),
        `${p.name} must be offered to the patient, not only to reception`
      ).toBeVisible();
    }

    // Compact by default: the components are one click away, not printed inline. Five bundles of
    // six-to-nine tests each filled the picker before the individual list even began.
    const first = active[0];
    const details = dialog.getByRole('button', { name: new RegExp(`What is included in ${first.name}`, 'i') });
    await expect(details).toBeVisible();
  });

  test('a package booked from the portal bills its fixed price', async ({ page }) => {
    const ctx = await request.newContext();
    const active = (await (await ctx.get(`${API}/packages`)).json()).data.packages;
    test.skip(active.length === 0, 'Need an active package.');
    const pkg = active[0];

    // A far-out weekday this patient has nothing on: their earlier bookings hold the package's tests.
    const token = (await (await signInApi(ctx, `${API}/auth/login`, {
      data: { email: 'client@enlogada.com', password: 'Password123!' },
    })).json()).data.token;
    const date = await dayWithNoBooking(ctx, token, 200);
    await ctx.dispose();

    const dialog = await openBooking(page);

    await dialog.locator('#slotpicker-label').fill(date);
    // The first BOOKABLE slot, not the first slot. [1.62.0]
    //
    // This took the first `[data-testid^="slot-"]` and clicked it. On a day whose 08:00 had
    // already been taken — by an earlier spec in the same run, or by a previous run, since this
    // date is quasi-random and nothing claims it — that button renders disabled, and Playwright
    // retried the click for the full timeout before failing with "element is not enabled".
    //
    // Observed exactly once in a full-suite run and not reproducible afterwards, because
    // `Date.now() % 30` had moved the date on by the time it was re-run. That is the signature
    // CLAUDE.md warns about under "A booking spec must claim its own slot": a booking test that
    // does not own its slot fails intermittently and blames whatever changed most recently.
    const slot = dialog.locator('[data-testid^="slot-"]:not([disabled])').first();
    await expect(slot).toBeVisible({ timeout: 15000 });
    await slot.click();

    // The package's own checkbox, addressed through its row rather than by position.
    await dialog.locator('input[type="checkbox"]:enabled:visible').first().check();

    await attachDoctorRequest(dialog);
    const submit = dialog.getByRole('button', { name: /submit schedule request/i });
    await expect(submit).toBeVisible({ timeout: 10000 });
    await submit.click();

    await expect(dialog.getByText(/APT-[A-Z0-9]+/).first()).toBeVisible({ timeout: 20000 });

    // The confirmation quotes the amount owed. A package bills its FIXED price — that is the whole
    // reason it exists — so the figure must be the package's, never the sum of its parts.
    const owed = dialog.locator('[data-testid="booking-awaiting-payment"]');
    await expect(owed).toBeVisible();
    const shown = await dialog.innerText();
    const fixed = Number(pkg.price).toLocaleString('en-US', { minimumFractionDigits: 2 });
    expect(shown, `the booking should be billed at the package price ${fixed}`).toContain(fixed);
  });

  test('a test the chosen package already contains stops being selectable, and stops being charged for', async ({ page }) => {
    const ctx = await request.newContext();
    const active = (await (await ctx.get(`${API}/packages`)).json()).data.packages;
    await ctx.dispose();
    test.skip(active.length === 0, 'Need an active package — run seedRealCatalogue.js.');

    // A bundle whose component name is not a prefix of another test's, so the row can be addressed
    // by its text without matching two.
    const pkg = active.find((p) => (p.tests || []).length > 0);
    test.skip(!pkg, 'Need a package with components.');
    const component = pkg.tests[0];

    const dialog = await openBooking(page);
    const total = dialog.getByTestId('picker-total');

    // Tick the component ON ITS OWN first. This is the order that used to misquote: the patient
    // picks a test, then notices the bundle that contains it.
    const row = dialog.locator('label').filter({ hasText: component.name }).first();
    await row.getByRole('checkbox').check();
    const alone = Number(component.price).toLocaleString('en-US', { minimumFractionDigits: 2 });
    await expect(total).toContainText(alone);

    // Now the package that already includes it.
    const pkgRow = dialog.locator('label').filter({ hasText: pkg.name }).first();
    await pkgRow.getByRole('checkbox').check();

    // The component is no longer a live control, and says which bundle covers it — a control that
    // is merely dead reads as broken.
    await expect(row.getByRole('checkbox')).toBeDisabled();
    await expect(row).toContainText(new RegExp(`in ${pkg.name}`, 'i'));

    // The property that matters: the quote is the package price, NOT the package plus the
    // component. Booking writes the package's allocated share and skips the loose row, so a total
    // that added both quoted a number the till would never charge.
    const fixed = Number(pkg.price).toLocaleString('en-US', { minimumFractionDigits: 2 });
    await expect(total).toContainText(fixed);
    const sum = (Number(pkg.price) + Number(component.price))
      .toLocaleString('en-US', { minimumFractionDigits: 2 });
    await expect(total).not.toContainText(sum);

    // Removing the bundle gives the earlier choice back rather than silently discarding it.
    await pkgRow.getByRole('checkbox').uncheck();
    await expect(row.getByRole('checkbox')).toBeEnabled();
    await expect(row.getByRole('checkbox')).toBeChecked();
    await expect(total).toContainText(alone);
  });

});

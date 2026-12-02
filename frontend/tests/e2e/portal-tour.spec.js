// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { signIn, signInOnPhone } from './helpers/auth.js';
import { postProfile } from './helpers/patients.js';

/**
 * The portal's guided tour. [1.189.0]
 *
 * By itself on a patient's first sign-in, once; again from "Show me around" in the account menu. A
 * card beside each part (Home, Visits, booking, paying, Results, Profile, the account menu), a dialog
 * that the keyboard and a screen reader can use, closed at any step. On a phone it never sits under
 * the bottom tab bar, and it fits at 320 px and at 130% text.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';

/** A new patient with their own profile, who has not seen the tour. */
async function newPatient() {
  const ctx = await request.newContext();
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD }, { tourSeen: false });
  await postProfile(ctx,`${API}/patients`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { firstName: person.firstName, lastName: person.lastName, birthdate: '1993-08-08', sex: 'Female', thisIsMe: true },
  });
  await ctx.dispose();
  return email;
}

test('the first sign-in starts it; the keyboard walks it; done, it does not start again', async ({ page }) => {
  const email = await newPatient();
  await signIn(page, email, PASSWORD);
  const card = page.getByTestId('portal-tour-card');
  await expect(card).toBeVisible({ timeout: 20000 });
  await expect(card).toHaveAttribute('role', 'dialog');
  await expect(card.getByRole('heading', { name: 'Home' })).toBeVisible();
  // Focus is in the card, on Next.
  await expect(card.getByRole('button', { name: 'Next' })).toBeFocused();

  const seen = [];
  for (let i = 0; i < 10; i += 1) {
    seen.push(await card.getAttribute('data-step'));
    const done = card.getByRole('button', { name: 'Done' });
    if (await done.count()) { await page.keyboard.press('Enter'); break; }
    await page.keyboard.press('Enter');
  }
  expect(seen).toEqual(['tab-home', 'tab-appointments', 'book', 'tab-payments', 'tab-results', 'tab-profile', 'account']);
  await expect(page.getByTestId('portal-tour')).toHaveCount(0);

  // Signed in again: not again.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(800);
  await expect(page.getByTestId('portal-tour')).toHaveCount(0);
});

test('Escape closes it at any step, and Show me around plays it again', async ({ page }) => {
  const email = await newPatient();
  await signIn(page, email, PASSWORD);
  const card = page.getByTestId('portal-tour-card');
  await expect(card).toBeVisible({ timeout: 20000 });
  await card.getByRole('button', { name: 'Next' }).click();
  await card.getByRole('button', { name: 'Next' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('portal-tour')).toHaveCount(0);

  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByTestId('account-menu').getByRole('button', { name: 'Show me around' }).click();
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-step', 'tab-home');
  await card.getByRole('button', { name: 'Skip the tour' }).first().click();
  await expect(page.getByTestId('portal-tour')).toHaveCount(0);
});

for (const [label, setup] of [
  ['at 320 px', async (page) => page.setViewportSize({ width: 320, height: 640 })],
  ['at 320 px and 130% text, with reduced motion', async (page) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }],
]) {
  test(`on a phone ${label}: the card stays on screen and off the tab bar`, async ({ page }) => {
    const email = await newPatient();
    await setup(page);
    if (label.includes('130%')) await page.addInitScript(() => { document.documentElement.style.fontSize = '130%'; });
    await signInOnPhone(page, email, PASSWORD);
    const card = page.getByTestId('portal-tour-card');
    await expect(card).toBeVisible({ timeout: 20000 });
    const bar = await page.getByTestId('portal-tab-bar').boundingBox();
    for (let i = 0; i < 7; i += 1) {
      await page.waitForTimeout(450);
      const box = await card.boundingBox();
      expect(box.x, `step ${i + 1}: left edge`).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, `step ${i + 1}: right edge`).toBeLessThanOrEqual(320);
      expect(box.y, `step ${i + 1}: top`).toBeGreaterThanOrEqual(0);
      if ((await card.getAttribute('data-step'))?.startsWith('tab-')) {
        expect(box.y + box.height, `step ${i + 1}: clear of the tab bar`).toBeLessThanOrEqual(bar.y + 1);
      }
      const done = card.getByRole('button', { name: 'Done' });
      if (await done.count()) { await done.click(); break; }
      await card.getByRole('button', { name: 'Next' }).click();
    }
    await expect(page.getByTestId('portal-tour')).toHaveCount(0);
  });
}

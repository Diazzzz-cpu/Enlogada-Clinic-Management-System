// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInTo } from './helpers/auth.js';
import { signInApi } from './helpers/twoStep.js';

/**
 * Announcements on the public home page. [1.176.0]
 *
 * An Admin or SuperAdmin writes a message and how many days it lasts; the home page shows it at the
 * top of its hero, a text carousel when there is more than one, until then. Every message here
 * carries an E2E-ANN- reference: the spec ends its own as it finishes, and the run's clean-up deletes
 * them, so none stays on the clinic's public page.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const stamp = () => `E2E-ANN-${Date.now()}${Math.floor(Math.random() * 1e4)}`;

let ctx;
let admin;
const posted = [];

test.beforeAll(async () => {
  ctx = await request.newContext();
  admin = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'clinicadmin@enlogada.com', password: PASSWORD } })).json()).data.token;
});
test.afterAll(async () => {
  for (const id of posted) await ctx.post(`${API}/announcements/${id}/end`, { headers: auth(admin) });
  await ctx?.dispose();
});

const post = async (data) => {
  const res = await ctx.post(`${API}/announcements`, { headers: auth(admin), data });
  if (res.status() === 201) posted.push((await res.json()).data.announcement.id);
  return res;
};
const showing = async () => (await (await ctx.get(`${API}/announcements/showing`)).json()).data.announcements;

test('posted for 13 days: public at once, ends 13 days on, and only Admin and SuperAdmin may post', async () => {
  const message = `The clinic will be offline from December 25th to January 1st to celebrate the holidays. Thank you for your patience. Happy holidays. ${stamp()}`;
  const res = await post({ message, days: 13 });
  expect(res.status(), await res.text()).toBe(201);
  const mine = (await showing()).find((a) => a.message === message);
  expect(mine, 'on the home page, with no sign-in').toBeTruthy();
  const days = (new Date(mine.ends_at).getTime() - new Date(mine.starts_at).getTime()) / 86400000;
  expect(days).toBeCloseTo(13, 5);

  const cashier = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'cashier@enlogada.com', password: PASSWORD } })).json()).data.token;
  expect((await ctx.post(`${API}/announcements`, { headers: auth(cashier), data: { message: 'x', days: 1 } })).status()).toBe(403);
  expect((await ctx.post(`${API}/announcements`, { data: { message: 'x', days: 1 } })).status()).toBe(401);
  for (const bad of [{ message: '', days: 3 }, { message: 'x', days: 0 }, { message: 'x', days: 400 }, { message: 'x'.repeat(501), days: 1 }]) {
    expect((await ctx.post(`${API}/announcements`, { headers: auth(admin), data: bad })).status(), JSON.stringify(bad).slice(0, 40)).toBe(400);
  }

  // Ended early: off the home page at once, and kept on record.
  const ended = await ctx.post(`${API}/announcements/${posted[posted.length - 1]}/end`, { headers: auth(admin) });
  expect(ended.status()).toBe(200);
  expect((await showing()).find((a) => a.message === message)).toBeUndefined();
});

test('a later start waits: scheduled, not on the home page yet', async () => {
  const later = new Date(Date.now() + 3 * 86400000);
  const p = (n) => String(n).padStart(2, '0');
  const startsAt = `${later.getFullYear()}-${p(later.getMonth() + 1)}-${p(later.getDate())}T09:00`;
  const message = `Closed for inventory on that day. ${stamp()}`;
  const res = await post({ message, days: 1, startsAt });
  expect(res.status(), await res.text()).toBe(201);
  expect((await res.json()).data.announcement.status).toBe('scheduled');
  expect((await showing()).find((a) => a.message === message)).toBeUndefined();
});

test('the Admin posts one from Management → Announcement, and the home page shows it', async ({ page, browser }) => {
  test.setTimeout(90000);
  const message = `Our laboratory opens at 7:00 AM this week. ${stamp()}`;
  await signInTo(page, 'clinicadmin@enlogada.com', 'Announcement');
  await expect(page.getByRole('heading', { level: 1, name: 'Announcement' })).toBeVisible();
  await page.getByLabel('Message').fill(message);
  await page.getByLabel('Lasts').fill('13');
  await expect(page.getByTestId('announcement-window')).toContainText('until');
  await expect(page.getByTestId('announcement-preview')).toContainText(message);
  await page.getByRole('button', { name: 'Post announcement' }).click();
  const confirm = page.getByRole('dialog');
  await expect(confirm.getByTestId('announcement-confirm-message')).toHaveText(message);
  await confirm.getByRole('button', { name: 'Post announcement' }).click();
  const row = page.getByTestId('announcement-row').filter({ hasText: message });
  await expect(row).toContainText('On the home page now');
  const created = (await showing()).find((a) => a.message === message);
  posted.push(created.id);

  // On the home page, whole, wrapping on a 320 px phone.
  const phone = await browser.newPage({ viewport: { width: 320, height: 700 } });
  await phone.goto('/');
  const banner = phone.getByTestId('announcement-banner');
  await expect(banner).toBeVisible();
  // More than one is a carousel: step to ours by hand if another is showing.
  for (let i = 0; i < 10 && !(await banner.getByTestId('announcement-message').textContent()).includes(message); i += 1) {
    await banner.getByRole('button', { name: 'Next announcement' }).click();
  }
  await expect(banner.getByTestId('announcement-message')).toHaveText(message);
  const fits = await banner.evaluate((el) => el.getBoundingClientRect().right <= document.documentElement.clientWidth + 0.5
    && el.scrollWidth <= el.clientWidth + 1);
  expect(fits, 'nothing reaches past a 320 px screen').toBe(true);
  await phone.close();

  // Ended from the screen: gone from the home page.
  await row.getByRole('button', { name: 'End now' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End now' }).click();
  await expect(page.getByTestId('announcement-row').filter({ hasText: message })).toHaveCount(0);
  expect((await showing()).find((a) => a.message === message)).toBeUndefined();
});

test('two at once are a text carousel, with pause, previous and next', async ({ page }) => {
  const first = `First notice. ${stamp()}`;
  const second = `Second notice. ${stamp()}`;
  expect((await post({ message: first, days: 1 })).status()).toBe(201);
  expect((await post({ message: second, days: 1 })).status()).toBe(201);

  await page.goto('/');
  const banner = page.getByTestId('announcement-banner');
  await expect(banner).toContainText(/Announcement · \d+ of \d+/);
  await banner.getByRole('button', { name: 'Pause the announcements' }).click();
  await expect(banner.getByRole('button', { name: 'Play the announcements' })).toBeVisible();
  const before = await banner.getByTestId('announcement-message').textContent();
  await banner.getByRole('button', { name: 'Next announcement' }).click();
  await expect(banner.getByTestId('announcement-message')).not.toHaveText(before);
  await banner.getByRole('button', { name: 'Previous announcement' }).click();
  await expect(banner.getByTestId('announcement-message')).toHaveText(before);
});

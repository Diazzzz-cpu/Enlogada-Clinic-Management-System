// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInTo } from './helpers/auth.js';
import { signInApi } from './helpers/twoStep.js';

/**
 * The cash count in the Departments report. [1.177.0]
 *
 * The report is a run-through of how operations went, so it states the drawer's regular days and
 * every irregular one, with the cashier's note; and taking the report out of the system (printed or
 * exported) is recorded in the Activity Log with what its cash count said.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

let ctx;
let cashier;
let admin;
const stamp = `E2E-CASH-${Date.now()}`;
const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;
const activity = async () => (await (await ctx.get(`${API}/admin/activity`, { headers: auth(admin), params: { limit: 50 } })).json()).data.entries;

test.beforeAll(async () => {
  ctx = await request.newContext();
  [cashier, admin] = await Promise.all([login('cashier@enlogada.com'), login('clinicadmin@enlogada.com')]);

  // Today's drawer counted ₱20.00 short, with the note the cashier must write. (A day already counted
  // is counted again: the note is then also the recount's reason.)
  const day = (await (await ctx.get(`${API}/cash-counts/day`, { headers: auth(cashier), params: { date: today() } })).json()).data;
  const fund = 100;
  const counted = Math.round((fund + Number(day.expected.cash) - 20) * 100);
  const pesos = Math.floor(counted / 100);
  const saved = await ctx.post(`${API}/cash-counts`, {
    headers: auth(cashier),
    data: {
      date: today(), changeFund: fund,
      pieces: { 1000: Math.floor(pesos / 1000), 1: pesos % 1000 },
      ...(counted % 100 ? { loose: (counted % 100) / 100 } : {}),
      note: `Short by twenty, wrong change given. ${stamp}`,
    },
  });
  expect(saved.status(), await saved.text()).toBe(201);
});
test.afterAll(async () => ctx?.dispose());

test('the report states the short day, its note and who counted, among every day of the period', async () => {
  const res = await ctx.get(`${API}/reports/operations`, { headers: auth(admin), params: { startDate: today(), endDate: today(), cash: 1 } });
  const { cashCount } = (await res.json()).data.report;
  const day = cashCount.days.find((d) => d.date === today() && d.count?.note?.includes(stamp));
  expect(day, 'today, with the note').toBeTruthy();
  expect(day.outcome).toBe('short');
  expect(day.count.difference).toBe(-20);
  expect(day.count.countedBy).toBeTruthy();
  expect(cashCount.irregular.some((d) => d.date === today() && d.reasons.includes('Short'))).toBe(true);
  expect(cashCount.summary.shortDays).toBeGreaterThanOrEqual(1);

  // Today's Today screen reads the same report and does not get (or pay for) the section.
  const plain = (await (await ctx.get(`${API}/reports/operations`, { headers: auth(admin), params: { startDate: today(), endDate: today() } })).json()).data.report;
  expect(plain.cashCount).toBeUndefined();
});

test('an export carries the section, and is recorded with what it said', async () => {
  const csv = await (await ctx.get(`${API}/reports/operations`, { headers: auth(admin), params: { startDate: today(), endDate: today(), format: 'csv' } })).text();
  expect(csv).toContain('Cash Count by Day');
  expect(csv).toContain(stamp);
  const line = (await activity()).find((e) => e.action === 'report.exported');
  expect(line?.description).toMatch(new RegExp(`Exported \\(CSV\\) the Departments report for ${today()} to ${today()}\\. Cash count: .*short`));
});

test('the Departments tab shows the irregular day, prints it, and the print is recorded', async ({ page }) => {
  test.setTimeout(90000);
  await signInTo(page, 'clinicadmin@enlogada.com', 'Reports');
  await page.getByRole('tab', { name: 'Departments' }).click();
  const panel = page.getByTestId('report-cash-count');
  await expect(panel).toBeVisible({ timeout: 20000 });
  await expect(panel.getByTestId('report-cash-irregular').filter({ hasText: stamp })).toContainText('Short');

  await page.evaluate(() => { window.__printed = null; window.print = () => { window.__printed = document.querySelector('#print-root .report-doc')?.textContent || ''; }; });
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Print' && !b.disabled).click());
  await page.emulateMedia({ media: 'screen' });
  const printed = await page.evaluate(() => window.__printed);
  expect(printed).toContain('Cash count');
  expect(printed).toContain(stamp);

  await expect.poll(async () => (await activity()).some((e) => e.action === 'report.printed' && /Cash count: /.test(e.description)), { timeout: 10000 }).toBe(true);
});

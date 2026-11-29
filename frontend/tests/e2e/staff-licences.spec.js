// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson } from './helpers/people.js';
import { dateStr } from './helpers/dates.js';
import { signIn } from './helpers/auth.js';
import { walkInWithVisit } from './helpers/invitations.js';
import { pdfReport } from './helpers/reportFile.js';
import { signInApi } from './helpers/twoStep.js';

/**
 * PRC licences. [1.184.0]
 *
 * The Admin records each licence on Staff Accounts, its expiry date typed from the card: the
 * department's signatories (who may have no account) and the Laboratory, X-ray and Ultrasound staff.
 * Admin's Today warns 90 and 30 days ahead and once expired, and releasing a report shows whoever
 * releases the same warning for that department's signatories and their own licence. Warn only.
 *
 * Every licence a spec records carries an E2E- number, which is what purgeE2eData.js removes by.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const daysFromToday = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return dateStr(d); };
const number = () => `E2E-${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;

let ctx;
let admin;
let lab;
let cashier;
let reception;
let labAccount;
const recorded = [];

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;
const record = async (body, token = admin) => {
  const res = await ctx.post(`${API}/admin/licenses`, { headers: auth(token), data: body });
  if (res.status() === 201) recorded.push((await res.json()).data.license.id);
  return res;
};

let signatory; // a Laboratory signatory with no account, due in 20 days

test.beforeAll(async () => {
  ctx = await request.newContext();
  admin = await login('clinicadmin@enlogada.com');
  lab = await login('lab@enlogada.com');
  cashier = await login('cashier@enlogada.com');
  reception = await login('receptionist@enlogada.com');
  const list = (await (await ctx.get(`${API}/admin/licenses`, { headers: auth(admin) })).json()).data;
  labAccount = list.accounts.find((a) => a.email === 'lab@enlogada.com');
  expect(labAccount, 'the seeded lab account is offered as a licence holder').toBeTruthy();

  const person = fixturePerson();
  signatory = { holderName: `${person.firstName} ${person.lastName}`, profession: 'Pathologist', licenseNumber: number(), expiresOn: daysFromToday(20), signsFor: ['Laboratory'] };
  const res = await record(signatory);
  expect(res.status(), await res.text()).toBe(201);
});

test.afterAll(async () => {
  for (const id of recorded) await ctx.delete(`${API}/admin/licenses/${id}`, { headers: auth(admin) });
  await ctx.dispose();
});

test('a licence is recorded from the card, judged against today, and on the Activity Log', async () => {
  const { licenses } = (await (await ctx.get(`${API}/admin/licenses`, { headers: auth(admin) })).json()).data;
  const mine = licenses.find((l) => l.licenseNumber === signatory.licenseNumber);
  expect(mine).toMatchObject({ holderName: signatory.holderName, expiresOn: signatory.expiresOn, state: 'within_30', daysLeft: 20, signsFor: ['Laboratory'], userId: null });
  const { entries } = (await (await ctx.get(`${API}/admin/activity?limit=50`, { headers: auth(admin) })).json()).data;
  expect(entries.some((e) => e.action === 'staff_license.recorded' && e.description.includes(signatory.licenseNumber))).toBe(true);
});

test('what the form must say, and who may hold one', async () => {
  const base = { holderName: 'Ana Reyes', profession: 'Medical Technologist', licenseNumber: number(), expiresOn: daysFromToday(400), signsFor: ['Laboratory'] };
  expect((await record({ ...base, expiresOn: '' })).status()).toBe(400);
  expect((await record({ ...base, expiresOn: '2026-02-30' })).status(), 'not a calendar date').toBe(400);
  expect((await record({ ...base, signsFor: [] })).status(), 'no account and no department: whose licence is it?').toBe(400);
  expect((await record({ ...base, signsFor: ['ECG'] })).status()).toBe(400);
  const cashierAccount = (await (await ctx.get(`${API}/admin/staff`, { headers: auth(admin) })).json()).data.staff.find((s) => s.email === 'cashier@enlogada.com');
  expect((await record({ ...base, userId: cashierAccount.id })).status(), 'a cashier is not asked for one').toBe(400);
  expect((await record({ ...base, licenseNumber: signatory.licenseNumber, profession: signatory.profession })).status(), 'one number per profession').toBe(409);
});

test('only whoever keeps Staff Accounts manages them; whoever releases reads the check', async () => {
  expect((await ctx.get(`${API}/admin/licenses`, { headers: auth(lab) })).status()).toBe(403);
  expect((await record({ ...signatory, licenseNumber: number() }, lab)).status()).toBe(403);
  expect((await ctx.get(`${API}/results/licence-check/Laboratory`, { headers: auth(cashier) })).status()).toBe(403);
  expect((await ctx.get(`${API}/results/licence-check/Laboratory`, { headers: auth(lab) })).status()).toBe(200);
});

test('a release is warned about the department\'s signatories and the releaser\'s own licence, and only those', async () => {
  const own = await record({ holderName: 'Lab Staff Own', profession: 'Medical Technologist', licenseNumber: number(), expiresOn: daysFromToday(-1), userId: labAccount.id });
  expect(own.status(), await own.text()).toBe(201);

  const { warnings } = (await (await ctx.get(`${API}/results/licence-check/Laboratory`, { headers: auth(lab) })).json()).data;
  const theirs = warnings.find((w) => w.licenseNumber === signatory.licenseNumber);
  const mine = warnings.find((w) => w.isReleaser);
  expect(theirs.warning).toMatch(/expires on .+, in 20 days/);
  expect(mine).toMatchObject({ state: 'expired', isReleaser: true });

  // X-ray's release is not about a Laboratory signatory.
  const xray = (await (await ctx.get(`${API}/results/licence-check/Xray`, { headers: auth(lab) })).json()).data.warnings;
  expect(xray.some((w) => w.licenseNumber === signatory.licenseNumber)).toBe(false);
});

test('Admin\'s Today says which licences are due', async ({ page }) => {
  await signIn(page, 'clinicadmin@enlogada.com', PASSWORD);
  const need = page.locator('[data-testid="today-need"][data-need="licences"]');
  await expect(need).toBeVisible({ timeout: 20000 });
  await expect(need).toContainText(signatory.holderName);
  await need.getByRole('button', { name: 'Open Staff Accounts' }).click();
  await expect(page.getByRole('heading', { name: 'Staff Accounts', level: 1 })).toBeVisible();
  const row = page.getByTestId('licence-row').filter({ hasText: signatory.licenseNumber });
  await expect(row.getByTestId('licence-state')).toHaveAttribute('data-state', 'within_30');
});

test('the Admin adds one on Staff Accounts, from the form', async ({ page }) => {
  await signIn(page, 'clinicadmin@enlogada.com', PASSWORD);
  await page.getByRole('button', { name: 'Staff Accounts', exact: true }).first().click({ timeout: 20000 });
  await page.getByTestId('licence-add').click();
  const form = page.getByTestId('licence-form');
  const person = fixturePerson();
  const num = number();
  await form.getByLabel('Name on licence').fill(`${person.firstName} ${person.lastName}`);
  await form.getByLabel('Profession').fill('Radiologist');
  await form.getByLabel('Licence number').fill(num);
  await form.locator('#licence-expires').fill(daysFromToday(60));
  await form.getByLabel('X-Ray').check();
  await form.getByLabel('Ultrasound').check();
  await form.getByRole('button', { name: 'Save licence' }).click();
  const row = page.getByTestId('licence-row').filter({ hasText: num });
  await expect(row).toContainText('Ultrasound, X-Ray');
  await expect(row.getByTestId('licence-state')).toHaveAttribute('data-state', 'within_90');
  const { licenses } = (await (await ctx.get(`${API}/admin/licenses`, { headers: auth(admin) })).json()).data;
  recorded.push(licenses.find((l) => l.licenseNumber === num).id);
});

test('releasing a report shows the warning, and the release can still go ahead', async ({ page }) => {
  test.setTimeout(90000);
  const { patient } = await walkInWithVisit(ctx, API, { reception, cashier, lab, pay: true });
  await signIn(page, 'lab@enlogada.com', PASSWORD);
  await page.getByRole('button', { name: 'Laboratory Worklist', exact: true }).first().click({ timeout: 20000 });
  await page.getByPlaceholder('Search patient, test, queue...').fill(patient.last_name);
  const row = page.getByText(`${patient.first_name} ${patient.last_name}`).locator('xpath=ancestor::tr[1]');
  await row.getByRole('button', { name: 'Attach Report' }).click({ timeout: 15000 });
  await page.locator('input[type="file"]').setInputFiles({ name: 'cbc.pdf', mimeType: 'application/pdf', buffer: pdfReport('licence warning') });
  await page.getByRole('button', { name: 'Authorize & Release Result' }).click();
  const warning = page.getByTestId('licence-warning');
  await expect(warning).toContainText(signatory.holderName);
  await expect(warning).toContainText('You can still release it');
  const go = page.getByRole('button', { name: 'Authorize & Release', exact: true });
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByRole('button', { name: 'Authorize & Release', exact: true })).toHaveCount(0, { timeout: 15000 });
});

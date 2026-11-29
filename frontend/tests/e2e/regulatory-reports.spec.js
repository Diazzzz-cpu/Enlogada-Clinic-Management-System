// @ts-check
import { test, expect, request } from 'playwright/test';
import { signIn, signInTo } from './helpers/auth.js';
import { openPortalTab } from './helpers/portal.js';
import { registerClient } from './helpers/accounts.js';
import { fixturePerson, fixtureEmail } from './helpers/people.js';
import { runScript } from './helpers/backendScript.js';
import { reportPart } from './helpers/reportFile.js';
import { walkInWithVisit, invite, myInvitations, accept } from './helpers/invitations.js';
import { signInApi } from './helpers/twoStep.js';

/**
 * Records and reports: panel feedback, Phase 5. [1.196.0] [1.197.0]
 *
 * Regulatory reports are built only from what the clinic holds, Super Admin by role, printable one
 * department to an A4 page and exported as Excel, and never called an official DOH form.
 *
 * Result retention is built SWITCHED OFF: no period is set, so the dry run says so and nothing is
 * purged. A purged report is its own state, which a fixture's report is put into by
 * e2ePurgeResult.js (never `pruneResults.js --confirm`): the file is gone, "no longer online, ask
 * the clinic" is said on both sides, and its verification code still answers.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });

test.describe('Regulatory reports', () => {
  let ctx;
  let superAdmin, admin, lab;
  const login = async (email) => {
    const res = await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } });
    expect(res.ok(), `sign-in for ${email}`).toBeTruthy();
    return (await res.json()).data.token;
  };

  test.beforeAll(async () => {
    ctx = await request.newContext();
    [superAdmin, admin, lab] = await Promise.all(['admin@enlogada.com', 'clinicadmin@enlogada.com', 'lab@enlogada.com'].map(login));
  });
  test.afterAll(async () => { await ctx?.dispose(); });

  test('tests performed by service and month: one section per department, each adding up', async () => {
    const year = new Date().getFullYear();
    const res = await ctx.get(`${API}/reports/regulatory/tests?year=${year}`, { headers: auth(superAdmin) });
    expect(res.status(), await res.text()).toBe(200);
    const data = (await res.json()).data.report;
    expect(data.year).toBe(year);
    expect(data.note, 'it says it is not an official DOH form').toMatch(/not an official DOH form/i);
    for (const d of data.departments) {
      expect(d.months).toHaveLength(12);
      const byTests = d.tests.reduce((s, t) => s + t.total, 0);
      expect(byTests, `${d.department}: the services add up to the department`).toBe(d.total);
      expect(d.months.reduce((s, n) => s + n, 0), `${d.department}: the months add up`).toBe(d.total);
      for (const t of d.tests) expect(t.months.reduce((s, n) => s + n, 0)).toBe(t.total);
    }

    const xlsx = await ctx.get(`${API}/reports/regulatory/tests?year=${year}&format=xlsx`, { headers: auth(superAdmin) });
    expect(xlsx.status()).toBe(200);
    expect(xlsx.headers()['content-type']).toContain('spreadsheetml');
    expect((await xlsx.body()).subarray(0, 2).toString(), 'an xlsx is a zip').toBe('PK');

    expect((await ctx.get(`${API}/reports/regulatory/tests?year=1899`, { headers: auth(superAdmin) })).status(), 'a year out of range').toBe(400);
  });

  test('the licensed staff roster, with expiry dates', async () => {
    const res = await ctx.get(`${API}/reports/regulatory/licences`, { headers: auth(superAdmin) });
    expect(res.status(), await res.text()).toBe(200);
    const data = (await res.json()).data.report;
    expect(data.note).toMatch(/not an official DOH form/i);
    for (const l of data.licences) {
      expect(l.expiresOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(['valid', 'expired']).toContain(l.state);
    }
    const xlsx = await ctx.get(`${API}/reports/regulatory/licences?format=xlsx`, { headers: auth(superAdmin) });
    expect(xlsx.status()).toBe(200);
  });

  test('Super Admin by role: an Admin and a department are refused', async () => {
    for (const [who, token] of [['Admin', admin], ['Laboratory', lab]]) {
      expect((await ctx.get(`${API}/reports/regulatory/tests`, { headers: auth(token) })).status(), who).toBe(403);
      expect((await ctx.get(`${API}/reports/regulatory/licences`, { headers: auth(token) })).status(), who).toBe(403);
    }
    expect((await ctx.get(`${API}/reports/regulatory/tests`)).status(), 'nobody signed in').toBe(401);
  });

  test('the Regulatory Reports tab: a section per department, Print and Export Excel', async ({ page }) => {
    await signInTo(page, 'admin@enlogada.com', 'Super Admin');
    await page.getByRole('tab', { name: 'Regulatory Reports' }).click();
    const panel = page.getByTestId('regulatory-reports');
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/not an official DOH form/i).first()).toBeVisible();
    await expect(panel.getByRole('button', { name: /Print/ }).first()).toBeEnabled({ timeout: 15000 });
    await expect(panel.getByRole('button', { name: /Export Excel/ }).first()).toBeVisible();
    // A department's section, when the year has any work in it; the roster is there either way.
    await expect(panel.getByText('Licensed staff roster', { exact: true }).first()).toBeVisible();
  });
});

test.describe('Result retention, built switched off', () => {
  let ctx;
  let reception, cashier, lab;
  const login = async (email) => {
    const res = await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } });
    expect(res.ok(), `sign-in for ${email}`).toBeTruthy();
    return (await res.json()).data.token;
  };

  test.beforeAll(async () => {
    ctx = await request.newContext();
    [reception, cashier, lab] = await Promise.all(['receptionist@enlogada.com', 'cashier@enlogada.com', 'lab@enlogada.com'].map(login));
  });
  test.afterAll(async () => { await ctx?.dispose(); });

  test('no period is set: the dry run says so and purges nothing', async () => {
    const out = runScript('pruneResults.js', [], 'result retention dry run');
    expect(out).toMatch(/No retention period is set/);
    // Trying a period is still a dry run: it lists, and never purges.
    const tried = runScript('pruneResults.js', ['--days=36500'], 'result retention dry run with a period');
    expect(tried).toMatch(/DRY RUN/);
    expect(tried).not.toMatch(/purged \d/);
  });

  test('a purged report: gone from both sides, said in words, and its code still answers', async ({ page }) => {
    const { patient, visit, birthdate } = await walkInWithVisit(ctx, API, { reception, cashier, pay: true });
    const [vt] = (await (await ctx.get(`${API}/tests/visit-tests/${visit.id}`, { headers: auth(reception) })).json()).data.visitTests;
    const saved = await ctx.post(`${API}/results/${vt.id}`, { headers: auth(lab), multipart: { file: reportPart('retention') } });
    expect(saved.status(), await saved.text()).toBe(201);
    const released = await ctx.post(`${API}/results/${vt.id}/release`, { headers: auth(lab) });
    expect(released.status(), await released.text()).toBe(200);
    const code = (await released.json()).data.result.verificationCode;
    expect(code, 'a released report carries a verification code').toBeTruthy();
    const before = await ctx.get(`${API}/results/${vt.id}/file`, { headers: auth(lab) });
    expect(before.status(), 'the report is there first').toBe(200);

    // The record joins a throwaway portal account, so the patient's side can be seen too.
    const person = fixturePerson();
    const email = fixtureEmail(person);
    const { token: client } = await registerClient(ctx, { ...person, email, password: PASSWORD, contactNumber: '' });
    expect((await invite(ctx, API, reception, patient.id, email)).status()).toBe(201);
    const [waiting] = (await myInvitations(ctx, API, client)).invitations;
    expect((await accept(ctx, API, client, waiting.id, birthdate)).status()).toBe(200);

    // The script's last line is its JSON; the database logger writes before it.
    const out = runScript('e2ePurgeResult.js', [`--visit-test-id=${vt.id}`], 'purge one fixture report').trim().split('\n').pop().trim();
    expect(JSON.parse(out).purged).toBe(1);

    for (const [who, token] of [['staff', lab], ['the patient', client]]) {
      const gone = await ctx.get(`${API}/results/${vt.id}/file`, { headers: auth(token) });
      expect(gone.status(), who).toBe(410);
      const body = await gone.json();
      expect(body.details?.purged, who).toBe(true);
      expect(body.message).toMatch(/no longer kept online/i);
    }
    const checked = await ctx.get(`${API}/verify/${encodeURIComponent(code)}`);
    expect(checked.status()).toBe(200);
    expect((await checked.json()).data.report.status, 'verification keeps working').toBe('genuine');

    await signIn(page, email, PASSWORD);
    await openPortalTab(page, 'results');
    await expect(page.getByTestId('result-purged').first()).toContainText(/no longer kept online/i);
  });
});

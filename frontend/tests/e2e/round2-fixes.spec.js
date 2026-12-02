// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { runScript } from './helpers/backendScript.js';
import { patientTypeId } from './helpers/patients.js';
import { reportPart } from './helpers/reportFile.js';
import { signInTo } from './helpers/auth.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * Round 2, Part B. [1.203.0]
 *
 * B1  The logbook: one line per test performed, from the clinic's own records, paged at the server, a
 *     department its own and Admin all; printed and exported by Admin only, each logged; never findings.
 * B3  A record turning 18: the account is told 30 days before (no name); on the day the record leaves and,
 *     with an address staff recorded, is invited to its own account; without one, the Desk is told.
 * B4  The no-result alert is one slim line for the whole clinic, with the list under "Show".
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = ymd(new Date());
const yearsAgo = (n) => { const d = new Date(); d.setFullYear(d.getFullYear() - n); return ymd(d); };
const lastJson = (out) => JSON.parse(out.trim().split('\n').filter((l) => l.trim().startsWith('{')).pop());

let ctx;
let desk;
let cashier;
let lab;
let xray;
let admin;
let typeId;
let labTest;

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

test.beforeAll(async () => {
  ctx = await request.newContext();
  [desk, cashier, lab, xray, admin] = await Promise.all(
    ['receptionist@enlogada.com', 'cashier@enlogada.com', 'lab@enlogada.com', 'xray@enlogada.com', 'admin@enlogada.com'].map(login)
  );
  typeId = await patientTypeId(ctx, API, desk, 'Self Pay');
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  labTest = tests.find((t) => t.category_name === 'Laboratory' && t.is_active && !t.release_in_person_only && Number(t.price) > 0);
});
test.afterAll(async () => { await ctx.dispose(); });

/** A paid laboratory walk-in with its report released, so it is a line in the logbook. */
async function performedLabTest({ doctor = 'Dra. Liza Mabini' } = {}) {
  const person = fixturePerson();
  const res = await ctx.post(`${API}/visits`, {
    headers: auth(desk),
    data: {
      visitType: 'Walk in', testIds: [labTest.id], confirmRepeatTests: true, referringPhysician: doctor,
      patient: { ...person, birthdate: '1984-07-07', sex: 'Female', contactNumber: FIXTURE_CONTACT, patientTypeId: typeId },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const visit = (await res.json()).data.visit;
  const bill = (await (await ctx.get(`${API}/payments/bill/${visit.id}`, { headers: auth(cashier) })).json()).data.bill;
  expect((await ctx.post(`${API}/payments`, { headers: auth(cashier), data: { patientVisitId: visit.id, paymentMethod: 'Cash', amount: Number(bill.totalAmount) } })).status()).toBe(201);
  const pending = (await (await ctx.get(`${API}/results/pending/Laboratory`, { headers: auth(lab) })).json()).data.pending;
  const line = pending.find((x) => x.visit_id === visit.id);
  await ctx.post(`${API}/results/${line.visit_test_id}`, { headers: auth(lab), multipart: { file: reportPart('logbook') } });
  expect((await ctx.post(`${API}/results/${line.visit_test_id}/release`, { headers: auth(lab) })).status()).toBe(200);
  return { visit, person, visitTestId: line.visit_test_id };
}

test.describe('B1 the logbook', () => {
  test('one line per test performed, with who asked, who released and who collected; no findings', async () => {
    const { visit, person, visitTestId } = await performedLabTest();
    await ctx.post(`${API}/results/${visitTestId}/collected`, { headers: auth(lab), data: { byPatient: false, name: 'Mario Santos', receiptShown: true } });
    const page = (await (await ctx.get(`${API}/reports/logbook`, { headers: auth(admin), params: { from: today, to: today, limit: 100 } })).json()).data;
    expect(page.note).toBe("From the clinic's own records. This is not an official DOH form.");
    expect(page.canExport).toBe(true);
    const line = page.lines.find((l) => l.visitTestId === visitTestId);
    expect(line, 'the test just released is a line').toBeTruthy();
    expect(line).toMatchObject({
      ticket: visit.queue_number, patientName: `${person.firstName} ${person.lastName}`, sex: 'Female',
      test: labTest.name, department: 'Laboratory', doctor: 'Dra. Liza Mabini', cameInAs: 'walk_in',
      collectedBy: 'Mario Santos', receiptShown: true,
    });
    expect(line.age).toBeGreaterThanOrEqual(41);
    expect(line.releasedBy).toBeTruthy();
    expect(JSON.stringify(line)).not.toMatch(/findings|file_path|remarks/);
    // Paged at the server.
    const small = (await (await ctx.get(`${API}/reports/logbook`, { headers: auth(admin), params: { from: today, to: today, limit: 1 } })).json()).data;
    expect(small.lines).toHaveLength(1);
    expect(small.total).toBeGreaterThanOrEqual(1);
  });

  test('a department sees its own; X-ray asking for Laboratory is refused; printing and exporting are Admin only, logged', async () => {
    await performedLabTest();
    const own = (await (await ctx.get(`${API}/reports/logbook`, { headers: auth(lab), params: { from: today, to: today } })).json()).data;
    expect(own.canExport).toBe(false);
    for (const l of own.lines) expect(l.department).toBe('Laboratory');
    expect((await ctx.get(`${API}/reports/logbook`, { headers: auth(xray), params: { from: today, to: today, department: 'Laboratory' } })).status()).toBe(403);
    expect((await ctx.get(`${API}/reports/logbook`, { headers: auth(desk), params: { from: today, to: today } })).status(), 'the front desk does not read results').toBe(403);
    expect((await ctx.get(`${API}/reports/logbook`, { headers: auth(lab), params: { from: today, to: today, format: 'xlsx' } })).status()).toBe(403);
    expect((await ctx.get(`${API}/reports/logbook/all`, { headers: auth(lab), params: { from: today, to: today } })).status()).toBe(403);

    const xlsx = await ctx.get(`${API}/reports/logbook`, { headers: auth(admin), params: { from: today, to: today, format: 'xlsx' } });
    expect(xlsx.status()).toBe(200);
    expect(xlsx.headers()['content-type']).toContain('spreadsheetml');
    const csv = await ctx.get(`${API}/reports/logbook`, { headers: auth(admin), params: { from: today, to: today, format: 'csv' } });
    expect(csv.status()).toBe(200);
    const text = await csv.text();
    expect(text).toContain('not an official DOH form');
    expect(text).toContain('Requesting Doctor');
    // [1.209.0] The file ends with who generated it, as the app names the role, and a line to sign on.
    expect(text).toMatch(/\r\n\r\nExport generated by,[^\r\n]+\((Admin|Super Admin)\)\r\nGenerated,[^\r\n]+\r\nSignature,_{10,}\r\n$/);
    expect((await ctx.post(`${API}/reports/logbook/printed`, { headers: auth(admin), data: { from: today, to: today, lines: 3 } })).status()).toBe(200);
    const log = JSON.stringify((await (await ctx.get(`${API}/admin/activity`, { headers: auth(admin), params: { limit: 25 } })).json()).data);
    expect(log).toContain('Exported (XLSX) the logbook');
    expect(log).toContain('Exported (CSV) the logbook');
    expect(log).toContain('Printed the logbook');
  });

  test('a patient\'s visit history is the logbook\'s lines for them, and the Logbook tab shows the lines', async ({ page }) => {
    const { visit, visitTestId } = await performedLabTest();
    const history = (await (await ctx.get(`${API}/reports/logbook/patient/${visit.patient_id}`, { headers: auth(lab) })).json()).data;
    expect(history.lines.map((l) => l.visitTestId)).toContain(visitTestId);

    await signInTo(page, 'admin@enlogada.com', 'Patient Records');
    await page.getByTestId('logbook-tab').click();
    await expect(page.getByTestId('logbook')).toBeVisible();
    await expect(page.getByTestId('logbook-note')).toContainText('not an official DOH form');
    await expect(page.getByTestId('logbook-line').first()).toBeVisible({ timeout: 15000 });
  });

  // [1.207.0] A department is offered only its own department, and the server refuses another.
  test('a department\'s Logbook offers only its own department', async ({ page }) => {
    const other = await ctx.get(`${API}/reports/logbook`, { headers: auth(lab), params: { from: today, to: today, department: 'Ultrasound' } });
    expect(other.status(), 'the server refuses a department the lab does not cover').toBe(403);

    await signInTo(page, 'lab@enlogada.com', 'Patient Records');
    await page.getByTestId('logbook-tab').click();
    await expect(page.getByTestId('logbook')).toBeVisible();
    await page.getByRole('combobox', { name: 'Department' }).click();
    await expect(page.getByRole('option')).toHaveText(['Laboratory']);
    await page.keyboard.press('Escape');
    // Printing and exporting the logbook are Admin and Super Admin's.
    await expect(page.getByTestId('logbook').getByRole('button', { name: 'Print' })).toHaveCount(0);
  });
});

test.describe('B3 a record turning 18', () => {
  let begun = false;
  test.beforeAll(() => { begun = lastJson(runScript('e2eOneAdultRule.js', ['--status'], 'rule status')).begun; });

  async function accountWithChild({ childEmailBy = null } = {}) {
    const person = fixturePerson();
    const email = fixtureEmail(person);
    const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
    await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: person.firstName, lastName: person.lastName, birthdate: '1980-02-02', sex: 'Female', thisIsMe: true } });
    const child = (await (await postProfile(ctx,`${API}/patients`, {
      headers: auth(token), data: { firstName: 'Jomar', lastName: person.lastName, birthdate: yearsAgo(17), sex: 'Male' },
    })).json()).data.patient;
    const own = `jomar.${Date.now()}@enlogada-e2e.test`;
    if (childEmailBy) {
      const by = childEmailBy === 'staff' ? desk : token;
      const res = await ctx.put(`${API}/patients/${child.id}`, {
        headers: auth(by),
        data: { firstName: 'Jomar', lastName: person.lastName, birthdate: child.birthdate.slice(0, 10), sex: 'Male', email: own, patientTypeId: typeId },
      });
      expect(res.status(), await res.text()).toBe(200);
    }
    return { token, email, child, own };
  }

  test('30 days before, the account is told once, with no name', async () => {
    test.skip(!begun, 'The one-adult rule has not begun on this database.');
    const { child } = await accountWithChild();
    expect(lastJson(runScript('e2eOneAdultRule.js', ['--soon', `--patient=${child.id}`], 'soon notice'))).toEqual({ told: 1 });
    expect(lastJson(runScript('e2eOneAdultRule.js', ['--soon', `--patient=${child.id}`], 'soon notice again'))).toEqual({ told: 0 });
  });

  test('with an address staff recorded, the record is invited to its own account on the day', async () => {
    test.skip(!begun, 'The one-adult rule has not begun on this database.');
    const { child, own } = await accountWithChild({ childEmailBy: 'staff' });
    runScript('e2eOneAdultRule.js', ['--turn-18', `--patient=${child.id}`], 'turn 18');
    expect(lastJson(runScript('e2eAdultUnlink.js', [`--patient=${child.id}`], 'adult unlink'))).toEqual({ unlinked: 1, waiting: 0 });
    const access = (await (await ctx.get(`${API}/patients/${child.id}/portal-access`, { headers: auth(desk) })).json()).data;
    expect(access.invitation).toMatchObject({ email: own, relationship: 'self', consentBasis: 'own_address' });
    const waiting = (await (await ctx.get(`${API}/patients/now-adult`, { headers: auth(desk) })).json()).data.patients;
    expect(waiting.some((p) => p.patientId === child.id), 'invited, so not "no account yet"').toBe(false);
  });

  test('without one, nothing is sent to anyone new, and the Desk and Patient Records say "Now 18, no account yet"', async () => {
    test.skip(!begun, 'The one-adult rule has not begun on this database.');
    // The account typed the address: not one staff recorded, so no automatic invitation.
    const { child } = await accountWithChild({ childEmailBy: 'account' });
    runScript('e2eOneAdultRule.js', ['--turn-18', `--patient=${child.id}`], 'turn 18');
    expect(lastJson(runScript('e2eAdultUnlink.js', [`--patient=${child.id}`], 'adult unlink'))).toEqual({ unlinked: 1, waiting: 0 });
    const access = (await (await ctx.get(`${API}/patients/${child.id}/portal-access`, { headers: auth(desk) })).json()).data;
    expect(access.invitation ?? null).toBe(null);
    const waiting = (await (await ctx.get(`${API}/patients/now-adult`, { headers: auth(desk) })).json()).data.patients;
    expect(waiting.some((p) => p.patientId === child.id)).toBe(true);
    const roster = (await (await ctx.get(`${API}/patients/search`, { headers: auth(desk), params: { q: `PT-${child.id}`, limit: 50 } })).json()).data;
    const byName = roster.patients.find((p) => p.id === child.id)
      || (await (await ctx.get(`${API}/patients/search`, { headers: auth(desk), params: { q: child.last_name, limit: 50 } })).json()).data.patients.find((p) => p.id === child.id);
    expect(byName, 'the record on Patient Records').toBeTruthy();
    expect(byName.now_adult_no_account).toBe(true);
  });
});

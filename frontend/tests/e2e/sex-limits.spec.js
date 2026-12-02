// @ts-check
import { test, expect, request } from 'playwright/test';
import { patientTypeId } from './helpers/patients.js';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { appointmentForm, dayWithNoBooking, removeUnpaid } from './helpers/booking.js';
import { registerClient } from './helpers/accounts.js';
import { signIn } from './helpers/auth.js';
import { openBooking } from './helpers/portal.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * Services for one sex only. [1.183.0]
 *
 * Trans-vaginal (TVS), BPS and BPS w/ NST are for female patients, Scrotum for male. A package takes
 * the limit of any test in it, so Package E (it holds TVS) is for female patients. The one guard is
 * called by both ways onto a visit (testService.attachTests and packageService.attachPackages), so
 * every door is asked: a walk-in, adding a test, a booking, the same-slot merge, a patient's own add.
 *
 * A patient is refused and sent to the desk. The desk may go ahead with a single test, giving a
 * reason that goes on the Activity Log. A package is never overridden: it is taken whole or not at all.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const REASON = 'Requested by the referring doctor; the record is being corrected';

let ctx;
let reception;
let admin;
let tvs;
let scrotum;
let cbc;
let packageE;
const visitsToRemove = [];
const bookingsToRemove = [];

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

/** A walk-in for a new record of `sex`, carrying `testIds` / `packageIds`. Returns the raw response. */
async function walkIn(sex, { testIds = [], packageIds = [], sexLimitReason } = {}) {
  const person = fixturePerson();
  const res = await ctx.post(`${API}/visits`, {
    headers: auth(reception),
    data: {
      visitType: 'Walk in', testIds, packageIds, ...(sexLimitReason ? { sexLimitReason } : {}),
      patient: {
        ...person, birthdate: '1985-03-14', sex, contactNumber: FIXTURE_CONTACT,
        patientTypeId: await patientTypeId(ctx, API, reception, 'Self Pay'),
      },
    },
  });
  // A Playwright response's body is buffered, so the caller can read it again.
  if (res.status() === 201) visitsToRemove.push((await res.json()).data.visit.id);
  return { res, person };
}

test.beforeAll(async () => {
  ctx = await request.newContext();
  reception = await login('receptionist@enlogada.com');
  admin = await login('clinicadmin@enlogada.com');
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  tvs = tests.find((t) => t.name === 'Trans-vaginal (TVS)');
  scrotum = tests.find((t) => t.name === 'Scrotum');
  cbc = tests.find((t) => t.name === 'Complete Blood Count (CBC)');
  const packages = (await (await ctx.get(`${API}/packages`)).json()).data.packages;
  packageE = packages.find((p) => p.code === 'E');
  expect(tvs && scrotum && cbc && packageE, 'the clinic catalogue is loaded').toBeTruthy();
});

test.afterAll(async () => {
  for (const id of bookingsToRemove) removeUnpaid(id);
  for (const id of visitsToRemove) removeUnpaid(id, { visit: true });
  await ctx.dispose();
});

test.describe('the rule, at the API', () => {
  test('the catalogue and the packages say who each is for', async () => {
    expect(tvs.sex_limit).toBe('Female');
    expect(scrotum.sex_limit).toBe('Male');
    expect(cbc.sex_limit).toBeNull();
    expect(packageE.sexLimit).toBe('Female');
    expect(packageE.tests.find((t) => t.name === 'Trans-vaginal (TVS)').sexLimit).toBe('Female');
  });

  test('the desk is asked for a reason, and a reason that says nothing is refused', async () => {
    const { res } = await walkIn('Male', { testIds: [tvs.id] });
    expect(res.status()).toBe(409);
    const body = await res.json();
    expect(body.message).toMatch(/Trans-vaginal \(TVS\) is for female patients only, and .+'s record says male/);
    expect(body.details).toMatchObject({ reasonRequired: true });
    expect(body.details.sexLimitedTests.map((t) => t.testId)).toEqual([tvs.id]);

    const short = await walkIn('Male', { testIds: [tvs.id], sexLimitReason: 'because' });
    expect(short.res.status()).toBe(400);
  });

  test('with a reason the desk goes ahead, and the reason is on the Activity Log under its name', async () => {
    const { res, person } = await walkIn('Male', { testIds: [tvs.id], sexLimitReason: REASON });
    expect(res.status(), await res.text()).toBe(201);
    const { entries } = (await (await ctx.get(`${API}/admin/activity?limit=50`, { headers: auth(admin) })).json()).data;
    const line = entries.find((e) => e.action === 'visit_test.sex_limit_overridden' && e.description.includes(person.lastName));
    expect(line, 'the override is logged').toBeTruthy();
    expect(line.description).toContain(REASON);
  });

  test('a package is never taken in part, and no reason overrides it', async () => {
    const plain = await walkIn('Male', { packageIds: [packageE.id] });
    expect(plain.res.status()).toBe(409);
    const body = await plain.res.json();
    expect(body.message).toMatch(/Package E includes Trans-vaginal \(TVS\).+taken whole or not at all/);
    expect(body.details.sexLimitedPackages[0]).toMatchObject({ packageId: packageE.id, sexLimit: 'Female' });
    expect(body.details.reasonRequired).toBeUndefined();

    const withReason = await walkIn('Male', { packageIds: [packageE.id], sexLimitReason: REASON });
    expect(withReason.res.status()).toBe(409);
  });

  test('the same package goes ahead for the patients it is for', async () => {
    const { res } = await walkIn('Female', { packageIds: [packageE.id] });
    expect(res.status(), await res.text()).toBe(201);
  });

  test('Edit Tests asks too: Scrotum on a female patient\'s visit', async () => {
    const { res } = await walkIn('Female', { testIds: [cbc.id] });
    const visitId = (await res.json()).data.visit.id;
    const add = await ctx.post(`${API}/tests/visit-tests`, { headers: auth(reception), data: { patientVisitId: visitId, testIds: [scrotum.id] } });
    expect(add.status()).toBe(409);
    expect((await add.json()).details.reasonRequired).toBe(true);
    const withReason = await ctx.post(`${API}/tests/visit-tests`, {
      headers: auth(reception), data: { patientVisitId: visitId, testIds: [scrotum.id], sexLimitReason: REASON },
    });
    expect(withReason.status(), await withReason.text()).toBe(201);
  });

  test('a package holding a Female-only and a Male-only test cannot be saved', async () => {
    const res = await ctx.post(`${API}/packages`, {
      headers: auth(admin),
      data: { code: `E2E${Date.now() % 100000}`, name: 'E2E Mixed package', price: 900, testIds: [tvs.id, scrotum.id] },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).message).toMatch(/nobody could book it/);
  });

  test('a package\'s own limit [1.185.0]: refused for the other sex, never mixed, and cleared by sending it empty', async () => {
    const urinalysis = (await (await ctx.get(`${API}/tests`)).json()).data.tests.find((t) => t.name === 'Urinalysis');
    const created = await ctx.post(`${API}/packages`, {
      headers: auth(admin),
      data: { code: `E2E${Date.now() % 100000}`, name: 'E2E Well woman package', price: 250, testIds: [cbc.id, urinalysis.id], sexLimit: 'Female' },
    });
    expect(created.status(), await created.text()).toBe(201);
    const pkg = (await created.json()).data.package;
    try {
      const listed = (await (await ctx.get(`${API}/packages`)).json()).data.packages.find((p) => p.id === pkg.id);
      expect(listed).toMatchObject({ sexLimit: 'Female', ownSexLimit: 'Female' });

      const refused = await walkIn('Male', { packageIds: [pkg.id], sexLimitReason: REASON });
      expect(refused.res.status()).toBe(409);
      expect((await refused.res.json()).message).toMatch(/E2E Well woman package is for female patients only/);

      const mixed = await ctx.patch(`${API}/packages/${pkg.id}`, { headers: auth(admin), data: { testIds: [cbc.id, scrotum.id] } });
      expect(mixed.status()).toBe(400);
      expect((await mixed.json()).message).toMatch(/itself \(female patients only\)/);

      const cleared = await ctx.patch(`${API}/packages/${pkg.id}`, { headers: auth(admin), data: { sexLimit: '' } });
      expect(cleared.status(), await cleared.text()).toBe(200);
      expect((await walkIn('Male', { packageIds: [pkg.id] })).res.status()).toBe(201);
    } finally {
      await ctx.patch(`${API}/packages/${pkg.id}`, { headers: auth(admin), data: { isActive: false } });
    }
  });

  test('a limit that would leave a package nobody could book is refused, naming the package', async () => {
    const res = await ctx.put(`${API}/tests/${cbc.id}`, {
      headers: auth(admin),
      data: { categoryId: cbc.category_id, name: cbc.name, price: Number(cbc.price), sexLimit: 'Male' },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).message).toMatch(/^Package [A-E]:/); // [1.202.0] every package is Female now, so the first refused is any of them
  });

  test('a save that leaves the limit out keeps it; sending it empty would clear it', async () => {
    // The status toggle sends no sexLimit: the TVS limit must survive it (testService.updateTest).
    const res = await ctx.put(`${API}/tests/${tvs.id}`, {
      headers: auth(admin),
      data: { categoryId: tvs.category_id, name: tvs.name, price: Number(tvs.price), isActive: true },
    });
    expect(res.status(), await res.text()).toBe(200);
    expect((await res.json()).data.test.sex_limit).toBe('Female');
  });
});

test.describe('the patient', () => {
  let client;
  let maleProfile;
  let account;

  test.beforeAll(async () => {
    const person = fixturePerson();
    account = { email: fixtureEmail(person), password: PASSWORD };
    client = (await registerClient(ctx, { ...person, ...account })).token;
    const created = await postProfile(ctx,`${API}/patients`, {
      headers: auth(client),
      data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1990-07-21', sex: 'Male' },
    });
    expect(created.status(), await created.text()).toBe(201);
    maleProfile = (await created.json()).data.patient;
  });

  test('is refused at booking, at the same-slot merge and at their own add, with no reason to give', async () => {
    const date = await dayWithNoBooking(ctx, client, 220);
    const slots = (await (await ctx.get(`${API}/appointments/availability?date=${date}`, { headers: auth(client) })).json()).data.slots;
    const time = slots.find((s) => s.available).time;
    // Multipart, as the portal sends it. Self-pay, so the doctor's request is optional.
    const book = (testIds, extra = {}) => ctx.post(`${API}/appointments`, {
      headers: auth(client),
      multipart: appointmentForm({ patientId: maleProfile.id, scheduledDate: date, scheduledTime: time, testIds, ...extra }, { doctorRequest: false }),
    });

    const refused = await book([tvs.id], { sexLimitReason: REASON });
    expect(refused.status()).toBe(409);
    const body = await refused.json();
    expect(body.message).toMatch(/front desk can correct it/);
    expect(body.details.reasonRequired).toBe(false);

    const ok = await book([cbc.id]);
    expect(ok.status(), await ok.text()).toBe(201);
    const appointment = (await ok.json()).data.appointment;
    bookingsToRemove.push(appointment.id);

    const merged = await book([tvs.id]);
    expect(merged.status(), 'a re-sent booking adding TVS is the same refusal').toBe(409);

    const own = await ctx.post(`${API}/tests/visit-tests`, {
      headers: auth(client), data: { patientVisitId: appointment.patient_visit_id, testIds: [tvs.id], sexLimitReason: REASON },
    });
    expect(own.status()).toBe(409);
  });

  test('the booking picker shuts the test and the package, and says why', async ({ page }) => {
    await signIn(page, account.email, account.password);
    const dialog = await openBooking(page);
    await dialog.locator('button[aria-expanded]').filter({ hasText: /^Ultrasound/i }).click();
    const row = dialog.locator('label[data-sex-limit="Female"]').filter({ hasText: 'Trans-vaginal (TVS)' });
    await expect(row.locator('input[type="checkbox"]')).toBeDisabled();
    await expect(row.getByTestId('picker-sex-limit')).toHaveText('For female patients');
    const pkg = dialog.locator('[data-testid="picker-package"][data-package-code="E"]');
    await expect(pkg.locator('input[type="checkbox"]')).toBeDisabled();
    await expect(pkg.getByTestId('package-sex-limit')).toContainText('taken whole');
  });
});

test('the desk registers a walk-in with a test for the other sex, giving the reason', async ({ page }) => {
  test.setTimeout(90000);
  await signIn(page, 'receptionist@enlogada.com', PASSWORD);
  await page.getByRole('button', { name: 'Desk', exact: true }).first().click({ timeout: 20000 });
  await page.getByRole('button', { name: 'Register Walk-In', exact: true }).click();
  const panel = page.getByRole('dialog');
  const person = fixturePerson();
  await panel.getByPlaceholder('Juan', { exact: true }).fill(person.firstName);
  await panel.getByPlaceholder('Dela Cruz', { exact: true }).fill(person.lastName);
  await panel.locator('input[type="date"]:visible').first().fill('1979-11-02');
  await panel.getByRole('combobox').filter({ hasText: /patient type/i }).first().click();
  await page.getByRole('option', { name: 'Self Pay', exact: true }).click();
  // The form starts at Male. Package E is shut for him; TVS stays open, marked.
  await expect(panel.locator('[data-testid="picker-package"][data-package-code="E"] input[type="checkbox"]')).toBeDisabled();
  await panel.locator('button[aria-expanded]').filter({ hasText: /^Ultrasound/i }).click();
  const row = panel.locator('label[data-sex-limit="Female"]').filter({ hasText: 'Trans-vaginal (TVS)' });
  await expect(row.getByTestId('picker-sex-limit')).toContainText('needs a reason');
  await row.locator('input[type="checkbox"]').check();
  await panel.getByRole('button', { name: 'Register Walk-In & Issue Queue Ticket' }).click();

  const prompt = panel.getByTestId('sex-limit-prompt');
  await expect(prompt).toContainText('is for female patients only');
  const go = prompt.getByRole('button', { name: 'Add with this reason' });
  await expect(go).toBeDisabled();
  await prompt.getByLabel('Reason').fill(REASON);
  await go.click();
  await expect(panel.getByText(/Queue ticket: /i)).toBeVisible({ timeout: 20000 });

  const found = (await (await ctx.get(`${API}/patients/search?q=${encodeURIComponent(person.lastName)}`, { headers: auth(reception) })).json()).data.patients;
  const visits = (await (await ctx.get(`${API}/visits/patient/${found[0].id}`, { headers: auth(reception) })).json()).data.visits;
  visitsToRemove.push(visits[0].id);
});

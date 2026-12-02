// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { payAndReleaseWalkIn } from './helpers/ticketRelease.js';
import { reportPart } from './helpers/reportFile.js';
import { appointmentForm, dayWithNoBooking, removeUnpaid } from './helpers/booking.js';
import { patientTypeId } from './helpers/patients.js';
import { signIn } from './helpers/auth.js';
import { openPortalTab } from './helpers/portal.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * A result given at the clinic only. [1.188.0]
 *
 * HIV Screening (RA 11166): never served to a patient account and never emailed; the portal says it
 * is given at the clinic. For a patient under 18 it is booked at the desk only, and since every
 * package holds it, no package can be booked online for a child.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const childBirthdate = () => { const d = new Date(); d.setFullYear(d.getFullYear() - 10); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

let ctx;
let reception;
let cashier;
let lab;
let hiv;
let cbc;
let account; // { email, token }
let adult;   // the account's own profile
let released; // { visitTestId }
const toRemove = [];

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

test.beforeAll(async () => {
  ctx = await request.newContext();
  reception = await login('receptionist@enlogada.com');
  cashier = await login('cashier@enlogada.com');
  lab = await login('lab@enlogada.com');
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  hiv = tests.find((t) => t.name === 'HIV Screening');
  cbc = tests.find((t) => t.name === 'Complete Blood Count (CBC)');

  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  account = { email, token };
  const own = await postProfile(ctx,`${API}/patients`, {
    headers: auth(token), data: { firstName: person.firstName, lastName: person.lastName, birthdate: '1991-05-05', sex: 'Female', thisIsMe: true },
  });
  expect(own.status(), await own.text()).toBe(201);
  adult = (await own.json()).data.patient;

  // The desk sees her for HIV Screening; it is paid and the lab releases it.
  const visit = await ctx.post(`${API}/visits`, { headers: auth(reception), data: { patientId: adult.id, visitType: 'Walk in', testIds: [hiv.id] } });
  expect(visit.status(), await visit.text()).toBe(201);
  const visitId = (await visit.json()).data.visit.id;
  await payAndReleaseWalkIn(ctx, API, visitId, cashier);
  const [vt] = (await (await ctx.get(`${API}/tests/visit-tests/${visitId}`, { headers: auth(reception) })).json()).data.visitTests;
  const saved = await ctx.post(`${API}/results/${vt.id}`, { headers: auth(lab), multipart: { file: reportPart('hiv') } });
  expect(saved.status(), await saved.text()).toBe(201);
  const rel = await ctx.post(`${API}/results/${vt.id}/release`, { headers: auth(lab) });
  expect(rel.status(), await rel.text()).toBe(200);
  released = { visitTestId: vt.id, release: (await rel.json()).data.result };
});

test.afterAll(async () => {
  for (const id of toRemove) removeUnpaid(id);
  await ctx.dispose();
});

test('the catalogue marks HIV Screening as given at the clinic only', () => {
  expect(hiv.release_in_person_only).toBe(true);
  expect(cbc.release_in_person_only).toBe(false);
});

test('release offers no email, and an email is refused', async () => {
  expect(released.release).toMatchObject({ clinicOnly: true, patientEmail: null });
  const sent = await ctx.post(`${API}/results/${released.visitTestId}/email`, { headers: auth(lab) });
  expect(sent.status()).toBe(409);
  expect((await sent.json()).message).toMatch(/given at the clinic, in person/);
});

test('the patient account never gets the file, and the history says why', async () => {
  const file = await ctx.get(`${API}/results/${released.visitTestId}/file`, { headers: auth(account.token) });
  expect(file.status()).toBe(409);
  expect((await file.json()).details).toMatchObject({ clinicOnly: true });
  const history = (await (await ctx.get(`${API}/results/history/${adult.id}`, { headers: auth(account.token) })).json()).data.results;
  expect(history.find((r) => r.visit_test_id === released.visitTestId)).toMatchObject({ release_in_person_only: true });
  // Staff still read it, to hand it over.
  expect((await ctx.get(`${API}/results/${released.visitTestId}/file`, { headers: auth(lab) })).status()).toBe(200);
});

test('the portal says the result is given at the clinic, with nothing to open', async ({ page }) => {
  await signIn(page, account.email, PASSWORD);
  await openPortalTab(page, 'results');
  const row = page.getByTestId('result-clinic-only').first();
  await expect(row).toContainText('given at the clinic, in person');
});

test('for a child it is booked at the desk: refused online, alone or in any package', async () => {
  const child = await postProfile(ctx,`${API}/patients`, {
    headers: auth(account.token), data: { firstName: 'Mika', lastName: adult.last_name, birthdate: childBirthdate(), sex: 'Female' }, // [1.202.0] every package is for female patients now
  });
  expect(child.status(), await child.text()).toBe(201);
  const kid = (await child.json()).data.patient;

  const date = await dayWithNoBooking(ctx, account.token, 230);
  const slots = (await (await ctx.get(`${API}/appointments/availability?date=${date}`, { headers: auth(account.token) })).json()).data.slots;
  const time = slots.find((s) => s.available).time;
  const book = (body) => ctx.post(`${API}/appointments`, {
    headers: auth(account.token), multipart: appointmentForm({ patientId: kid.id, scheduledDate: date, scheduledTime: time, ...body }, { doctorRequest: false }),
  });

  const alone = await book({ testIds: [hiv.id] });
  expect(alone.status()).toBe(409);
  expect((await alone.json()).message).toMatch(/booked at the clinic's front desk/);

  const packages = (await (await ctx.get(`${API}/packages`)).json()).data.packages;
  const inPackage = await book({ packageIds: [packages.find((p) => p.sexLimit !== 'Male').id] });
  expect(inPackage.status()).toBe(409);
  const refusal = await inPackage.json();
  expect(refusal.details.clinicOnlyPackages).toBeTruthy();
  // It says why, and where it can be booked instead.
  expect(refusal.message).toMatch(/HIV Screening, whose result is given at the clinic/);
  expect(refusal.message).toMatch(/booked at the clinic's front desk, not online/);

  // Other tests are fine; the desk may add HIV Screening.
  const ok = await book({ testIds: [cbc.id] });
  expect(ok.status(), await ok.text()).toBe(201);
  toRemove.push((await ok.json()).data.appointment.id);
  const desk = await ctx.post(`${API}/visits`, {
    headers: auth(reception), data: { patientId: kid.id, visitType: 'Walk in', testIds: [hiv.id] },
  });
  expect(desk.status(), await desk.text()).toBe(201);
  removeUnpaid((await desk.json()).data.visit.id, { visit: true });
});

test('a walk-in record with no account is untouched by any of this', async () => {
  const person = fixturePerson();
  const res = await ctx.post(`${API}/visits`, {
    headers: auth(reception),
    data: {
      visitType: 'Walk in', testIds: [hiv.id],
      patient: { ...person, birthdate: childBirthdate(), sex: 'Female', contactNumber: FIXTURE_CONTACT, patientTypeId: await patientTypeId(ctx, API, reception, 'Self Pay') },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  removeUnpaid((await res.json()).data.visit.id, { visit: true });
});

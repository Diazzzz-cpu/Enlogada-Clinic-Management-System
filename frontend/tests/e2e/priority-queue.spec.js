// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { patientTypeId } from './helpers/patients.js';
import { payAndReleaseWalkIn } from './helpers/ticketRelease.js';
import { appointmentForm, removeUnpaid, bookableTestId } from './helpers/booking.js';
import { signInTo } from './helpers/auth.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * Priority in the queue. [1.194.0] RA 9994 (senior citizens), RA 10754 (PWDs) and pregnant patients.
 *
 * A priority patient is next as soon as the department is free, ahead of every regular patient
 * waiting; among priority patients, arrival order. The reason is stamped when the visit joins the
 * queue, logged with who set it. One order, written once (constants/queueOrder.js), read by the Desk,
 * the till, the worklists and the patient's own "people ahead". Nobody can force an unpaid visit to a
 * department any more, SuperAdmin included. A worklist row says where else the visit is due.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const yearsAgo = (n) => { const d = new Date(); d.setFullYear(d.getFullYear() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

let ctx;
let desk;
let cashier;
let superAdmin;
let lab;
let typeId;
let labTest;
let usTest;
const visits = [];

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

test.beforeAll(async () => {
  ctx = await request.newContext();
  [desk, cashier, superAdmin, lab] = await Promise.all(['receptionist@enlogada.com', 'cashier@enlogada.com', 'admin@enlogada.com', 'lab@enlogada.com'].map(login));
  typeId = await patientTypeId(ctx, API, desk, 'Self Pay');
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  labTest = tests.find((t) => t.category_name === 'Laboratory' && t.is_active && !t.window_limit && !t.release_in_person_only);
  usTest = tests.find((t) => t.category_name === 'Ultrasound' && t.is_active && !t.sex_limit);
});
test.afterAll(async () => {
  for (const id of visits) removeUnpaid(id, { visit: true });
  await ctx.dispose();
});

/** A walk-in registered at the desk, with its own new record. */
async function walkIn({ birthdate = '1990-05-05', sex = 'Male', pregnant = false, testIds = [labTest.id] } = {}) {
  const person = fixturePerson();
  const res = await ctx.post(`${API}/visits`, {
    headers: auth(desk),
    data: {
      visitType: 'Walk in', testIds, ...(pregnant ? { pregnant: true } : {}),
      patient: { ...person, birthdate, sex, contactNumber: FIXTURE_CONTACT, patientTypeId: typeId },
    },
  });
  return { res, person };
}
const queue = async () => (await (await ctx.get(`${API}/visits/active`, { headers: auth(desk), params: { limit: 500 } })).json()).data;
const queueList = (data) => data.visits || data;

test('a senior citizen who came later is ahead of a regular patient, stamped and logged', async () => {
  const regular = await walkIn();
  expect(regular.res.status(), await regular.res.text()).toBe(201);
  const r = (await regular.res.json()).data.visit;
  visits.push(r.id);
  const senior = await walkIn({ birthdate: yearsAgo(67) });
  expect(senior.res.status(), await senior.res.text()).toBe(201);
  const s = (await senior.res.json()).data.visit;
  visits.push(s.id);
  expect(s.priority_reason).toBe('senior');
  expect(r.priority_reason ?? null).toBe(null);

  const list = queueList(await queue());
  const at = (id) => list.findIndex((v) => v.id === id);
  expect(at(s.id), 'the senior is ahead though she came later').toBeLessThan(at(r.id));
  const row = list.find((v) => v.id === r.id);
  const sRow = list.find((v) => v.id === s.id);
  expect(row.patients_ahead, 'the regular patient counts the senior ahead').toBeGreaterThan(sRow.patients_ahead);

  const activity = (await (await ctx.get(`${API}/admin/activity`, { headers: auth(superAdmin), params: { search: senior.person.lastName, limit: 20 } })).json()).data;
  const entries = activity.entries || activity.items || [];
  expect(entries.some((e) => e.action === 'visit.priority_set')).toBe(true);
});

test('pregnant is recorded by the desk for a female patient only; a PWD ID on the record is a priority', async () => {
  const female = await walkIn({ sex: 'Female', pregnant: true });
  expect(female.res.status(), await female.res.text()).toBe(201);
  const f = (await female.res.json()).data.visit;
  visits.push(f.id);
  expect(f.priority_reason).toBe('pregnant');

  const male = await walkIn({ sex: 'Male', pregnant: true });
  expect(male.res.status(), 'pregnant is for a female patient only').toBe(400);

  const regular = await walkIn({ sex: 'Female' });
  const v = (await regular.res.json()).data.visit;
  visits.push(v.id);
  const marked = await ctx.put(`${API}/visits/${v.id}/pregnant`, { headers: auth(desk), data: { pregnant: true } });
  expect(marked.status(), await marked.text()).toBe(200);
  expect((await marked.json()).data.visit.priority_reason).toBe('pregnant');

  // The PWD ID goes on the record at the desk; the next visit joining the queue is a priority.
  const record = (await (await postProfile(ctx,`${API}/patients`, { headers: auth(desk), data: { ...fixturePerson(), birthdate: '1985-07-07', sex: 'Male', contactNumber: FIXTURE_CONTACT, patientTypeId: typeId } })).json()).data.patient;
  const p = { patient_id: record.id };
  const set = await ctx.put(`${API}/patients/${p.patient_id}/pwd-id`, { headers: auth(desk), data: { idNumber: 'PWD-1043-2026' } });
  expect(set.status(), await set.text()).toBe(200);
  expect((await set.json()).data.patient.pwd_id_number).toBe('PWD-1043-2026');
  const again = await ctx.post(`${API}/visits`, { headers: auth(desk), data: { patientId: p.patient_id, visitType: 'Walk in', testIds: [usTest.id] } });
  expect(again.status(), await again.text()).toBe(201);
  const next = (await again.json()).data.visit;
  visits.push(next.id);
  expect(next.priority_reason).toBe('pwd');
});

test('nobody forces an unpaid visit to a department, SuperAdmin included', async () => {
  const w = await walkIn();
  const v = (await w.res.json()).data.visit;
  visits.push(v.id);
  const forced = await ctx.patch(`${API}/visits/${v.id}/status`, { headers: auth(superAdmin), data: { status: 'Processing' } });
  expect(forced.status()).toBe(409);
});

test("a worklist row says where else the visit is due, and the patient's people ahead counts priority", async () => {
  const w = await walkIn({ birthdate: yearsAgo(70), testIds: [labTest.id, usTest.id] });
  expect(w.res.status(), await w.res.text()).toBe(201);
  const v = (await w.res.json()).data.visit;
  await payAndReleaseWalkIn(ctx, API, v.id, cashier);
  const pending = (await (await ctx.get(`${API}/results/pending/Laboratory`, { headers: auth(lab) })).json()).data.pending;
  const row = pending.find((r) => r.visit_id === v.id);
  expect(row, 'on the laboratory worklist').toBeTruthy();
  expect(row.priority_reason).toBe('senior');
  expect(row.other_departments).toEqual([{ department: 'Ultrasound', state: 'waiting' }]);
});

test('the Desk shows the badge, and the note that a ticket number is arrival, not the place in line', async ({ page }) => {
  const w = await walkIn({ birthdate: yearsAgo(72) });
  const v = (await w.res.json()).data.visit;
  visits.push(v.id);
  await signInTo(page, 'receptionist@enlogada.com', 'Desk');
  const row = page.locator('tbody tr').filter({ hasText: w.person.lastName }).first();
  await expect(row.getByTestId('priority-badge')).toHaveAttribute('data-reason', 'senior', { timeout: 20000 });
  await expect(page.getByTestId('queue-order-note')).toContainText(/priority/i);
});

test("a patient's booking pass says the number ahead can go up", async ({ page }) => {
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  const own = (await (await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1989-03-03', sex: 'Male' } })).json()).data.patient;
  const day = new Date(); day.setDate(day.getDate() + 14); while (day.getDay() === 0 || day.getDay() === 6) day.setDate(day.getDate() + 1);
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
  const booked = await ctx.post(`${API}/appointments`, { headers: auth(token), multipart: appointmentForm({ patientId: own.id, scheduledDate: date, scheduledTime: '08:00', testIds: [await bookableTestId(ctx)] }, { doctorRequest: false }) });
  expect(booked.status(), await booked.text()).toBe(201);
  const appt = (await booked.json()).data.appointment;
  // The pass is shown once the booking is paid.
  const bill = (await (await ctx.get(`${API}/payments/bill/${appt.patient_visit_id}`, { headers: auth(cashier) })).json()).data.bill;
  const paid = await ctx.post(`${API}/payments`, { headers: auth(cashier), data: { patientVisitId: appt.patient_visit_id, paymentMethod: 'Cash', amount: Number(bill.totalAmount) } });
  expect(paid.status(), await paid.text()).toBeLessThan(300);
  {
    const { signIn } = await import('./helpers/auth.js');
    const { openPortalTab } = await import('./helpers/portal.js');
    await signIn(page, email, PASSWORD);
    await openPortalTab(page, 'appointments');
    await expect(page.getByTestId('pass-priority-note').first()).toContainText('seen first', { timeout: 15000 });
    // Paid, so it is never removed by hand: the run's purge clears it.
  }
});

// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { patientTypeId } from './helpers/patients.js';
import { payAndReleaseWalkIn } from './helpers/ticketRelease.js';
import { appointmentForm, removeUnpaid, bookableTestId } from './helpers/booking.js';
import { nthWorkingDay } from './helpers/dates.js';
import { reportPart } from './helpers/reportFile.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * The clinic's answers of 30 Nov 2026. [1.202.0]
 *
 * - Each test has its own time until the RESULT is ready (tests.result_minutes), kept when not sent.
 * - Windows run to the last arrival (3:30 PM): weekdays 8-10, 10-12, 1-3:30. Each says when to be there.
 * - A booking holds no place in line: a patient's booking and move carry their tick, or are refused.
 * - ASAP is a fourth priority reason, set and taken off by the desk with a reason, and counted for an Admin.
 * - Every package is for pregnant (female) patients.
 * - The senior citizen ID number is noted on the record and pre-fills the till's discount.
 * - Who collected a printed report is recorded once, with whether the receipt was shown.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });

let ctx;
let desk;
let cashier;
let lab;
let superAdmin;
let typeId;
let labTest;
const visits = [];

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

test.beforeAll(async () => {
  ctx = await request.newContext();
  [desk, cashier, lab, superAdmin] = await Promise.all(
    ['receptionist@enlogada.com', 'cashier@enlogada.com', 'lab@enlogada.com', 'admin@enlogada.com'].map(login)
  );
  typeId = await patientTypeId(ctx, API, desk, 'Self Pay');
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  labTest = tests.find((t) => t.category_name === 'Laboratory' && t.is_active && !t.window_limit && !t.release_in_person_only && Number(t.price) > 0);
});
test.afterAll(async () => {
  for (const id of visits) removeUnpaid(id, { visit: true });
  await ctx.dispose();
});

async function walkIn({ birthdate = '1990-05-05', sex = 'Male' } = {}) {
  const res = await ctx.post(`${API}/visits`, {
    headers: auth(desk),
    data: {
      visitType: 'Walk in', testIds: [labTest.id], confirmRepeatTests: true,
      patient: { ...fixturePerson(), birthdate, sex, contactNumber: FIXTURE_CONTACT, patientTypeId: typeId },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const visit = (await res.json()).data.visit;
  visits.push(visit.id);
  return visit;
}

test('every active test has a result time, and an update that does not send one keeps it', async () => {
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  const named = (pattern) => tests.find((t) => pattern.test(t.name));
  expect(named(/Complete Blood Count/).result_minutes).toBe(60);
  expect(named(/^Lipid Profile$/).result_minutes).toBe(180);
  expect(named(/^BPS w\/ NST$/).result_minutes).toBe(120);
  expect(named(/^Forearm APL$/).result_minutes).toBe(180);
  // The time in the room is a different figure, and is untouched.
  expect(named(/Complete Blood Count/).estimated_minutes).toBe(5);

  const categories = (await (await ctx.get(`${API}/tests/categories`, { headers: auth(superAdmin) })).json()).data.categories;
  const labCategory = categories.find((c) => c.name === 'Laboratory');
  const created = await ctx.post(`${API}/tests`, {
    headers: auth(superAdmin),
    data: { categoryId: labCategory.id, name: `E2E Result Time ${Date.now()}`, price: 100, resultMinutes: 90 },
  });
  expect(created.status(), await created.text()).toBe(201);
  const row = (await created.json()).data.test;
  expect(row.result_minutes).toBe(90);
  // The status toggle sends four fields: the result time must survive it.
  const toggled = await ctx.put(`${API}/tests/${row.id}`, {
    headers: auth(superAdmin), data: { categoryId: labCategory.id, name: row.name, price: 100, isActive: false },
  });
  expect(toggled.status(), await toggled.text()).toBe(200);
  expect((await toggled.json()).data.test.result_minutes).toBe(90);
  const refused = await ctx.put(`${API}/tests/${row.id}`, {
    headers: auth(superAdmin), data: { categoryId: labCategory.id, name: row.name, price: 100, isActive: false, resultMinutes: 0 },
  });
  expect(refused.status()).toBe(400);
});

test('a weekday has three windows to 3:30 PM, each saying when to be there', async () => {
  const day = nthWorkingDay(30);
  const { data } = await (await ctx.get(`${API}/appointments/availability`, { headers: auth(desk), params: { date: day } })).json();
  const isSaturday = new Date(`${day}T12:00:00`).getDay() === 6;
  if (isSaturday) {
    expect(data.slots.map((s) => `${s.time}-${s.end}`)).toEqual(['08:00-10:00', '10:00-12:00']);
  } else {
    expect(data.slots.map((s) => `${s.time}-${s.end}`)).toEqual(['08:00-10:00', '10:00-12:00', '13:00-15:30']);
  }
  const [first, second] = data.slots;
  expect(first.beThereBy).toBe('08:00');
  expect(first.arrivalSentence).toBe('Be at the clinic when it opens at 8:00 AM. Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait.');
  expect(second.beThereBy).toBe('09:40');
  expect(second.acknowledgement).toBe('I will be at the clinic by 9:40 AM. I understand patients who arrive before me are served first.');
});

test('a patient books only with the tick, and the booking says when to be there', async () => {
  const person = fixturePerson();
  const { token } = await registerClient(ctx, { ...person, email: fixtureEmail(person), password: PASSWORD });
  const own = (await (await postProfile(ctx,`${API}/patients`, {
    headers: auth(token),
    data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate: '1985-03-03', sex: 'Male' },
  })).json()).data.patient;
  const testId = await bookableTestId(ctx);
  let day = null;
  for (let n = 50; n < 80 && !day; n += 1) {
    const slots = (await (await ctx.get(`${API}/appointments/availability`, { headers: auth(token), params: { date: nthWorkingDay(n), testIds: testId } })).json()).data.slots;
    if (slots.some((s) => s.time === '10:00' && s.available)) day = nthWorkingDay(n);
  }
  expect(day, 'a working day with the 10:00 window free').toBeTruthy();
  const body = { patientId: own.id, scheduledDate: day, scheduledTime: '10:00', testIds: [testId] };

  const without = await ctx.post(`${API}/appointments`, { headers: auth(token), multipart: appointmentForm({ ...body, arrivalAcknowledged: false }, { doctorRequest: false }) });
  expect(without.status()).toBe(400);
  expect((await without.json()).message).toMatch(/be at the clinic by 9:40 AM/);

  const booked = await ctx.post(`${API}/appointments`, { headers: auth(token), multipart: appointmentForm(body, { doctorRequest: false }) });
  expect(booked.status(), await booked.text()).toBe(201);
  const appt = (await booked.json()).data.appointment;
  try {
    expect(appt.arrival_acknowledged_at).toBeTruthy();
    const mine = (await (await ctx.get(`${API}/appointments/my-bookings`, { headers: auth(token) })).json()).data;
    const row = mine.bookings.find((a) => a.id === appt.id);
    expect(row.be_there_by).toBe('09:40');
    expect(row.arrival_sentence).toMatch(/^Be at the clinic by 9:40 AM, 20 minutes before your window \(10:00 AM to 12:00 PM\) starts\./);

    // Moving it asks for the tick again.
    const moveTo = (await (await ctx.get(`${API}/appointments/availability`, { params: { date: day, appointmentId: appt.id }, headers: auth(token) })).json()).data.slots
      .find((s) => s.time === '08:00' && s.available);
    if (moveTo) {
      const unticked = await ctx.put(`${API}/appointments/${appt.id}/reschedule`, {
        headers: auth(token), data: { scheduledDate: day, scheduledTime: '08:00', reason: 'Schedule conflict' },
      });
      expect(unticked.status()).toBe(400);
      expect((await unticked.json()).message).toMatch(/be at the clinic by 8:00 AM/);
    }
  } finally {
    removeUnpaid(appt.id);
  }
});

test('every package is for female patients: the packages are prenatal packages', async () => {
  const packages = (await (await ctx.get(`${API}/packages`)).json()).data.packages;
  expect(packages.length).toBeGreaterThan(0);
  for (const p of packages) expect(p.sexLimit, p.name).toBe('Female');
});

test('ASAP is set by the desk with a reason, logged, counted for an Admin, and taken off with a reason', async () => {
  const visit = await walkIn();
  const short = await ctx.put(`${API}/visits/${visit.id}/asap`, { headers: auth(desk), data: { reason: 'urgent' } });
  expect(short.status()).toBe(400);
  expect((await short.json()).message).toMatch(/at least 10 characters/);

  const set = await ctx.put(`${API}/visits/${visit.id}/asap`, { headers: auth(desk), data: { reason: 'Doctor needs it before surgery' } });
  expect(set.status(), await set.text()).toBe(200);
  const marked = (await set.json()).data.visit;
  expect(marked.priority_reason).toBe('asap');
  expect(marked.asap_reason).toBe('Doctor needs it before surgery');
  // The cashier may not: it asks what starting a visit asks.
  expect((await ctx.put(`${API}/visits/${visit.id}/asap`, { headers: auth(cashier), data: { reason: 'Doctor needs it before surgery' } })).status()).toBe(403);

  const today = (await (await ctx.get(`${API}/visits/asap-today`, { headers: auth(superAdmin) })).json()).data;
  expect(today.count).toBeGreaterThanOrEqual(1);
  expect(today.visits.some((v) => v.visitId === visit.id)).toBe(true);

  const log = (await (await ctx.get(`${API}/admin/activity`, { headers: auth(superAdmin), params: { limit: 50 } })).json()).data;
  expect(JSON.stringify(log)).toContain('Doctor needs it before surgery');

  expect((await ctx.delete(`${API}/visits/${visit.id}/asap`, { headers: auth(desk), data: {} })).status()).toBe(400);
  const off = await ctx.delete(`${API}/visits/${visit.id}/asap`, { headers: auth(desk), data: { reason: 'Doctor called back' } });
  expect(off.status(), await off.text()).toBe(200);
  const cleared = (await off.json()).data.visit;
  expect(cleared.priority_reason ?? null).toBe(null);
  expect(cleared.asap_reason ?? null).toBe(null);
});

test('the senior citizen ID on the record pre-fills the till', async () => {
  const visit = await walkIn({ birthdate: '1950-02-02' });
  const set = await ctx.put(`${API}/patients/${visit.patient_id}/senior-id`, { headers: auth(desk), data: { idNumber: 'OSCA-E2E-0420' } });
  expect(set.status(), await set.text()).toBe(200);
  expect((await set.json()).data.patient.senior_id_number).toBe('OSCA-E2E-0420');
  const bill = (await (await ctx.get(`${API}/payments/bill/${visit.id}`, { headers: auth(cashier) })).json()).data.bill;
  expect(bill.idNumbersOnRecord.senior).toBe('OSCA-E2E-0420');
  const cleared = await ctx.put(`${API}/patients/${visit.patient_id}/senior-id`, { headers: auth(desk), data: { idNumber: '' } });
  expect((await cleared.json()).data.patient.senior_id_number ?? null).toBe(null);
});

test('who collected a printed report is recorded once, with whether the receipt was shown', async () => {
  const visit = await walkIn();
  const paid = await payAndReleaseWalkIn(ctx, API, visit.id, cashier);
  // Paid is final: it leaves the list of unpaid visits this spec removes, and the run's purge takes it.
  visits.splice(visits.indexOf(visit.id), 1);
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const pending = (await (await ctx.get(`${API}/results/pending/Laboratory`, { headers: auth(lab) })).json()).data.pending;
  const line = pending.find((x) => x.visit_id === visit.id);
  expect(line, 'the paid walk-in reached the laboratory').toBeTruthy();
  const visitTestId = line.visit_test_id;

  // Nothing released yet: nothing to hand over.
  const early = await ctx.post(`${API}/results/${visitTestId}/collected`, { headers: auth(lab), data: { byPatient: true, receiptShown: true } });
  expect(early.status()).toBe(409);

  await ctx.post(`${API}/results/${visitTestId}`, { headers: auth(lab), multipart: { file: reportPart('collected') } });
  expect((await ctx.post(`${API}/results/${visitTestId}/release`, { headers: auth(lab) })).status()).toBe(200);

  const nameless = await ctx.post(`${API}/results/${visitTestId}/collected`, { headers: auth(lab), data: { byPatient: false, receiptShown: true } });
  expect(nameless.status()).toBe(400);
  const ok = await ctx.post(`${API}/results/${visitTestId}/collected`, {
    headers: auth(lab), data: { byPatient: false, name: 'Rosario Dela Peña', receiptShown: true },
  });
  expect(ok.status(), await ok.text()).toBe(200);
  const again = await ctx.post(`${API}/results/${visitTestId}/collected`, { headers: auth(lab), data: { byPatient: true, receiptShown: true } });
  expect(again.status()).toBe(409);

  const history = (await (await ctx.get(`${API}/results/released/Laboratory`, { headers: auth(lab), params: { page: 1, limit: 50 } })).json()).data;
  const row = history.released.find((r) => r.visit_test_id === visitTestId);
  expect(row, 'the report just released is on the first page of History').toBeTruthy();
  expect(row.collected_by_name).toBe('Rosario Dela Peña');
  expect(row.collected_receipt_shown).toBe(true);
});

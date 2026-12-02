// @ts-check
import { test, expect, request } from 'playwright/test';
import { API, CREDS, PNG, loginAs, billedVisit, submitProof, ensureMethod } from './helpers/payments.js';
import { registerClient } from './helpers/accounts.js';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { patientTypeId } from './helpers/patients.js';
import { appointmentForm, bookableTestId, removeUnpaid } from './helpers/booking.js';
import { nthWorkingDay } from './helpers/dates.js';
import { runScript } from './helpers/backendScript.js';
import { postProfile } from './helpers/patients.js';

/**
 * Short payments, top-ups, overpayments and the payment lock. [1.175.0]
 *
 * A patient who sent ₱1,350.00 of a ₱1,450.00 bill sends the missing ₱100.00 as a second transfer
 * and the two are counted together, on ONE receipt for the bill. One who sent too much is recorded
 * for the bill and handed the rest back. Between the two transfers the visit is payment-locked: it is
 * never removed, its bill does not move, and the till will not take the rest in cash.
 */

const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const peso = (n) => Number(n).toFixed(2);
const ref = (tag) => `${tag}${Date.now()}${Math.floor(Math.random() * 1e4)}`;

let ctx;
let cashier;
let reception;
let method;

test.beforeAll(async () => {
  ctx = await request.newContext();
  cashier = await loginAs(ctx, CREDS.cashier);
  reception = await loginAs(ctx, CREDS.receptionist);
  method = await ensureMethod(ctx, await loginAs(ctx, CREDS.superadmin));
});
test.afterAll(async () => ctx?.dispose());

const transfersOf = async (visitId) =>
  (await (await ctx.get(`${API}/payment-submissions/visit/${visitId}`, { headers: auth(cashier) })).json()).data.submissions;
const bill = async (visitId) =>
  (await (await ctx.get(`${API}/payments/bill/${visitId}`, { headers: auth(cashier) })).json()).data.bill;
const short = (id, amounts) => ctx.post(`${API}/payment-submissions/${id}/short`, { headers: auth(cashier), data: { amounts } });
const verify = (id, data) => ctx.post(`${API}/payment-submissions/${id}/verify`, { headers: auth(cashier), data });
const queue = async () => (await (await ctx.get(`${API}/payment-submissions/pending`, { headers: auth(cashier) })).json()).data;

test('short, then a top-up to the same account: ONE receipt for the bill, both references on it', async () => {
  const { visit, total } = await billedVisit(ctx, reception);
  const firstRef = ref('SHORTA');
  const first = await submitProof(ctx, reception, visit.id, { amount: total - 100, reference: firstRef, methodId: method.id });
  expect(first.status(), await first.text()).toBe(201);
  const firstId = (await first.json()).data.submission.id;

  // Verify is refused for less than the bill; Short says how much arrived.
  const refused = await verify(firstId, { amounts: { [firstId]: total - 100 } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).message).toMatch(/Mark it Short/);
  const marked = await short(firstId, { [firstId]: total - 100 });
  expect(marked.status(), await marked.text()).toBe(200);
  expect((await marked.json()).data).toMatchObject({ received: peso(total - 100), remaining: '100.00' });

  // Payment-locked: the bill says so, and the till will not take the rest in cash.
  expect((await bill(visit.id)).paymentLock).toMatchObject({ received: peso(total - 100), remaining: '100.00' });
  const till = await ctx.post(`${API}/payments`, {
    headers: auth(cashier), data: { patientVisitId: visit.id, paymentMethod: 'Cash', amount: total },
  });
  expect(till.status()).toBe(409);
  expect((await till.json()).message).toMatch(/Online Payments/);
  const owed = (await queue()).balanceOwed.find((b) => b.patient_visit_id === visit.id);
  expect(owed).toMatchObject({ received: peso(total - 100), remaining: '100.00' });

  // A top-up must carry its own reference, and goes to the first transfer's account whatever is sent.
  const same = await submitProof(ctx, reception, visit.id, { amount: 100, reference: firstRef, methodId: method.id });
  expect(same.status()).toBe(409);
  const topupRef = ref('SHORTB');
  const topup = await submitProof(ctx, reception, visit.id, { amount: 100, reference: topupRef, methodId: 999999 });
  expect(topup.status(), await topup.text()).toBe(201);
  const topupRow = (await topup.json()).data.submission;
  expect(topupRow.payment_method_id).toBe(method.id);
  expect(Number(topupRow.amount_claimed), 'defaults to what is still owed').toBe(100);

  // Reviewed together; Verify runs once, for the bill.
  const pending = (await queue()).submissions.find((s) => s.id === topupRow.id);
  expect(pending.transfers.map((t) => t.reference_number)).toEqual([firstRef, topupRef]);
  const done = await verify(topupRow.id, { amounts: { [topupRow.id]: 100 } });
  expect(done.status(), await done.text()).toBe(200);
  const { payment } = (await done.json()).data;
  expect(Number(payment.amount)).toBe(total);
  expect(payment.reference_number).toContain(firstRef);
  expect(payment.reference_number).toContain(topupRef);
  const rows = await transfersOf(visit.id);
  expect(rows.map((r) => r.status).sort()).toEqual(['Verified', 'Verified']);
  expect(new Set(rows.map((r) => r.payment_id))).toEqual(new Set([payment.id]));

  // The first transfer's reference stays used: it cannot pay for another visit.
  const other = await billedVisit(ctx, reception);
  const reused = await submitProof(ctx, reception, other.visit.id, { amount: other.total, reference: firstRef, methodId: method.id });
  expect(reused.status()).toBe(409);
  removeUnpaid(other.visit.id, { visit: true });
});

test('overpaid: the bill is recorded, the rest is owed back until a cashier marks it returned, once', async () => {
  const { visit, total } = await billedVisit(ctx, reception);
  const sent = await submitProof(ctx, reception, visit.id, { amount: total + 550, reference: ref('OVER'), methodId: method.id });
  const id = (await sent.json()).data.submission.id;

  const unticked = await verify(id, { amounts: { [id]: total + 550 } });
  expect(unticked.status(), 'the acknowledgement is required').toBe(409);
  const done = await verify(id, { amounts: { [id]: total + 550 }, overpaymentAcknowledged: true });
  expect(done.status(), await done.text()).toBe(200);
  const body = (await done.json()).data;
  expect(Number(body.payment.amount), 'only the bill is recorded').toBe(total);
  expect(body.toReturn).toBe('550.00');

  const owing = (await queue()).toReturn.find((r) => r.payment_id === body.payment.id);
  expect(owing).toMatchObject({ to_return: '550.00', receipt_number: body.payment.receipt_number });

  const day = async () => (await (await ctx.get(`${API}/cash-counts/day`, { headers: auth(cashier) })).json()).data;
  const before = await day();
  const returned = await ctx.post(`${API}/payment-submissions/returns/${body.payment.id}`, { headers: auth(cashier) });
  expect(returned.status(), await returned.text()).toBe(200);
  expect((await returned.json()).data.returned).toBe('550.00');
  const after = await day();
  expect(Math.round((after.expected.returned - before.expected.returned) * 100), 'its own line on the cash count').toBe(55000);
  expect(Math.round((before.expected.cash - after.expected.cash) * 100), 'and less in the drawer').toBe(55000);

  const again = await ctx.post(`${API}/payment-submissions/returns/${body.payment.id}`, { headers: auth(cashier) });
  expect(again.status(), 'once only').toBe(409);
  expect((await queue()).toReturn.find((r) => r.payment_id === body.payment.id)).toBeUndefined();
});

test('a payment-locked visit survives the expiry sweep, and its bill cannot change', async () => {
  const { visit, total } = await billedVisit(ctx, reception);
  const sent = await submitProof(ctx, reception, visit.id, { amount: total - 200, reference: ref('LOCK'), methodId: method.id });
  const id = (await sent.json()).data.submission.id;
  expect((await short(id, { [id]: total - 200 })).status()).toBe(200);

  // The bill is frozen: no discount.
  const { discounts } = (await (await ctx.get(`${API}/discounts`, { headers: auth(cashier) })).json()).data;
  const type = discounts.find((t) => !t.is_statutory) || discounts[0];
  const frozen = await ctx.post(`${API}/discounts/visit/${visit.id}`, {
    headers: auth(cashier), data: { discountTypeId: type.id, idNumber: 'SC-12345' },
  });
  expect(frozen.status(), 'a discount cannot move a payment-locked bill').toBe(409);
  expect((await frozen.json()).message).toMatch(/paid online and confirmed/);

  // Yesterday's unpaid walk-in is removed by the sweep; this one is kept.
  runScript('e2eBackdateVisit.js', [`--visit=${visit.id}`, '--days=1'], 'backdate visit');
  runScript('removeExpiredUnpaid.js', [], 'remove expired unpaid');
  expect((await ctx.get(`${API}/payments/bill/${visit.id}`, { headers: auth(cashier) })).status(), 'still there').toBe(200);

  // Undo short: back to Pending, the lock ends; turned down, the sweep may take it as before.
  const undone = await ctx.post(`${API}/payment-submissions/${id}/undo-short`, { headers: auth(cashier) });
  expect(undone.status(), await undone.text()).toBe(200);
  expect((await bill(visit.id)).paymentLock).toBeNull();
  await ctx.post(`${API}/payment-submissions/${id}/reject`, { headers: auth(cashier), data: { reviewNote: 'Test transfer withdrawn' } });
  runScript('removeExpiredUnpaid.js', [], 'remove expired unpaid');
  expect((await ctx.get(`${API}/payments/bill/${visit.id}`, { headers: auth(cashier) })).status(), 'unlocked, removed as any unpaid visit').toBe(404);
});

test('two transfers at most from the patient; the clinic records the rest, and one receipt covers all three', async () => {
  const person = fixturePerson();
  const client = await registerClient(ctx, { ...person, email: fixtureEmail(person), password: PASSWORD });
  const patient = (await (await postProfile(ctx,`${API}/patients`, {
    headers: auth(client.token),
    data: { thisIsMe: true, patientTypeId: await patientTypeId(ctx, API, client.token), ...person, birthdate: '1985-05-05', sex: 'Female', contactNumber: FIXTURE_CONTACT },
  })).json()).data.patient;
  // The first day from a random start that has a free slot (a day may be closed or full).
  let date;
  let slot;
  for (let n = 150 + Math.floor(Math.random() * 60); !slot && n < 255; n += 1) {
    date = nthWorkingDay(n);
    slot = ((await (await ctx.get(`${API}/appointments/availability?date=${date}`, { headers: auth(reception) })).json()).data.slots || [])
      .find((s) => s.available);
  }
  expect(slot, 'a free slot inside the booking horizon').toBeTruthy();
  const booked = await ctx.post(`${API}/appointments`, {
    headers: auth(client.token),
    multipart: appointmentForm({ patientId: patient.id, scheduledDate: date, scheduledTime: slot.time, testIds: [await bookableTestId(ctx)] }),
  });
  expect(booked.status(), await booked.text()).toBe(201);
  const appt = (await booked.json()).data.appointment;
  const visitId = appt.patient_visit_id;
  const total = Number((await bill(visitId)).totalAmount);
  const half = Math.floor(total / 2);

  // Both transfers in one request; a clash on the second leaves neither behind.
  const pair = (data) => ctx.post(`${API}/payment-submissions/with-topup`, {
    headers: auth(client.token),
    multipart: {
      patientVisitId: String(visitId), paymentMethodId: String(method.id), amountClaimed: String(half), ...data,
      proof: { name: 'first.png', mimeType: 'image/png', buffer: PNG },
      topupProof: { name: 'second.png', mimeType: 'image/png', buffer: PNG },
    },
  });
  const firstRef = ref('PAIRA');
  const clash = await pair({ referenceNumber: firstRef, topupReference: firstRef });
  expect(clash.status()).toBe(400);
  expect(await transfersOf(visitId), 'neither row survives').toEqual([]);
  const sent = await pair({ referenceNumber: firstRef, topupReference: ref('PAIRB') });
  expect(sent.status(), await sent.text()).toBe(201);
  const rows = await transfersOf(visitId);
  expect(rows.map((r) => r.status).sort()).toEqual(['Pending', 'Short']);
  expect(rows.find((r) => r.status === 'Short').reviewed_by, 'only a cashier confirms').toBeNull();

  // The cashier confirms both, and they still fall short: by a tenth of the bill, at least ₱1.00
  // (the test booked may be a cheap one).
  const owe = Math.max(1, Math.floor(total / 10));
  const pendingId = rows.find((r) => r.status === 'Pending').id;
  const shortId = rows.find((r) => r.status === 'Short').id;
  const marked = await short(pendingId, { [shortId]: half, [pendingId]: total - half - owe });
  expect(marked.status(), await marked.text()).toBe(200);
  const mine = ((await (await ctx.get(`${API}/appointments/my-bookings`, { headers: auth(client.token) })).json()).data.bookings || [])
    .find((b) => b.id === appt.id);
  expect(mine).toMatchObject({ payment_locked: true, amount_remaining: owe.toFixed(2), transfer_count: 2 });

  // No third upload from the patient.
  const third = await submitProof(ctx, client.token, visitId, { amount: owe, reference: ref('PAIRC'), methodId: method.id });
  expect(third.status()).toBe(409);
  expect((await third.json()).message).toMatch(/settle the rest at the clinic/);
  // Nor can they release it: part of it is paid.
  const release = await ctx.post(`${API}/appointments/${appt.id}/release`, { headers: auth(client.token) });
  expect(release.status()).toBe(409);

  // At the counter, the cashier records the further transfer (no screenshot), then verifies all three.
  const recorded = await ctx.post(`${API}/payment-submissions/visit/${visitId}/transfer`, {
    headers: auth(cashier), multipart: { referenceNumber: ref('DESK'), amount: String(owe) },
  });
  expect(recorded.status(), await recorded.text()).toBe(201);
  const deskId = (await recorded.json()).data.submission.id;
  const done = await verify(deskId, { amounts: { [deskId]: owe } });
  expect(done.status(), await done.text()).toBe(200);
  const { payment } = (await done.json()).data;
  expect(Number(payment.amount)).toBe(total);
  const all = await transfersOf(visitId);
  expect(all).toHaveLength(3);
  expect(all.every((r) => r.status === 'Verified' && r.payment_id === payment.id)).toBe(true);
});

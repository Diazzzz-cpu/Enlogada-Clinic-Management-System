// @ts-check
import { test, expect, request } from 'playwright/test';
import { API, CREDS, PNG, loginAs, billedVisit, submitProof, ensureMethod } from './helpers/payments.js';
import { signIn, signInTo, openScreen } from './helpers/auth.js';
import { openPortalTab } from './helpers/portal.js';
import { registerClient } from './helpers/accounts.js';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { patientTypeId } from './helpers/patients.js';
import { appointmentForm, bookableTestId, removeUnpaid } from './helpers/booking.js';
import { nthWorkingDay } from './helpers/dates.js';
import { postProfile } from './helpers/patients.js';

/**
 * Short payments on the screens. [1.175.0] short-payments.spec.js holds the rules at the API; this
 * walks them as the cashier and the patient do: a short marked from the decision dialog, the
 * balance owed, a further transfer recorded at the counter and verified with the first, an
 * overpayment marked returned and seen on the cash count; and the patient's screenshot reading less
 * than the bill, sending the rest at once.
 */

const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const ref = (tag) => `${tag}${Date.now()}${Math.floor(Math.random() * 1e4)}`;
const peso = (n) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

let ctx;
let reception;
let method;
test.beforeAll(async () => {
  ctx = await request.newContext();
  reception = await loginAs(ctx, CREDS.receptionist);
  method = await ensureMethod(ctx, await loginAs(ctx, CREDS.superadmin));
});
test.afterAll(async () => ctx?.dispose());

test('the cashier marks it short, records the rest at the counter, and verifies both on one receipt', async ({ page }) => {
  test.setTimeout(90000);
  const { visit, patient, total } = await billedVisit(ctx, reception);
  const firstRef = ref('UISHORT');
  await submitProof(ctx, reception, visit.id, { amount: total - 100, reference: firstRef, methodId: method.id });

  await signInTo(page, 'cashier@enlogada.com', 'Online Payments');
  const row = page.locator('li').filter({ hasText: firstRef }).first();
  await row.getByRole('button', { name: /Verify & issue receipt/i }).click({ timeout: 20000 });
  const decide = page.getByRole('dialog');
  await expect(decide.getByRole('heading', { name: /Mark this payment short\?/i })).toBeVisible();
  await decide.getByRole('button', { name: /^Mark short$/ }).click();
  await expect(decide).toBeHidden();

  const owed = page.getByTestId('balance-owed-row').filter({ hasText: patient.last_name });
  await expect(owed).toContainText(`${peso(100)} owed`);
  await owed.getByRole('button', { name: 'Record a transfer' }).click();
  const record = page.getByRole('dialog');
  const deskRef = ref('UIDESK');
  await record.getByLabel('Reference number').fill(deskRef);
  await expect(record.getByLabel('Amount')).toHaveValue('100');
  await record.getByRole('button', { name: 'Record transfer' }).click();
  await expect(record).toBeHidden();

  const topup = page.locator('li').filter({ hasText: deskRef }).first();
  await expect(topup.getByTestId('proof-transfers')).toHaveText(/2 transfers/i);
  await topup.getByRole('button', { name: /^Review$/ }).click();
  const review = page.getByRole('dialog');
  await expect(review.getByTestId('review-transfer-list')).toContainText(firstRef);
  await expect(review.getByTestId('review-transfer-list')).toContainText('Confirmed short');
  await review.getByRole('button', { name: /Verify & issue receipt/i }).click();
  const confirm = page.getByRole('dialog');
  await expect(confirm.getByRole('heading', { name: /Record this payment\?/i })).toBeVisible();
  await confirm.getByRole('button', { name: /^Record payment$/ }).click();
  await expect(page.getByText(/paid\. Receipt/)).toBeVisible();
  await expect(page.getByTestId('balance-owed-row').filter({ hasText: patient.last_name })).toHaveCount(0);
});

test('an overpayment is verified with the hand-back ticked, marked returned once, and comes off the drawer', async ({ page }) => {
  test.setTimeout(90000);
  const { visit, patient, total } = await billedVisit(ctx, reception);
  const overRef = ref('UIOVER');
  await submitProof(ctx, reception, visit.id, { amount: total + 250, reference: overRef, methodId: method.id });

  await signInTo(page, 'cashier@enlogada.com', 'Online Payments');
  await page.locator('li').filter({ hasText: overRef }).first()
    .getByRole('button', { name: /Verify & issue receipt/i }).click({ timeout: 20000 });
  const confirm = page.getByRole('dialog');
  const recordBtn = confirm.getByRole('button', { name: /^Record payment$/ });
  await expect(recordBtn, 'not until the hand-back is ticked').toBeDisabled();
  await expect(confirm.getByTestId('decide-over')).toContainText(peso(250));
  await confirm.getByTestId('decide-over').getByRole('checkbox').check();
  await recordBtn.click();
  await expect(confirm).toBeHidden();

  const back = page.getByTestId('to-return-row').filter({ hasText: patient.last_name });
  await expect(back).toContainText(peso(250));
  await back.getByRole('button', { name: 'Mark returned' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark returned' }).click();
  await expect(page.getByTestId('to-return-row').filter({ hasText: patient.last_name })).toHaveCount(0);

  await openScreen(page, 'Cash Count');
  await expect(page.getByTestId('cash-count-returned')).toContainText('Overpayments handed back');
});

/** A patient with a profile and an unpaid booking of their own: what the pay panel is tested on. */
async function patientBooking() {
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const client = await registerClient(ctx, { ...person, email, password: PASSWORD });
  const patient = (await (await postProfile(ctx,`${API}/patients`, {
    headers: auth(client.token),
    data: { thisIsMe: true, patientTypeId: await patientTypeId(ctx, API, client.token), ...person, birthdate: '1987-07-07', sex: 'Male', contactNumber: FIXTURE_CONTACT },
  })).json()).data.patient;
  let date;
  let slot;
  for (let n = 150 + Math.floor(Math.random() * 60); !slot && n < 255; n += 1) {
    date = nthWorkingDay(n);
    slot = ((await (await ctx.get(`${API}/appointments/availability?date=${date}`, { headers: auth(reception) })).json()).data.slots || [])
      .find((s) => s.available);
  }
  const booked = await ctx.post(`${API}/appointments`, {
    headers: auth(client.token),
    multipart: appointmentForm({ patientId: patient.id, scheduledDate: date, scheduledTime: slot.time, testIds: [await bookableTestId(ctx)] }),
  });
  const appt = (await booked.json()).data.appointment;
  const bill = Number((await (await ctx.get(`${API}/payments/bill/${appt.patient_visit_id}`, {
    headers: auth(await loginAs(ctx, CREDS.cashier)),
  })).json()).data.bill.totalAmount);
  return { email, client, appt, bill };
}

/** The pay panel on the booking card, ticked through to the file input, with a screenshot chosen. */
async function chooseScreenshot(page, { email, appt }) {
  await signIn(page, email, PASSWORD);
  await openPortalTab(page, 'appointments');
  const card = page.locator(`[data-testid="appointment-card"][data-reference="${appt.appointment_reference}"]`);
  await card.getByText('These are the tests I want.').click();
  await card.locator(`#proof-${appt.patient_visit_id}`).setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: PNG });
  return card;
}

test('the patient\'s screenshot reads more than the bill: a pop-up says so, and the notice stays', async ({ page }) => {
  test.setTimeout(120000);
  const booking = await patientBooking();
  const read = booking.bill + 650;
  await page.route('**/payments/scan-receipt', (route) => route.fulfill({
    json: { status: 'success', data: { scan: { scanned: true, amount: read, reference_number: ref('UIOVER') } } },
  }));
  const card = await chooseScreenshot(page, booking);

  const more = page.getByTestId('scan-more-dialog');
  await expect(more).toContainText(peso(read));
  await expect(more).toContainText(peso(booking.bill));
  await expect(more).toContainText(peso(650));
  await more.getByRole('button', { name: 'I understand' }).click();
  await expect(more).toBeHidden();
  // Informs only: the notice under the file stays, and the proof can still be sent.
  await expect(card.getByTestId('scan-more')).toContainText(peso(650));
  await expect(card.getByRole('button', { name: 'Send for verification' })).toBeEnabled();
});

test('an answered pop-up stays closed for that screenshot, so a refused send is read, not covered', async ({ page }) => {
  test.setTimeout(120000);
  const booking = await patientBooking();
  // The reference is already waiting on another booking, so this send is refused.
  const reference = ref('UIUSED');
  const other = await billedVisit(ctx, reception);
  await submitProof(ctx, reception, other.visit.id, { amount: other.total, reference, methodId: method.id });
  await page.route('**/payments/scan-receipt', (route) => route.fulfill({
    json: { status: 'success', data: { scan: { scanned: true, amount: booking.bill + 650, reference_number: reference } } },
  }));
  const card = await chooseScreenshot(page, booking);
  const more = page.getByTestId('scan-more-dialog');
  await more.getByRole('button', { name: 'I understand' }).click();
  await card.getByRole('button', { name: 'Send for verification' }).click();

  await expect(card.getByTestId('pay-error')).toContainText(/already been used/);
  await page.waitForTimeout(2000);
  await expect(more, 'not opened again over the refusal').toBeHidden();
  // Nor after a reload, though the screenshot is kept in the form and read again.
  await page.reload();
  await openPortalTab(page, 'appointments');
  await expect(card.getByTestId('scan-more')).toBeVisible({ timeout: 15000 });
  await expect(more).toBeHidden();
  removeUnpaid(other.visit.id, { visit: true });
});

test('the patient\'s screenshot reads less than the bill: they send the rest now, to the same account', async ({ page }) => {
  test.setTimeout(120000);
  const { email, client, appt, bill } = await patientBooking();
  const read = Math.max(1, Math.floor(bill / 2));

  // The reader is a suggestion; here it is told what it "saw", as a real read cannot be made reliable.
  const firstRef = ref('UIPAIRA');
  const secondRef = ref('UIPAIRB');
  let reads = 0;
  await page.route('**/payments/scan-receipt', (route) => {
    reads += 1;
    const scan = reads === 1
      ? { scanned: true, amount: read, reference_number: firstRef }
      : { scanned: true, amount: bill - read, reference_number: secondRef };
    return route.fulfill({ json: { status: 'success', data: { scan } } });
  });
  const card = await chooseScreenshot(page, { email, appt });

  const less = page.getByTestId('scan-less');
  await expect(less).toContainText(peso(read));
  await expect(less).toContainText(peso(bill - read));
  await less.getByRole('button', { name: /Add the remaining/ }).click();

  const topup = page.getByTestId('topup-dialog');
  await expect(topup.getByTestId('topup-same-account')).toContainText(method.label);
  await expect(topup.getByTestId('topup-total')).toContainText(peso(bill));
  await expect(topup.getByLabel('Reference of the first transfer')).toHaveValue(firstRef);
  // The second screenshot is read too, and its reference fills the empty field.
  await topup.getByLabel('Screenshot of this transfer').setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: PNG });
  await expect(topup.getByLabel('Reference of this transfer')).toHaveValue(secondRef);
  await expect(topup.getByTestId('topup-scan-read')).toContainText(secondRef);
  await topup.getByRole('button', { name: 'Send both for checking' }).click();
  await expect(topup).toBeHidden({ timeout: 15000 });
  await expect(card.getByText('Payment sent for checking')).toBeVisible();

  const rows = (await (await ctx.get(`${API}/payment-submissions/visit/${appt.patient_visit_id}`, { headers: auth(client.token) })).json()).data.submissions;
  expect(rows.map((r) => r.status).sort()).toEqual(['Pending', 'Short']);
  expect(rows.find((r) => r.status === 'Short')).toMatchObject({ reference_number: firstRef, reviewed_by: null });

  // The cashier finds both a peso short. The card says what is owed, and with two transfers sent,
  // to settle the rest at the clinic: no third upload, and no Release.
  const shortRow = rows.find((r) => r.status === 'Short');
  const pendingRow = rows.find((r) => r.status === 'Pending');
  const marked = await ctx.post(`${API}/payment-submissions/${pendingRow.id}/short`, {
    headers: auth(await loginAs(ctx, CREDS.cashier)),
    data: { amounts: { [shortRow.id]: read, [pendingRow.id]: bill - read - 1 } },
  });
  expect(marked.status(), await marked.text()).toBe(200);
  await page.reload();
  await openPortalTab(page, 'appointments');
  await expect(card.getByTestId('booking-still-to-pay')).toContainText(`${peso(1)} still to pay`);
  await expect(card.getByTestId('pay-at-clinic')).toBeVisible();
  await expect(card.getByTestId('booking-release')).toHaveCount(0);
});

test('one patient\'s payments are one dropdown, earliest appointment first, each labelled by its amount', async ({ page }) => {
  test.setTimeout(150000);
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const client = await registerClient(ctx, { ...person, email, password: PASSWORD });
  const patient = (await (await postProfile(ctx,`${API}/patients`, {
    headers: auth(client.token),
    data: { thisIsMe: true, patientTypeId: await patientTypeId(ctx, API, client.token), ...person, birthdate: '1986-06-06', sex: 'Female', contactNumber: FIXTURE_CONTACT },
  })).json()).data.patient;
  const cashier = await loginAs(ctx, CREDS.cashier);

  // Three bookings on three days, each with its own proof: the bill, more, and less.
  const start = 150 + Math.floor(Math.random() * 40);
  const booked = [];
  for (let n = start; booked.length < 3 && n < 255; n += 1) {
    const date = nthWorkingDay(n);
    const slot = ((await (await ctx.get(`${API}/appointments/availability?date=${date}`, { headers: auth(reception) })).json()).data.slots || [])
      .find((s) => s.available);
    if (!slot) continue;
    const res = await ctx.post(`${API}/appointments`, {
      headers: auth(client.token),
      multipart: appointmentForm({ patientId: patient.id, scheduledDate: date, scheduledTime: slot.time, testIds: [await bookableTestId(ctx)] }),
    });
    if (res.status() !== 201) continue;
    const appt = (await res.json()).data.appointment;
    const bill = Number((await (await ctx.get(`${API}/payments/bill/${appt.patient_visit_id}`, { headers: auth(cashier) })).json()).data.bill.totalAmount);
    booked.push({ appt, bill });
  }
  expect(booked).toHaveLength(3);
  const refs = [ref('GRPEXACT'), ref('GRPOVER'), ref('GRPUNDER')];
  const amounts = [booked[0].bill, booked[1].bill + 300, Math.max(1, booked[2].bill - 30)];
  for (let i = 0; i < 3; i += 1) {
    const sent = await submitProof(ctx, client.token, booked[i].appt.patient_visit_id, { amount: amounts[i], reference: refs[i], methodId: method.id });
    expect(sent.status(), await sent.text()).toBe(201);
  }

  await signInTo(page, 'cashier@enlogada.com', 'Online Payments');
  const group = page.getByTestId('patient-group').filter({ hasText: `${person.firstName} ${person.lastName}` });
  await expect(group).toContainText('3 payments to verify', { timeout: 20000 });
  await expect(group).toContainText('2 with an amount to check');
  await expect(group.getByTestId('queue-row'), 'closed until opened').toHaveCount(0);

  await group.getByRole('button', { name: new RegExp(`${person.firstName} ${person.lastName}`) }).click();
  const rows = group.getByTestId('queue-row');
  await expect(rows).toHaveCount(3);
  // Earliest appointment first, as booked.
  for (let i = 0; i < 3; i += 1) await expect(rows.nth(i)).toContainText(refs[i]);
  await expect(rows.nth(0).getByTestId('proof-over')).toHaveCount(0);
  await expect(rows.nth(0).getByTestId('proof-under')).toHaveCount(0);
  await expect(rows.nth(1).getByTestId('proof-over')).toHaveText(/overpaid/i);
  await expect(rows.nth(2).getByTestId('proof-under')).toHaveText(/underpaid/i);

  // Each still decided on its own.
  await rows.nth(0).getByRole('button', { name: /Verify & issue receipt/i }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: /Record this payment\?/i })).toBeVisible();
});

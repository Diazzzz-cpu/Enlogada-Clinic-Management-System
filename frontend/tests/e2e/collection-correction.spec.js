// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, FIXTURE_CONTACT } from './helpers/people.js';
import { patientTypeId } from './helpers/patients.js';
import { payAndReleaseWalkIn } from './helpers/ticketRelease.js';
import { reportPart } from './helpers/reportFile.js';
import { signInApi } from './helpers/twoStep.js';
import { signInTo } from './helpers/auth.js';

/**
 * Correcting who collected a printed report. [1.204.0]
 *
 * [1.202.0] recorded the collection once and refused a second entry. A wrong name typed at the counter could
 * then never be put right. Now whoever may release reports corrects it, in their own department, with a
 * typed reason; the request names the entry it corrects, so a correction made meanwhile is refused rather
 * than overwritten; and the entry it replaces stays in the Activity Log.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });

let ctx;
let desk;
let cashier;
let lab;
let ultrasound;
let superAdmin;

const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

test.beforeAll(async () => {
  ctx = await request.newContext();
  [desk, cashier, lab, ultrasound, superAdmin] = await Promise.all(
    ['receptionist@enlogada.com', 'cashier@enlogada.com', 'lab@enlogada.com', 'ultrasound@enlogada.com', 'admin@enlogada.com'].map(login)
  );
});
test.afterAll(async () => { await ctx.dispose(); });

/** A paid walk-in whose laboratory report is released and recorded as collected by the patient. */
async function collectedReport() {
  const typeId = await patientTypeId(ctx, API, desk, 'Self Pay');
  const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
  const labTest = tests.find((t) => t.category_name === 'Laboratory' && t.is_active && !t.window_limit && !t.release_in_person_only && Number(t.price) > 0);
  const person = fixturePerson();
  const res = await ctx.post(`${API}/visits`, {
    headers: auth(desk),
    data: {
      visitType: 'Walk in', testIds: [labTest.id], confirmRepeatTests: true,
      patient: { ...person, birthdate: '1988-03-14', sex: 'Female', contactNumber: FIXTURE_CONTACT, patientTypeId: typeId },
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const visit = (await res.json()).data.visit;
  const paid = await payAndReleaseWalkIn(ctx, API, visit.id, cashier);
  expect(paid.status, JSON.stringify(paid.body)).toBe(201);
  const pending = (await (await ctx.get(`${API}/results/pending/Laboratory`, { headers: auth(lab) })).json()).data.pending;
  const visitTestId = pending.find((x) => x.visit_id === visit.id).visit_test_id;
  await ctx.post(`${API}/results/${visitTestId}`, { headers: auth(lab), multipart: { file: reportPart('collection-correction') } });
  expect((await ctx.post(`${API}/results/${visitTestId}/release`, { headers: auth(lab) })).status()).toBe(200);
  const recorded = await ctx.post(`${API}/results/${visitTestId}/collected`, { headers: auth(lab), data: { byPatient: true, receiptShown: true } });
  expect(recorded.status(), await recorded.text()).toBe(200);
  return { visitTestId, person };
}

async function historyRow(visitTestId) {
  const data = (await (await ctx.get(`${API}/results/released/Laboratory`, { headers: auth(lab), params: { page: 1, limit: 50 } })).json()).data;
  return data.released.find((r) => r.visit_test_id === visitTestId);
}

const asPatientWithReceipt = { byPatient: true, name: null, receiptShown: true };

test('a collection entry is corrected with a reason, never overwritten silently', async () => {
  const { visitTestId } = await collectedReport();
  const put = (token, data) => ctx.put(`${API}/results/${visitTestId}/collected`, { headers: auth(token), data });
  const toSister = { byPatient: false, name: 'Marites Villanueva', receiptShown: false };

  // A second POST is still refused, and says how to change it.
  const again = await ctx.post(`${API}/results/${visitTestId}/collected`, { headers: auth(lab), data: toSister });
  expect(again.status()).toBe(409);
  expect((await again.json()).message).toContain('correct the entry');

  // No reason, no named entry, or no change: refused, and nothing written.
  expect((await put(lab, { ...toSister, was: asPatientWithReceipt })).status()).toBe(400);
  expect((await put(lab, { ...toSister, reason: 'Recorded the wrong person' })).status()).toBe(400);
  const same = await put(lab, { ...asPatientWithReceipt, reason: 'Nothing to change', was: asPatientWithReceipt });
  expect(same.status()).toBe(400);
  expect((await same.json()).message).toContain('already says');

  // Another department may not, and neither may the desk (no results:release).
  expect((await put(ultrasound, { ...toSister, reason: 'Recorded the wrong person', was: asPatientWithReceipt })).status()).toBe(403);
  expect((await put(desk, { ...toSister, reason: 'Recorded the wrong person', was: asPatientWithReceipt })).status()).toBe(403);
  expect((await historyRow(visitTestId)).collected_corrected_at).toBeNull();

  // The correction.
  const ok = await put(lab, { ...toSister, reason: 'Her sister collected it; the patient was recorded by mistake', was: asPatientWithReceipt });
  expect(ok.status(), await ok.text()).toBe(200);
  const row = await historyRow(visitTestId);
  expect(row.collected_by_patient).toBe(false);
  expect(row.collected_by_name).toBe('Marites Villanueva');
  expect(row.collected_receipt_shown).toBe(false);
  expect(row.collected_corrected_at).toBeTruthy();

  // A second correction from a dialog opened on the OLD entry is refused, naming what it says now.
  const stale = await put(lab, { byPatient: false, name: 'Someone Else', receiptShown: true, reason: 'Opened before the first correction', was: asPatientWithReceipt });
  expect(stale.status()).toBe(409);
  const staleBody = await stale.json();
  expect(staleBody.message).toContain('Marites Villanueva');
  expect(staleBody.details.current.name).toBe('Marites Villanueva');
  expect((await historyRow(visitTestId)).collected_by_name).toBe('Marites Villanueva');

  // The entry it replaced, who recorded it and the reason are in the Activity Log.
  const log = await (await ctx.get(`${API}/admin/activity?limit=20`, { headers: auth(superAdmin) })).text();
  expect(log).toContain('result.collection_corrected');
  expect(log).toContain('Was: collected by the patient, receipt shown');
  expect(log).toContain('Now: collected by Marites Villanueva, receipt NOT shown');
  expect(log).toContain('Her sister collected it; the patient was recorded by mistake');
});

test('History corrects an entry: the dialog opens on it, waits for a change and a reason, and marks it corrected', async ({ page }) => {
  const { visitTestId, person } = await collectedReport();
  await signInTo(page, 'lab@enlogada.com', 'Laboratory History');
  await page.getByPlaceholder('Search patient, test, queue...').fill(person.lastName);
  const row = page.getByRole('row').filter({ hasText: `${person.firstName} ${person.lastName}` }).first();
  await expect(row.getByTestId('history-collected')).toContainText('Collected by the patient', { timeout: 20000 });
  await expect(row.getByTestId('record-collection')).toHaveCount(0);

  await row.getByTestId('correct-collection').click();
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog')).first();
  const confirm = dialog.getByRole('button', { name: 'Correct entry' });
  // Opens on the entry as it stands: nothing changed yet, so nothing to confirm.
  await expect(dialog.getByRole('radio', { name: 'The patient' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'The receipt was shown' })).toBeChecked();
  await expect(confirm).toBeDisabled();

  await dialog.getByRole('checkbox', { name: 'The receipt was shown' }).uncheck();
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Why').fill('The receipt was not shown after all');
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(row.getByTestId('history-collected')).toContainText('no receipt shown', { timeout: 20000 });
  await expect(row.getByTestId('history-collected-corrected')).toBeVisible();
  const saved = await historyRow(visitTestId);
  expect(saved.collected_receipt_shown).toBe(false);
});

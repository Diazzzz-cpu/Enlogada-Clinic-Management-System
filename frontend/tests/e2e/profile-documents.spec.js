// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { postProfile } from './helpers/patients.js';
import { DOCTOR_REQUEST_PNG } from './helpers/booking.js';
import { signIn } from './helpers/auth.js';
import { openPortalTab } from './helpers/portal.js';
import { signInApi } from './helpers/twoStep.js';

/**
 * Who a profile is, on paper. [1.208.0]
 *
 * A patient adding a profile online attaches a photo of a valid ID (18 and over) or the parent or guardian's
 * signed consent form (under 18), which the clinic offers as a PDF with the guardian's name printed under the
 * signature line. The desk and Admin open it and mark it checked against the person; a department cannot open
 * it, and another account cannot either.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const yearsAgo = (n) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test.describe('A profile proves who it is', () => {
  // One account's profiles are built up step by step; a failure stops the rest rather than running them blind.
  test.describe.configure({ mode: 'serial' });
  let ctx, client, other, desk, lab, person, email, owner, child;

  test.beforeAll(async () => {
    ctx = await request.newContext();
    person = fixturePerson();
    email = fixtureEmail(person);
    ({ token: client } = await registerClient(ctx, { ...person, email, password: PASSWORD }));
    const someone = fixturePerson();
    ({ token: other } = await registerClient(ctx, { ...someone, email: fixtureEmail(someone), password: PASSWORD }));
    desk = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'receptionist@enlogada.com', password: PASSWORD } })).json()).data.token;
    lab = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'lab@enlogada.com', password: PASSWORD } })).json()).data.token;
  });

  test.afterAll(async () => { await ctx?.dispose(); });

  test('an adult is asked for a valid ID, and a child for the guardian consent form', async () => {
    const adult = { firstName: person.firstName, lastName: person.lastName, birthdate: '1990-04-04', sex: 'Female', thisIsMe: true };
    const refused = await postProfile(ctx, `${API}/patients`, { headers: auth(client), data: adult }, { document: false });
    expect(refused.status()).toBe(400);
    const why = await refused.json();
    expect(why.message).toMatch(/valid ID/);
    expect(why.details?.documentRequired).toBe('valid_id');

    const made = await postProfile(ctx, `${API}/patients`, { headers: auth(client), data: adult });
    expect(made.status(), await made.text()).toBe(201);
    owner = (await made.json()).data.patient;
    expect(owner.identity_doc_kind).toBe('valid_id');
    expect(owner.identity_verified_at).toBeNull();

    const kid = { firstName: 'Lia', lastName: person.lastName, birthdate: yearsAgo(9), sex: 'Female' };
    const noForm = await postProfile(ctx, `${API}/patients`, { headers: auth(client), data: kid }, { document: false });
    expect(noForm.status()).toBe(400);
    expect((await noForm.json()).details?.documentRequired).toBe('guardian_consent');
    const withForm = await postProfile(ctx, `${API}/patients`, { headers: auth(client), data: kid });
    expect(withForm.status(), await withForm.text()).toBe(201);
    child = (await withForm.json()).data.patient;
    expect(child.identity_doc_kind).toBe('guardian_consent');
  });

  test('the consent form downloads as a PDF', async () => {
    const res = await ctx.get(`${API}/patients/consent-form`, {
      headers: auth(client), params: { childFirstName: 'Lia', childLastName: person.lastName, childBirthdate: yearsAgo(9), childSex: 'Female' },
    });
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toContain('application/pdf');
    const body = await res.body();
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
  });

  test('whose document it is decides who may open it', async () => {
    expect((await ctx.get(`${API}/patients/${child.id}/identity-document`, { headers: auth(client) })).status(), 'the account').toBe(200);
    expect((await ctx.get(`${API}/patients/${child.id}/identity-document`, { headers: auth(other) })).status(), 'another account').toBe(403);
    expect((await ctx.get(`${API}/patients/${child.id}/identity-document`, { headers: auth(desk) })).status(), 'the desk').toBe(200);
    const intrude = await ctx.post(`${API}/patients/${child.id}/identity-document`, {
      headers: auth(other), multipart: { identityDoc: { name: 'x.png', mimeType: 'image/png', buffer: DOCTOR_REQUEST_PNG } },
    });
    expect(intrude.status(), 'another account cannot replace it').toBe(403);
    const labTry = await ctx.get(`${API}/patients/${child.id}/identity-document`, { headers: auth(lab) });
    expect([403, 404], 'a department never opens it').toContain(labTry.status());
  });

  test('the desk marks it checked, and a new document clears the check', async () => {
    const checked = await ctx.patch(`${API}/patients/${owner.id}/identity-document/verified`, { headers: auth(desk), data: { verified: true } });
    expect(checked.status(), await checked.text()).toBe(200);
    const after = (await checked.json()).data.patient;
    expect(after.identity_verified_at).toBeTruthy();
    expect(after.identity_verified_by_name).toBeTruthy();
    expect((await ctx.patch(`${API}/patients/${owner.id}/identity-document/verified`, { headers: auth(client), data: { verified: true } })).status(), 'a patient does not check their own').toBe(403);

    const replaced = await ctx.post(`${API}/patients/${owner.id}/identity-document`, {
      headers: auth(client), multipart: { identityDoc: { name: 'clearer.png', mimeType: 'image/png', buffer: DOCTOR_REQUEST_PNG } },
    });
    expect(replaced.status(), await replaced.text()).toBe(200);
    expect((await replaced.json()).data.patient.identity_verified_at, 'a new document is checked again').toBeNull();
  });

  test('a renamed text file is refused as a document', async () => {
    const fake = await ctx.post(`${API}/patients/${owner.id}/identity-document`, {
      headers: auth(client), multipart: { identityDoc: { name: 'id.png', mimeType: 'image/png', buffer: Buffer.from('not really a picture') } },
    });
    expect(fake.status()).toBe(400);
  });

  test('the add dialog asks for the consent form for a child, and offers the form to download', async ({ page }) => {
    await signIn(page, email, PASSWORD);
    await openPortalTab(page, 'profile');
    await page.getByRole('button', { name: /Add a profile/ }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('First name').fill('Migs');
    await dialog.getByLabel('Last name').fill(person.lastName);
    await expect(dialog.getByTestId('profile-document-wait')).toBeVisible();
    await dialog.locator('#add-profile-birthdate').fill(yearsAgo(6));
    await expect(dialog.getByTestId('profile-document')).toHaveAttribute('data-kind', 'guardian_consent');
    const download = page.waitForEvent('download');
    await dialog.getByTestId('consent-form-download').click();
    expect((await download).suggestedFilename()).toBe('guardian-consent-form.pdf');
    await dialog.getByTestId('profile-document-input').setInputFiles({ name: 'signed-form.png', mimeType: 'image/png', buffer: DOCTOR_REQUEST_PNG });
    await expect(dialog.getByTestId('profile-document-chosen')).toContainText('signed-form.png');
    await dialog.getByRole('button', { name: 'Save profile' }).click();
    await expect(dialog).toBeHidden({ timeout: 15000 });
    await expect(page.getByTestId('profile-document-status')).toHaveAttribute('data-state', 'waiting');
  });

  test('Patient Records shows the desk the document and its check', async ({ page }) => {
    await signIn(page, 'receptionist@enlogada.com');
    await page.getByRole('button', { name: 'Patient Records' }).first().click();
    await page.getByRole('searchbox', { name: 'Search patient records' }).fill(person.lastName);
    await page.getByRole('button', { name: 'Apply' }).click();
    const row = page.locator(`[data-testid="patient-row"][data-patient-id="${child.id}"]`);
    await expect(row).toBeVisible({ timeout: 20000 });
    await row.getByTestId('patient-records-toggle').click();
    const identity = page.getByTestId('patient-file-identity');
    await expect(identity).toHaveAttribute('data-state', 'waiting', { timeout: 15000 });
    await expect(identity).toContainText('Parent or guardian consent form');
    await identity.getByTestId('identity-check').click();
    await expect(identity).toHaveAttribute('data-state', 'checked');
  });
});

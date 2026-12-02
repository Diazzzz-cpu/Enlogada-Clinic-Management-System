// @ts-check
import { test, expect, request } from 'playwright/test';
import { registerClient } from './helpers/accounts.js';
import { signIn } from './helpers/auth.js';
import { openPortalTab } from './helpers/portal.js';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { patientTypeId } from './helpers/patients.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * The emergency contact is a name and a mobile number. [1.174.0]
 *
 * It was one free-text box ("Name and contact number"). Now two optional fields; the number is a
 * Philippine mobile number (09 and nine more digits), refused otherwise by the server, and never
 * checked for duplicates: many patients name the same relative.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';

let ctx;
let reception;
const auth = (token) => ({ Authorization: `Bearer ${token}` });

test.beforeAll(async () => {
  ctx = await request.newContext();
  reception = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'receptionist@enlogada.com', password: PASSWORD } })).json()).data.token;
});
test.afterAll(async () => ctx?.dispose());

const record = async (over = {}) => postProfile(ctx,`${API}/patients`, {
  headers: auth(reception),
  data: {
    patientTypeId: await patientTypeId(ctx, API, reception), ...fixturePerson(), birthdate: '1980-02-02', sex: 'Female',
    address: 'Bugo, Cagayan de Oro City', contactNumber: FIXTURE_CONTACT, ...over,
  },
});

test('the server keeps a name and a mobile number, and refuses anything else as a number', async () => {
  for (const emergencyContactNumber of ['0917123', '+63 917 123 4567', '0917-123-4567', '09l71234567', '19171234567']) {
    const res = await record({ emergencyContactNumber });
    expect(res.status(), emergencyContactNumber).toBe(400);
    expect((await res.json()).message).toMatch(/Emergency contact number should be a mobile number: 11 digits starting with 09/);
  }

  const made = await record({ emergencyContactName: 'Maria Santos', emergencyContactNumber: '09171234567' });
  expect(made.status(), await made.text()).toBe(201);
  const patient = (await made.json()).data.patient;
  expect(patient.emergency_contact_name).toBe('Maria Santos');
  expect(patient.emergency_contact_number).toBe('09171234567');
  expect(patient).not.toHaveProperty('emergency_contact');

  // The same relative on a second record: never a duplicate.
  expect((await record({ emergencyContactName: 'Maria Santos', emergencyContactNumber: '09171234567' })).status()).toBe(201);

  // An edit that does not mention the emergency contact keeps it.
  const kept = await ctx.put(`${API}/patients/${patient.id}`, {
    headers: auth(reception),
    data: {
      patientTypeId: patient.patient_type_id, firstName: patient.first_name, lastName: patient.last_name,
      birthdate: '1980-02-02', sex: 'Female', address: 'Bugo, Cagayan de Oro City', contactNumber: FIXTURE_CONTACT,
    },
  });
  expect(kept.status(), await kept.text()).toBe(200);
  expect((await kept.json()).data.patient.emergency_contact_number).toBe('09171234567');

  // Both optional.
  const blank = await record({ emergencyContactName: '', emergencyContactNumber: '' });
  expect(blank.status()).toBe(201);
  expect((await blank.json()).data.patient.emergency_contact_number).toBeNull();
});

test("the patient's number field holds only digits, and a pasted +63 number becomes 09…", async ({ page }) => {
  const person = fixturePerson();
  const email = fixtureEmail(person);
  await registerClient(ctx, { ...person, email, password: PASSWORD });

  await signIn(page, email, PASSWORD);
  await openPortalTab(page, 'profile');
  await page.getByRole('button', { name: 'Add a profile' }).first().click();
  const dialog = page.getByRole('dialog');

  await expect(dialog.getByLabel('Emergency contact name')).toBeVisible();
  const number = dialog.getByLabel('Emergency contact number');
  await expect(number).toHaveAttribute('type', 'tel');
  await expect(number).toHaveAttribute('inputmode', 'numeric');

  await number.pressSequentially('09ab17-12x3');
  await expect(number, 'letters and symbols never get in').toHaveValue('0917123');
  await number.fill('');
  await number.pressSequentially('0917123456789');
  await expect(number, 'at most 11 digits').toHaveValue('09171234567');
  // fill() is one input event carrying the whole string, as a paste is.
  for (const pasted of ['+63 917 123 4567', '639171234567']) {
    await number.fill(pasted);
    await expect(number, `${pasted} is not cut into a wrong number`).toHaveValue('09171234567');
  }
});

test('the desk corrects the two fields, and the record shows both', async ({ page }) => {
  const person = fixturePerson();
  const made = await record({ ...person, emergencyContactName: 'Ramon Cruz', emergencyContactNumber: '09181234567' });
  const patient = (await made.json()).data.patient;

  await signIn(page, 'receptionist@enlogada.com', PASSWORD);
  await page.getByText('Patient Records', { exact: true }).first().click();
  // By its name, not its hint: [1.181.0] shortened the hint to "Name or contact no." for a phone.
  const search = page.getByLabel('Search patient records');
  await search.fill(person.lastName);
  await search.press('Enter');
  const row = page.locator('[data-testid="patient-row"]', { hasText: person.firstName }).first();
  await expect(row).toBeVisible({ timeout: 15000 });
  await row.getByRole('button', { name: 'Correct' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Emergency Contact Name')).toHaveValue('Ramon Cruz');
  const number = dialog.getByLabel('Emergency Contact Number');
  await expect(number).toHaveValue('09181234567');
  await number.fill('+63 918 765 4321');
  await expect(number).toHaveValue('09187654321');
  await dialog.getByRole('button', { name: /save corrections/i }).click();
  await expect(dialog).toBeHidden({ timeout: 15000 });

  const saved = (await (await ctx.get(`${API}/patients/${patient.id}`, { headers: auth(reception) })).json()).data.patient;
  expect(saved.emergency_contact_name).toBe('Ramon Cruz');
  expect(saved.emergency_contact_number).toBe('09187654321');
});

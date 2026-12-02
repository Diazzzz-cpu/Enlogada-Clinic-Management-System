// @ts-check
import { test, expect, request } from 'playwright/test';
import { registerClient, setAuthCode, TEST_CODE } from './helpers/accounts.js';
import { fixturePerson, fixtureEmail } from './helpers/people.js';
import { patientTypeId } from './helpers/patients.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * A contact number belongs to one account. [1.174.0]
 *
 * users.contact_number had no uniqueness and no normalisation, so "0917 123 4567" and "+63 917 123
 * 4567" were two accounts. Sign-up refuses a number another account holds, in words (the owner's
 * decision, unlike the email, which [1.173.0] answers alike for every address), and so do My Account
 * and Staff Accounts. Blank is never a duplicate. Only the ACCOUNT's number: a patient record and an
 * emergency contact may repeat it.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const TAKEN = /This contact number is already registered\. Use a different number, or sign in\./;
const TAKEN_ELSEWHERE = /This contact number is already registered to another account/;

/** A mobile number no seeded account uses: 0955 and seven random digits. */
const freshNumber = () => `0955${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`;
/** The same number as a person might type it with the country code. */
const asPlus63 = (n) => `+63 ${n.slice(1, 4)} ${n.slice(4, 7)} ${n.slice(7)}`;

let ctx;
const login = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;
const auth = (token) => ({ Authorization: `Bearer ${token}` });
const startSignup = (person, email, contactNumber) => ctx.post(`${API}/auth/register`, {
  data: { ...person, email, password: PASSWORD, contactNumber, acceptedTerms: true },
});

test.beforeAll(async () => { ctx = await request.newContext(); });
test.afterAll(async () => ctx?.dispose());

test('sign-up refuses a number another account holds, however it is written, and stores it normalised', async () => {
  const number = freshNumber();
  const first = fixturePerson();
  const { token } = await registerClient(ctx, { ...first, email: fixtureEmail(first), password: PASSWORD, contactNumber: `${number.slice(0, 4)} ${number.slice(4, 7)} ${number.slice(7)}` });
  const me = (await (await ctx.get(`${API}/auth/me`, { headers: auth(token) })).json()).data.user;
  expect(me.contactNumber, 'stored normalised').toBe(number);

  for (const written of [number, asPlus63(number), `${number.slice(0, 4)}-${number.slice(4, 7)}-${number.slice(7)}`]) {
    const second = fixturePerson();
    const res = await startSignup(second, fixtureEmail(second), written);
    expect(res.status(), written).toBe(409);
    expect((await res.json()).message).toMatch(TAKEN);
  }
});

test('the number is checked again when the code is entered: ten minutes can pass', async () => {
  const number = freshNumber();
  const late = fixturePerson();
  const lateEmail = fixtureEmail(late);
  const started = await startSignup(late, lateEmail, number);
  expect(started.status()).toBe(201);
  const { ticket } = (await started.json()).data;

  // Someone else finishes first with the same number.
  const early = fixturePerson();
  await registerClient(ctx, { ...early, email: fixtureEmail(early), password: PASSWORD, contactNumber: number });

  setAuthCode(lateEmail, 'signup');
  const verified = await ctx.post(`${API}/auth/register/verify`, { data: { ticket, code: TEST_CODE } });
  expect(verified.status()).toBe(409);
  expect((await verified.json()).message).toMatch(TAKEN);
});

test('a blank number is never a duplicate', async () => {
  for (let i = 0; i < 2; i += 1) {
    const person = fixturePerson();
    const { token } = await registerClient(ctx, { ...person, email: fixtureEmail(person), password: PASSWORD, contactNumber: '' });
    const me = (await (await ctx.get(`${API}/auth/me`, { headers: auth(token) })).json()).data.user;
    expect(me.contactNumber ?? null, 'blank is stored as nothing').toBeNull();
  }
});

test('My Account and Staff Accounts give the same 409, and an account keeps its own number', async () => {
  const number = freshNumber();
  const owner = fixturePerson();
  const { token: ownerToken } = await registerClient(ctx, { ...owner, email: fixtureEmail(owner), password: PASSWORD, contactNumber: number });
  const other = fixturePerson();
  const { token: otherToken } = await registerClient(ctx, { ...other, email: fixtureEmail(other), password: PASSWORD });

  const mine = await ctx.put(`${API}/auth/me`, { headers: auth(ownerToken), data: { ...owner, contactNumber: asPlus63(number) } });
  expect(mine.status(), 'saving your own number again is fine').toBe(200);

  const theirs = await ctx.put(`${API}/auth/me`, { headers: auth(otherToken), data: { ...other, contactNumber: asPlus63(number) } });
  expect(theirs.status()).toBe(409);
  expect((await theirs.json()).message).toMatch(TAKEN_ELSEWHERE);

  const admin = await login('clinicadmin@enlogada.com');
  const staff = fixturePerson();
  const created = await ctx.post(`${API}/admin/staff`, {
    headers: auth(admin),
    data: { ...staff, email: fixtureEmail(staff), password: PASSWORD, contactNumber: number, roles: ['Cashier'] },
  });
  expect(created.status()).toBe(409);
  expect((await created.json()).message).toMatch(TAKEN_ELSEWHERE);

  const made = await ctx.post(`${API}/admin/staff`, {
    headers: auth(admin),
    data: { ...staff, email: fixtureEmail(staff), password: PASSWORD, contactNumber: '', roles: ['Cashier'] },
  });
  expect(made.status(), await made.text()).toBe(201);
  const body = (await made.json()).data;
  const account = body.staff || body.user;
  const edited = await ctx.patch(`${API}/admin/staff/${account.id}`, {
    headers: auth(admin),
    data: { firstName: staff.firstName, lastName: staff.lastName, email: account.email, contactNumber: number },
  });
  expect(edited.status()).toBe(409);
  expect((await edited.json()).message).toMatch(TAKEN_ELSEWHERE);
});

test('a patient record and an emergency contact may repeat an account number', async () => {
  const number = freshNumber();
  const owner = fixturePerson();
  const { token } = await registerClient(ctx, { ...owner, email: fixtureEmail(owner), password: PASSWORD, contactNumber: number });
  const typeId = await patientTypeId(ctx, API, token);
  for (const child of [fixturePerson(), fixturePerson()]) {
    const res = await postProfile(ctx,`${API}/patients`, {
      headers: auth(token),
      data: { patientTypeId: typeId, ...child, birthdate: '2015-05-05', sex: 'Female', contactNumber: number, emergencyContactName: owner.firstName, emergencyContactNumber: number },
    });
    expect(res.status(), await res.text()).toBe(201);
  }
});

test('the sign-up form says so beside the number', async ({ page }) => {
  const number = freshNumber();
  const owner = fixturePerson();
  await registerClient(ctx, { ...owner, email: fixtureEmail(owner), password: PASSWORD, contactNumber: number });

  const person = fixturePerson();
  await page.goto('/');
  await page.getByText('Create Account', { exact: true }).first().click();
  await page.getByLabel('First Name').fill(person.firstName);
  await page.getByLabel('Last Name').fill(person.lastName);
  await page.getByLabel('Email Address').fill(fixtureEmail(person));
  await page.getByLabel('Contact Number').fill(asPlus63(number));
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm Password').fill(PASSWORD);
  await page.getByTestId('accept-terms').check();
  await page.locator('form').getByRole('button', { name: 'Create Account' }).click();

  const said = page.getByTestId('contact-number-taken');
  await expect(said).toBeVisible();
  await expect(said).toContainText(TAKEN);
  await expect(page.getByLabel('Contact Number')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('heading', { name: 'Check your email' })).toHaveCount(0);
});

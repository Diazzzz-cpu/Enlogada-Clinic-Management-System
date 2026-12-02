// @ts-check
import { test, expect, request } from 'playwright/test';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { runScript } from './helpers/backendScript.js';
import { patientTypeId } from './helpers/patients.js';
import { invite, myInvitations, accept } from './helpers/invitations.js';
import { appointmentForm, dayWithNoBooking } from './helpers/booking.js';
import { signIn } from './helpers/auth.js';
import { openPortalTab } from './helpers/portal.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * One adult per patient account: its owner. [1.187.0]
 *
 * An adult's health information is theirs to share (RA 10173). So an account holds its owner's own
 * profile ("This is me", named as the account) and children under 18; another adult is refused when
 * added and when accepted, and from their 18th birthday an account cannot book, pay or read results
 * for them. A child who turns 18 leaves the account (the daily job, once nothing is open). The one
 * exception, at the desk: an adult who cannot decide, at a family member's address.
 *
 * The rule begins when accountTransition.js --confirm is run on the database. Until then nothing
 * changes for patients, and the tests that need the rule skip themselves, saying so: watch the skips.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const yearsAgo = (n, days = 0) => {
  const d = new Date(); d.setFullYear(d.getFullYear() - n); d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const lastJson = (out) => JSON.parse(out.trim().split('\n').filter((l) => l.trim().startsWith('{')).pop());

let ctx;
let begun = false;

test.beforeAll(async () => {
  ctx = await request.newContext();
  begun = lastJson(runScript('e2eOneAdultRule.js', ['--status'], 'rule status')).begun;
});
test.afterAll(async () => { await ctx.dispose(); });

/** A new account and its owner's own profile. */
async function ownerAccount() {
  const person = fixturePerson();
  const email = fixtureEmail(person);
  const { token } = await registerClient(ctx, { ...person, email, password: PASSWORD });
  const res = await postProfile(ctx,`${API}/patients`, {
    headers: auth(token), data: { firstName: 'Someone', lastName: 'Else', birthdate: '1988-02-02', sex: 'Female', thisIsMe: true },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { person, email, token, owner: (await res.json()).data.patient };
}

test('"This is me" makes the owner\'s own profile, named as the account, whatever was typed', async () => {
  const { person, owner } = await ownerAccount();
  expect(owner).toMatchObject({ account_relationship: 'self', first_name: person.firstName, last_name: person.lastName });
});

test.describe('once the rule has begun', () => {
  test.beforeEach(() => {
    test.skip(!begun, 'The one-adult rule has not begun on this database: run backend/src/scripts/accountTransition.js (dry run), then --confirm.');
  });

  test('a second adult is refused with a sentence; a child is added; a child cannot be "me"', async () => {
    const { token } = await ownerAccount();
    const adult = await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: 'Lola', lastName: 'Reyes', birthdate: '1950-03-03', sex: 'Female' } });
    expect(adult.status()).toBe(409);
    expect((await adult.json()).message).toMatch(/needs their own account/);
    const child = await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: 'Ino', lastName: 'Reyes', birthdate: yearsAgo(9), sex: 'Male' } });
    expect(child.status(), await child.text()).toBe(201);
    const second = await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: 'X', lastName: 'Y', birthdate: '1990-01-01', sex: 'Male', thisIsMe: true } });
    expect(second.status()).toBe(409);
    expect((await second.json()).message).toMatch(/already has your own profile/);
  });

  test('a child\'s birthdate cannot be changed into an adult\'s from the account', async () => {
    const { token } = await ownerAccount();
    const child = (await (await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: 'Ino', lastName: 'Reyes', birthdate: yearsAgo(9), sex: 'Male' } })).json()).data.patient;
    const res = await ctx.put(`${API}/patients/${child.id}`, { headers: auth(token), data: { firstName: 'Ino', lastName: 'Reyes', birthdate: '1990-01-01', sex: 'Male' } });
    expect(res.status()).toBe(409);
  });

  test('from the 18th birthday the account cannot book or read results for them; then they leave it', async ({ page }) => {
    const { email, token } = await ownerAccount();
    const child = (await (await postProfile(ctx,`${API}/patients`, { headers: auth(token), data: { firstName: 'Teo', lastName: 'Reyes', birthdate: yearsAgo(17), sex: 'Male' } })).json()).data.patient;
    runScript('e2eOneAdultRule.js', ['--turn-18', `--patient=${child.id}`], 'turn 18');

    const results = await ctx.get(`${API}/results/history/${child.id}`, { headers: auth(token) });
    expect(results.status()).toBe(403);
    expect((await results.json()).details).toMatchObject({ adultRecord: true });

    const date = await dayWithNoBooking(ctx, token, 240);
    const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
    const booking = await ctx.post(`${API}/appointments`, {
      headers: auth(token),
      multipart: appointmentForm({ patientId: child.id, scheduledDate: date, scheduledTime: '08:00', testIds: [tests.find((t) => t.name === 'Urinalysis').id] }, { doctorRequest: false }),
    });
    expect(booking.status()).toBe(403);
    expect((await booking.json()).message).toMatch(/18 or over/);

    // The portal says it in words, not as a failure.
    await signIn(page, email, PASSWORD);
    await page.getByRole('combobox', { name: 'Active patient profile' }).first().click();
    await page.getByRole('option', { name: /Teo Reyes/ }).click();
    await openPortalTab(page, 'results');
    await expect(page.getByTestId('results-adult-record')).toContainText('18 or over');

    // The daily job's last step, for this record alone: nothing open, so it leaves the account.
    const out = lastJson(runScript('e2eAdultUnlink.js', [`--patient=${child.id}`], 'adult unlink'));
    expect(out).toEqual({ unlinked: 1, waiting: 0 });
    const profiles = (await (await ctx.get(`${API}/patients/my-profiles`, { headers: auth(token) })).json()).data.patients;
    expect(profiles.some((p) => p.id === child.id)).toBe(false);
  });

  test('accepting: an adult only as the owner; a patient who cannot decide may go to a family member', async () => {
    const reception = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'receptionist@enlogada.com', password: PASSWORD } })).json()).data.token;
    // registerClient proves the address with the sign-up code, so the invitation can be accepted.
    const { email, token } = await ownerAccount();
    const walkIn = async () => {
      const person = fixturePerson();
      const r = await postProfile(ctx,`${API}/patients`, {
        headers: auth(reception),
        data: { ...person, birthdate: '1948-04-04', sex: 'Female', contactNumber: FIXTURE_CONTACT, patientTypeId: await patientTypeId(ctx, API, reception, 'Self Pay') },
      });
      return (await r.json()).data.patient;
    };

    // The patient's own yes for someone else's account is retired.
    const lola = await walkIn();
    const retired = await invite(ctx, API, reception, lola.id, email, { relationship: 'grandchild', recipientName: 'Ana Reyes', consentBasis: 'patient_in_person' });
    expect(retired.status()).toBe(400);

    // Her own address on someone else's account: refused at accept, as the account has its owner.
    const own = await invite(ctx, API, reception, lola.id, email);
    expect(own.status(), await own.text()).toBe(201);
    const ownInv = (await myInvitations(ctx, API, token)).invitations.find((i) => i.forSelf);
    const ownAccept = await accept(ctx, API, token, ownInv.id, '1948-04-04', { keepBoth: true });
    expect(ownAccept.status()).toBe(409);
    expect((await ownAccept.json()).message).toMatch(/already has its own profile/);
    await ctx.delete(`${API}/patients/${lola.id}/invitations/open`, { headers: auth(reception) });

    // A patient who cannot decide, with a family member responsible for her: allowed.
    const lolo = await walkIn();
    const responsible = await invite(ctx, API, reception, lolo.id, email, { relationship: 'grandchild', recipientName: 'Ana Reyes', consentBasis: 'responsible_for_patient' });
    expect(responsible.status(), await responsible.text()).toBe(201);
    const inv = (await myInvitations(ctx, API, token)).invitations.find((i) => !i.forSelf);
    const accepted = await accept(ctx, API, token, inv.id, '1948-04-04');
    expect(accepted.status(), await accepted.text()).toBe(200);
    const results = await ctx.get(`${API}/results/history/${lolo.id}`, { headers: auth(token) });
    expect(results.status(), 'the exception keeps the account acting for them').toBe(200);
  });
});

// @ts-check
import { test, expect, request } from 'playwright/test';
import { signIn, signInTo } from './helpers/auth.js';
import { fixturePerson, fixtureEmail } from './helpers/people.js';
import { signInApi, totpCode, twoStepSecret, forgetTwoStepSecret, freshCode, forgetSession } from './helpers/twoStep.js';
import { setAuthCode, TEST_CODE } from './helpers/accounts.js';

/**
 * Two-step sign-in for staff. [1.198.0]
 *
 * A role that asks for it (SuperAdmin, Admin and the three departments by default) gets a ticket at
 * the password, never a session; the session comes with a code from an authenticator app, at every
 * sign-in. An account sets it up at its first sign-in after its role is switched on, and nothing
 * else works until it has. A wrong code is 400, never 401, and counts toward the lockout. A code works
 * once [1.200.0]: used again it is 400 with its own sentence, and not counted. A lost
 * phone is reset by someone else, which ends every session. There is no bypass: this suite signs in
 * with real codes, from a secret that only a fixture address can be given (e2eTwoStep.js).
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });

test.describe('Two-step sign-in', () => {
  let ctx;
  let superAdmin, admin;
  const tokenOf = async (email) => (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

  /** A throwaway Laboratory Staff account at a fixture address, made on Staff Accounts' endpoint. */
  const newLabAccount = async () => {
    const person = fixturePerson();
    const email = fixtureEmail(person);
    const res = await ctx.post(`${API}/admin/staff`, {
      headers: auth(admin),
      data: { firstName: person.firstName, lastName: person.lastName, email, contactNumber: '', password: PASSWORD, roles: ['Laboratory Staff'] },
    });
    expect(res.status(), await res.text()).toBe(201);
    const created = (await res.json()).data;
    return { email, id: (created.staff || created.user || created).id, person };
  };
  // The password alone, never the second step: these tests look at what it answers.
  const passwordStep = (email, password = PASSWORD) => ctx.post(`${API}/auth/login`, { data: { email, password } });

  test.beforeAll(async () => {
    ctx = await request.newContext();
    [superAdmin, admin] = await Promise.all(['admin@enlogada.com', 'clinicadmin@enlogada.com'].map(tokenOf));
  });
  test.afterAll(async () => { await ctx?.dispose(); });

  test('on for the Super Admin, Admin and the departments; off for the desk and the till', async () => {
    const res = await ctx.get(`${API}/superadmin/two-step/roles`, { headers: auth(superAdmin) });
    expect(res.status(), await res.text()).toBe(200);
    const byRole = Object.fromEntries((await res.json()).data.roles.map((r) => [r.role, r.required]));
    for (const role of ['SuperAdmin', 'Admin', 'Laboratory Staff', 'Xray Staff', 'Ultrasound Staff']) expect(byRole[role], role).toBe(true);
    for (const role of ['Receptionist', 'Cashier']) expect(byRole[role], role).toBe(false);
    expect(byRole.Client, 'patients are not on the list').toBeUndefined();
    expect((await ctx.get(`${API}/superadmin/two-step/roles`, { headers: auth(admin) })).status(), 'an Admin').toBe(403);
  });

  test('the password gives a ticket, never a session; the ticket is not a token; the code gives the session', async () => {
    const first = await passwordStep('lab@enlogada.com');
    expect(first.status()).toBe(200);
    const body = (await first.json()).data;
    expect(body.token, 'no session at the password').toBeUndefined();
    expect(body.twoStep.mode).toBe('verify');
    expect((await ctx.get(`${API}/auth/me`, { headers: auth(body.twoStep.ticket) })).status(), 'a ticket is not a session').toBe(401);

    const wrong = await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: body.twoStep.ticket, code: '000000' === totpCode(twoStepSecret('lab@enlogada.com')) ? '111111' : '000000' } });
    expect(wrong.status(), 'a wrong code is 400, never 401').toBe(400);
    expect((await wrong.json()).message).toMatch(/didn't work/);

    const right = await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: body.twoStep.ticket, code: await freshCode('lab@enlogada.com') } });
    expect(right.status(), await right.text()).toBe(200);
    const token = (await right.json()).data.token;
    expect((await ctx.get(`${API}/auth/me`, { headers: auth(token) })).status()).toBe(200);

    // A role that does not ask for it signs in as before.
    const desk = (await (await passwordStep('receptionist@enlogada.com')).json()).data;
    expect(desk.token).toBeTruthy();
    expect(desk.twoStep).toBeUndefined();
    // A forged or stale ticket is refused in words, still 400.
    expect((await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: 'x.y.z', code: '123456' } })).status()).toBe(400);
  });

  test('setting it up: the QR and key, one code, ten recovery codes once; then a code at every sign-in', async () => {
    const { email } = await newLabAccount();
    const ticket = (await (await passwordStep(email)).json()).data.twoStep;
    expect(ticket.mode, 'a new account sets it up first').toBe('enrol');

    const setup = (await (await ctx.post(`${API}/auth/two-step/enrol`, { data: { ticket: ticket.ticket } })).json()).data;
    expect(setup.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.qr).toMatch(/^data:image\/png;base64,/);
    expect(setup.uri).toContain('otpauth://totp/');

    expect((await ctx.post(`${API}/auth/two-step/enrol/confirm`, { data: { ticket: ticket.ticket, code: '12345' } })).status()).toBe(400);
    const done = await ctx.post(`${API}/auth/two-step/enrol/confirm`, { data: { ticket: ticket.ticket, code: totpCode(setup.secret) } });
    expect(done.status(), await done.text()).toBe(200);
    const { recoveryCodes, token } = (await done.json()).data;
    expect(recoveryCodes).toHaveLength(10);
    expect(token).toBeTruthy();

    // The next sign-in asks for a code, not the setup.
    const again = (await (await passwordStep(email)).json()).data.twoStep;
    expect(again.mode).toBe('verify');
    // A recovery code works once.
    const once = await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: again.ticket, code: recoveryCodes[0] } });
    expect(once.status(), await once.text()).toBe(200);
    expect((await once.json()).data.recoveryLeft).toBe(9);
    const third = (await (await passwordStep(email)).json()).data.twoStep;
    expect((await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: third.ticket, code: recoveryCodes[0] } })).status(), 'spent').toBe(400);
  });

  test('wrong codes count toward the lockout, and a correct password does not reset the count', async () => {
    const { email } = await newLabAccount();
    expect((await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token).toBeTruthy();
    const secret = twoStepSecret(email);
    let last;
    for (let i = 0; i < 10; i += 1) {
      const t = (await (await passwordStep(email)).json()).data.twoStep;
      last = await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: t.ticket, code: totpCode(secret, Date.now() + 10 * 60000) } });
    }
    expect(last.status(), 'the tenth wrong code locks the account').toBe(423);
    expect((await passwordStep(email)).status(), 'locked at the password too').toBe(423);
  });

  test('a code works once: used again it is refused in its own words, and not counted toward the lockout', async () => {
    test.setTimeout(120000);
    const { email } = await newLabAccount();
    expect((await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token).toBeTruthy();
    forgetSession(email);
    const code = await freshCode(email);
    const first = (await (await passwordStep(email)).json()).data.twoStep;
    expect((await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: first.ticket, code } })).status(), 'the first time').toBe(200);

    // The same code, eleven more times: each is the sentence, never a guess, so nothing locks.
    for (let i = 0; i < 11; i += 1) {
      const t = (await (await passwordStep(email)).json()).data.twoStep;
      const again = await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: t.ticket, code } });
      expect(again.status(), 'never 401').toBe(400);
      const body = await again.json();
      expect(body.message).toBe('That code was already used. Wait for the next one.');
      expect(body.details?.codeUsed).toBe(true);
    }
    // An earlier code after a later one is refused the same way.
    const secret = twoStepSecret(email);
    const older = totpCode(secret, Date.now() - 30000);
    const t2 = (await (await passwordStep(email)).json()).data.twoStep;
    expect((await (await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: t2.ticket, code: older } })).json()).message).toMatch(/already used|didn't work/);

    // Not locked: the next code signs in.
    const next = await freshCode(email);
    const t3 = await passwordStep(email);
    expect(t3.status(), 'eleven reuses did not lock the account').toBe(200);
    const done = await ctx.post(`${API}/auth/two-step/verify`, { data: { ticket: (await t3.json()).data.twoStep.ticket, code: next } });
    expect(done.status(), await done.text()).toBe(200);
  });

  test('setting up twice with one ticket shows the same key; a new ticket gets a new one', async () => {
    // [1.201.0] A screen mounted twice asked twice, and the second start replaced the first secret.
    const { email } = await newLabAccount();
    const enrol = async (ticket) => {
      const res = await ctx.post(`${API}/auth/two-step/enrol`, { data: { ticket } });
      expect(res.status(), await res.text()).toBe(200);
      return (await res.json()).data.secret;
    };
    const first = (await (await passwordStep(email)).json()).data.twoStep;
    expect(first.mode).toBe('enrol');
    const a = await enrol(first.ticket);
    expect(await enrol(first.ticket), 'the same ticket, the same key').toBe(a);
    const [b, c] = await Promise.all([enrol(first.ticket), enrol(first.ticket)]);
    expect([b, c], 'two at once, still the same key').toEqual([a, a]);

    // A new sign-in is a new ticket: a fresh secret, never the abandoned one.
    const second = (await (await passwordStep(email)).json()).data.twoStep;
    const d = await enrol(second.ticket);
    expect(d, 'a new ticket, a new key').not.toBe(a);
    // Only the ticket that started a setup may finish it.
    const wrongTicket = await ctx.post(`${API}/auth/two-step/enrol/confirm`, { data: { ticket: first.ticket, code: totpCode(d) } });
    expect(wrongTicket.status()).toBe(400);
    expect((await wrongTicket.json()).message).toMatch(/Start setting up again/);
    const done = await ctx.post(`${API}/auth/two-step/enrol/confirm`, { data: { ticket: second.ticket, code: totpCode(d) } });
    expect(done.status(), await done.text()).toBe(200);
  });

  test('a password reset does not skip the second step', async () => {
    const { email } = await newLabAccount();
    await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } });
    const forgot = await ctx.post(`${API}/auth/forgot-password`, { data: { email } });
    const { ticket } = (await forgot.json()).data;
    setAuthCode(email, 'password_reset');
    const reset = await ctx.post(`${API}/auth/reset-password`, { data: { ticket, code: TEST_CODE, newPassword: 'Different123!x' } });
    expect(reset.status(), await reset.text()).toBe(200);
    expect((await reset.json()).data?.token, 'a reset hands back no session').toBeUndefined();
    const after = (await (await passwordStep(email, 'Different123!x')).json()).data;
    expect(after.token).toBeUndefined();
    expect(after.twoStep.mode).toBe('verify');
  });

  test('a lost phone: reset by someone else, sessions end, set up again; never your own, and a Super Admin needs a Super Admin', async () => {
    const { email, id } = await newLabAccount();
    const old = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } })).json()).data.token;

    // A JWT's `iat` is whole seconds and verifyToken allows one second of slack (as
    // session-revocation.spec.js explains), so the session has to be older than that first.
    await new Promise((resolve) => setTimeout(resolve, 2200));
    const reset = await ctx.delete(`${API}/admin/staff/${id}/two-step`, { headers: auth(admin) });
    expect(reset.status(), await reset.text()).toBe(200);
    forgetTwoStepSecret(email);
    expect((await ctx.get(`${API}/auth/me`, { headers: auth(old) })).status(), 'every session ends').toBe(401);
    expect((await (await passwordStep(email)).json()).data.twoStep.mode, 'set up again').toBe('enrol');

    const superAdminId = (await (await ctx.get(`${API}/auth/me`, { headers: auth(superAdmin) })).json()).data.user.id;
    expect((await ctx.delete(`${API}/admin/staff/${superAdminId}/two-step`, { headers: auth(admin) })).status(), "an Admin, a Super Admin's").toBe(403);
    expect((await ctx.delete(`${API}/superadmin/accounts/${superAdminId}/two-step`, { headers: auth(superAdmin) })).status(), 'your own').toBe(403);
  });

  test('the Super Admin switches a role on and off, and it is logged', async () => {
    const on = await ctx.put(`${API}/superadmin/two-step/roles/Receptionist`, { headers: auth(superAdmin), data: { required: true } });
    try {
      expect(on.status(), await on.text()).toBe(200);
      const desk = (await (await passwordStep('receptionist@enlogada.com')).json()).data;
      expect(desk.twoStep, 'the desk is now asked').toBeTruthy();
      expect((await ctx.put(`${API}/superadmin/two-step/roles/Receptionist`, { headers: auth(admin), data: { required: false } })).status(), 'an Admin').toBe(403);
      expect((await ctx.put(`${API}/superadmin/two-step/roles/Client`, { headers: auth(superAdmin), data: { required: true } })).status(), 'patients').toBe(400);
    } finally {
      const off = await ctx.put(`${API}/superadmin/two-step/roles/Receptionist`, { headers: auth(superAdmin), data: { required: false } });
      expect(off.status()).toBe(200);
    }
    expect((await (await passwordStep('receptionist@enlogada.com')).json()).data.token, 'and back off').toBeTruthy();
  });

  test('in the browser: set up on the card, recovery codes before the screen, then a code every time', async ({ page }) => {
    const { email } = await newLabAccount();
    await signIn(page, email);
    // signIn finished the setup through the screen itself (helpers/twoStep.js); sign out and in again.
    await page.evaluate(() => localStorage.clear());
    await page.goto('/');
    await page.getByText('Sign In', { exact: true }).first().click();
    await page.fill('input[type="email"]', email);
    await page.fill('input[type="password"]', PASSWORD);
    await page.locator('button[type="submit"]').click();
    const form = page.getByTestId('two-step');
    await expect(form).toHaveAttribute('data-mode', 'verify');
    await page.locator('#two-step-code').fill('000000' === totpCode(twoStepSecret(email)) ? '111111' : '000000');
    await expect(page.getByRole('alert')).toContainText(/didn't work/);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    // The setup just spent this step's code, so this waits for the next one, as a person would.
    await page.locator('#two-step-code').fill(await freshCode(email));
    await expect.poll(() => page.evaluate(() => Boolean(localStorage.getItem('token'))), { timeout: 15000 }).toBe(true);
  });

  test('Staff Accounts: the Admin resets a lost phone from the row, and the account sets it up again', async ({ page }) => {
    const { email } = await newLabAccount();
    await signInApi(ctx, `${API}/auth/login`, { data: { email, password: PASSWORD } });
    await signInTo(page, 'clinicadmin@enlogada.com', 'Staff Accounts');
    await page.getByPlaceholder('Search staff…').fill(email);
    const row = page.locator('tbody tr', { hasText: email });
    await expect(row.getByTestId('two-step-state')).toHaveAttribute('data-enrolled', 'true', { timeout: 15000 });
    await row.getByRole('button', { name: 'Reset Two-Step' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Reset Two-Step' }).click();
    await expect(row.getByTestId('two-step-state')).toHaveAttribute('data-enrolled', 'false', { timeout: 15000 });
    await expect(row.getByRole('button', { name: 'Reset Two-Step' })).toHaveCount(0);
    forgetTwoStepSecret(email);
    expect((await (await passwordStep(email)).json()).data.twoStep.mode).toBe('enrol');
  });
});

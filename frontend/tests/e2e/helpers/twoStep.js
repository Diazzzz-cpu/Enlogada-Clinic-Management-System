// @ts-check
import crypto from 'node:crypto';
import { runScript } from './backendScript.js';

/**
 * Two-step sign-in, for specs. [1.198.0]
 *
 * The app has no bypass, so a spec signs in the way a person does: the password, then the code an
 * authenticator app would show. The code is computed here (RFC 6238, as backend/src/utils/totp.js)
 * from the account's secret, which backend/src/scripts/e2eTwoStep.js hands over for a FIXTURE
 * address only: it sets the suite's known secret on an account not set up yet, and prints the
 * account's own when it is (so a demo account the owner enrolled on a phone keeps that phone).
 *
 * `signInApi(ctx, url, options)` replaces `ctx.post(url, options)` for /auth/login: the same
 * request, and when the answer is a two-step ticket, the second step too. It returns the LAST
 * response, so `.status()`, `.ok()` and `.json().data.token` read as they did; a refusal at the
 * password comes back untouched. [1.200.0] A code works once, so for a two-step account it reuses a
 * session the run already holds while the server honours it (see "A code works once" below).
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of String(text).toUpperCase().replace(/=+$/, '')) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Not a base32 secret.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The 6-digit code for now. */
export function totpCode(secret, atMs = Date.now()) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(atMs / 1000 / 30)));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0x0f;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}

const secrets = new Map();

/** The fixture account's secret (set to the suite's known one if it has none). Cached per run. */
export function twoStepSecret(email) {
  const key = String(email).toLowerCase();
  if (!secrets.has(key)) {
    const out = runScript('e2eTwoStep.js', [`--email=${key}`], `two-step secret for ${key}`);
    const json = JSON.parse(out.trim().split('\n').pop());
    secrets.set(key, json[key]);
  }
  return secrets.get(key);
}

/** After a spec resets someone's second step, the cached secret is no longer theirs. */
export function forgetTwoStepSecret(email) {
  secrets.delete(String(email).toLowerCase());
}

/** Puts an account back to "not set up" (fixtures only). */
export function resetTwoStepFixture(email) {
  runScript('e2eTwoStep.js', [`--email=${String(email).toLowerCase()}`, '--reset'], `reset two-step for ${email}`);
  forgetTwoStepSecret(email);
}

// ── [1.200.0] A code works once ────────────────────────────────────────────────────────────────
//
// The server refuses a code for a time step the account already used (RFC 6238 section 5.2), so the
// suite can sign an account in with a CODE at most once every 30 seconds, and it signs the same staff
// accounts in far more often than that. Nothing is weakened for it. Instead:
//   - where a spec only needs to be signed in, a session this run already holds for the account is
//     reused, after asking the server it is still good (a password change or a reset ends it);
//   - where a fresh sign-in is needed, the next code is waited for;
//   - a code another process spent (the width checker, a script) is answered "already used", and the
//     next code is waited for.

const STEP_MS = 30000;
const lastStep = new Map(); // email -> the last step this process signed in with
const sessions = new Map(); // email -> { token, user }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const key = (email) => String(email || '').toLowerCase();
const stepNow = () => Math.floor(Date.now() / STEP_MS);

/** Whether a code is ready now without waiting (this process has not used this step). */
const freshNow = (email) => !lastStep.has(key(email)) || stepNow() > lastStep.get(key(email));

/** Records that a step was spent, by this process or (learnt from a refusal) by another. */
export function markStepUsed(email, step = stepNow()) {
  const k = key(email);
  lastStep.set(k, Math.max(step, lastStep.get(k) ?? -Infinity));
}

/**
 * The code to type now, for a step not yet used: waits for the next step when this one is spent.
 * `secret` defaults to the fixture account's own (e2eTwoStep.js).
 */
export async function freshCode(email, secret = null) {
  const k = key(email);
  const last = lastStep.get(k);
  if (last !== undefined && stepNow() <= last) await sleep((last + 1) * STEP_MS - Date.now() + 300);
  const step = stepNow();
  lastStep.set(k, step);
  return totpCode(secret || twoStepSecret(email), step * STEP_MS + 1000);
}

/** A refusal that means "right code, already spent": wait for the next one. */
async function codeWasUsed(res) {
  if (res.status() !== 400) return false;
  const body = await res.json().catch(() => null);
  return Boolean(body?.details?.codeUsed) || /already used/i.test(body?.message || '');
}

/** An APIResponse-shaped answer for a reused session: what a sign-in would have returned. */
function sessionResponse(data) {
  const body = { status: 'success', message: 'Login successful.', data };
  return {
    ok: () => true,
    status: () => 200,
    statusText: () => 'OK',
    headers: () => ({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
    body: async () => Buffer.from(JSON.stringify(body)),
  };
}

/** Remembers the session a sign-in produced, for reuse. */
function keepSession(email, data) {
  if (data?.token) sessions.set(key(email), { token: data.token, user: data.user });
}

/** Forget a held session (a spec that must sign in afresh, or after it changed the account). */
export function forgetSession(email) {
  sessions.delete(key(email));
}

/**
 * POST /auth/login and, when a second step is asked for, the code. For an account whose role asks for
 * two-step sign-in, a session this run already holds is reused while the server still honours it.
 */
export async function signInApi(ctx, url, options = {}) {
  const email = options?.data?.email;
  const base = url.replace(/\/auth\/login$/, '');
  const held = sessions.get(key(email));
  if (held) {
    const me = await ctx.get(`${base}/auth/me`, { headers: { Authorization: `Bearer ${held.token}` } });
    if (me.ok()) return sessionResponse({ token: held.token, user: (await me.json()).data?.user || held.user });
    forgetSession(email);
  }
  const res = await ctx.post(url, options);
  if (!res.ok()) return res;
  const body = await res.json().catch(() => null);
  const challenge = body?.data?.twoStep;
  if (!challenge) return res;
  let verify;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    verify = await ctx.post(`${base}/auth/two-step/verify`, { data: { ticket: challenge.ticket, code: await freshCode(email) } });
    if (verify.ok()) {
      keepSession(email, (await verify.json()).data);
      return verify;
    }
    if (!(await codeWasUsed(verify))) return verify;
    markStepUsed(email); // another process spent this step
  }
  return verify;
}

/** In the browser: put a held session in place of the sign-in, and say whether the app accepted it. */
async function reuseHeldSession(page, email, timeout) {
  const held = sessions.get(key(email));
  if (!held) return false;
  const me = page.waitForResponse((r) => /\/auth\/me(\?|$)/.test(r.url()) && r.request().method() === 'GET', { timeout }).catch(() => null);
  await page.evaluate((t) => localStorage.setItem('token', t), held.token);
  await page.reload();
  const answer = await me;
  if (answer && answer.status() === 200) return true;
  forgetSession(email);
  return false;
}

/** Types a code into the card and waits for the session, or for "already used" (then the next code). */
async function typeCode(page, email, timeout) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.locator('#two-step-code').fill(await freshCode(email));
    const outcome = await Promise.race([
      page.waitForFunction(() => Boolean(localStorage.getItem('token')), null, { timeout }).then(() => 'session'),
      page.getByRole('alert').filter({ hasText: /already used/i }).waitFor({ state: 'visible', timeout }).then(() => 'used'),
    ]).catch(() => 'neither');
    if (outcome === 'session') {
      const token = await page.evaluate(() => localStorage.getItem('token'));
      keepSession(email, { token });
      return;
    }
    if (outcome !== 'used') return;
    markStepUsed(email);
  }
}

/**
 * In the browser: once the password is in, finish the second step if the card asks for it. Resolves
 * true when it did. Setting up is done through the screen itself, from the key it shows. Asked for a
 * code when this step is already spent, it reuses a session this run holds for the account rather
 * than waiting; without one, it waits for the next code.
 */
export async function completeTwoStepInBrowser(page, email, { timeout = 20000 } = {}) {
  const form = page.getByTestId('two-step');
  const state = await Promise.race([
    form.waitFor({ state: 'visible', timeout }).then(() => 'two-step'),
    page.waitForFunction(() => Boolean(localStorage.getItem('token')), null, { timeout }).then(() => 'session'),
  ]).catch(() => 'neither');
  if (state !== 'two-step') return false;

  if ((await form.getAttribute('data-mode')) === 'enrol') {
    const keyEl = page.getByTestId('two-step-key');
    await keyEl.waitFor({ state: 'visible', timeout });
    const secret = await keyEl.getAttribute('data-key');
    await page.locator('#two-step-code').fill(await freshCode(email, secret));
    await page.getByTestId('two-step-recovery-codes').waitFor({ state: 'visible', timeout });
    await page.getByRole('checkbox', { name: /kept these codes/i }).check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    forgetTwoStepSecret(email);
    await page.waitForFunction(() => Boolean(localStorage.getItem('token')), null, { timeout }).catch(() => {});
    keepSession(email, { token: await page.evaluate(() => localStorage.getItem('token')) });
    return true;
  }
  if (!freshNow(email) && await reuseHeldSession(page, email, timeout)) return true;
  await typeCode(page, email, timeout);
  return true;
}

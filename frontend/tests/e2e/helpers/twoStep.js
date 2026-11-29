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
 * password comes back untouched.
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

/** POST /auth/login, then the second step when one is asked for. */
export async function signInApi(ctx, url, options = {}) {
  const res = await ctx.post(url, options);
  if (!res.ok()) return res;
  const body = await res.json().catch(() => null);
  const challenge = body?.data?.twoStep;
  if (!challenge) return res;
  const email = options?.data?.email;
  const base = url.replace(/\/auth\/login$/, '');
  const secret = twoStepSecret(email);
  return ctx.post(`${base}/auth/two-step/verify`, { data: { ticket: challenge.ticket, code: totpCode(secret) } });
}

/**
 * In the browser: once the password is in, finish the second step if the card asks for it.
 * Resolves true when it did. Enrolment is done through the screen itself, from the key it shows.
 */
export async function completeTwoStepInBrowser(page, email, { timeout = 20000 } = {}) {
  const form = page.getByTestId('two-step');
  const state = await Promise.race([
    form.waitFor({ state: 'visible', timeout }).then(() => 'two-step'),
    page.waitForFunction(() => Boolean(localStorage.getItem('token')), null, { timeout }).then(() => 'session'),
  ]).catch(() => 'neither');
  if (state !== 'two-step') return false;

  if ((await form.getAttribute('data-mode')) === 'enrol') {
    const key = page.getByTestId('two-step-key');
    await key.waitFor({ state: 'visible', timeout });
    const secret = await key.getAttribute('data-key');
    await page.locator('#two-step-code').fill(totpCode(secret));
    await page.getByTestId('two-step-recovery-codes').waitFor({ state: 'visible', timeout });
    await page.getByRole('checkbox', { name: /kept these codes/i }).check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    forgetTwoStepSecret(email);
    return true;
  }
  await page.locator('#two-step-code').fill(totpCode(twoStepSecret(email)));
  return true;
}

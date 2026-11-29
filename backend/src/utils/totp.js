const crypto = require('crypto');

/**
 * Two-step sign-in codes from an authenticator app: TOTP (RFC 6238) over HOTP (RFC 4226), on Node's
 * crypto alone. [1.198.0] Pure and unit-tested against the RFC's own test vectors.
 *
 * 30-second steps, 6 digits, HMAC-SHA1 (what every authenticator app reads from an otpauth:// URI by
 * default). A code is accepted for its own step and one either side, so a phone clock a little off
 * still signs in. [1.200.0] A code works once (RFC 6238 section 5.2): `matchingStep` says which step a
 * code is for, and a step at or before the last one the account used is refused.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

/** RFC 4648 base32, no padding: how an authenticator app is given a secret. */
function base32Encode(buffer) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(text) {
  const clean = String(text || '').toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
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

/** A new secret: 20 random bytes (160 bits, RFC 4226's recommendation), as base32. */
const generateSecret = () => base32Encode(crypto.randomBytes(20));

/** RFC 4226 HOTP for one counter. */
function hotp(secretBase32, counter, digits = DIGITS) {
  const key = base32Decode(secretBase32);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** RFC 6238 TOTP at a moment (milliseconds). */
const totp = (secretBase32, atMs = Date.now(), digits = DIGITS) => hotp(secretBase32, Math.floor(atMs / 1000 / STEP_SECONDS), digits);

/**
 * The time step `code` is the code for (now, or one step either side), or null. Every candidate is
 * compared, in constant time, whichever matched. [1.200.0]
 */
function matchingStep(secretBase32, code, atMs = Date.now(), window = 1) {
  const given = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const step = Math.floor(atMs / 1000 / STEP_SECONDS);
  let found = null;
  for (let d = -window; d <= window; d += 1) {
    const expected = Buffer.from(hotp(secretBase32, step + d));
    if (crypto.timingSafeEqual(expected, Buffer.from(given)) && found === null) found = step + d;
  }
  return found;
}

/** True when `code` is the code for now, or one step either side. */
const verifyTotp = (secretBase32, code, atMs = Date.now(), window = 1) => matchingStep(secretBase32, code, atMs, window) !== null;

/**
 * [1.200.0] Whether a code for `step` may be accepted after `lastStep` was: only a LATER step (RFC 6238
 * section 5.2). The rule twoStepRepository.claimStep applies in one statement.
 */
const isFreshStep = (lastStep, step) => step !== null && step !== undefined
  && (lastStep === null || lastStep === undefined || Number(step) > Number(lastStep));

/** The URI an authenticator app reads from the QR. */
const otpauthUri = ({ secret, account, issuer }) =>
  `otpauth://totp/${encodeURIComponent(`${issuer}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;

/** One-time recovery codes: ten, each "XXXXX-XXXXX" from an unambiguous alphabet. */
function generateRecoveryCodes(n = 10) {
  const chars = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
  return Array.from({ length: n }, () => {
    const bytes = crypto.randomBytes(10);
    const s = [...bytes].map((b) => chars[b % chars.length]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}
const normaliseRecoveryCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

module.exports = {
  base32Encode, base32Decode, generateSecret, hotp, totp, verifyTotp, matchingStep, isFreshStep, otpauthUri,
  generateRecoveryCodes, normaliseRecoveryCode, STEP_SECONDS, DIGITS,
};

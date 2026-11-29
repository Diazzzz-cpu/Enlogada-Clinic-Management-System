const crypto = require('crypto');

/**
 * Encrypts a two-step secret at rest. [1.198.0] AES-256-GCM; the key is derived from
 * TWO_STEP_ENCRYPTION_KEY when set, else from JWT_SECRET, the way utils/authCodes.js keys its HMAC
 * (an HMAC of a fixed label under the secret), so no second secret is required to run. Changing the
 * key makes every stored secret unreadable, and everyone enrols again (docs/DEPLOYMENT.md).
 *
 * Stored as "v1:<iv>:<tag>:<ciphertext>", base64url. Never the secret in plain text.
 */
const LABEL = 'enlogada-two-step-secret-v1';

function key() {
  const base = process.env.TWO_STEP_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!base) throw new Error('No key to encrypt two-step secrets with: set JWT_SECRET (or TWO_STEP_ENCRYPTION_KEY).');
  return crypto.createHmac('sha256', base).update(LABEL).digest();
}

function seal(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join(':');
}

/** The secret, or null when it cannot be read (the key changed, or the value is not ours). */
function open(sealed) {
  try {
    const [v, iv, tag, ct] = String(sealed || '').split(':');
    if (v !== 'v1') return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** A recovery code as stored: an HMAC under the same key, so the database never holds a usable code. */
const hashRecoveryCode = (normalised) => crypto.createHmac('sha256', key()).update(`recovery:${normalised}`).digest('hex');

module.exports = { seal, open, hashRecoveryCode };

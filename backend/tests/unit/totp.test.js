const test = require('node:test');
const assert = require('node:assert/strict');
const {
  base32Encode, base32Decode, hotp, totp, verifyTotp, otpauthUri, generateRecoveryCodes, normaliseRecoveryCode, generateSecret,
} = require('../../src/utils/totp');

// Two-step sign-in. [1.198.0] RFC 4226 / RFC 6238 test vectors: the secret "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('base32 round-trips, and the RFC secret encodes as the RFC says', () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(base32Decode(RFC_SECRET).toString(), '12345678901234567890');
  const s = generateSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(base32Encode(base32Decode(s)), s);
});

test('HOTP matches RFC 4226 Appendix D', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  expected.forEach((code, counter) => assert.equal(hotp(RFC_SECRET, counter), code));
});

test('TOTP matches RFC 6238 Appendix B (SHA-1, the last six digits)', () => {
  // The RFC lists eight-digit values; six digits are their last six.
  assert.equal(totp(RFC_SECRET, 59 * 1000), '287082');
  assert.equal(totp(RFC_SECRET, 1111111109 * 1000), '081804');
  assert.equal(totp(RFC_SECRET, 1234567890 * 1000), '005924');
  assert.equal(totp(RFC_SECRET, 2000000000 * 1000), '279037');
});

test('a code is accepted for its step and one either side, and nothing else', () => {
  const at = 1234567890 * 1000;
  assert.equal(verifyTotp(RFC_SECRET, '005924', at), true);
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at - 30000), at), true, 'the step before');
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at + 30000), at), true, 'the step after');
  assert.equal(verifyTotp(RFC_SECRET, totp(RFC_SECRET, at - 90000), at), false, 'three steps back');
  assert.equal(verifyTotp(RFC_SECRET, '12345', at), false);
  assert.equal(verifyTotp(RFC_SECRET, 'abcdef', at), false);
  assert.equal(verifyTotp(RFC_SECRET, '', at), false);
});

test('the otpauth URI and the recovery codes', () => {
  const uri = otpauthUri({ secret: 'ABC', account: 'lab@clinic.test', issuer: 'Enlogada Clinic' });
  assert.equal(uri, 'otpauth://totp/Enlogada%20Clinic%3Alab%40clinic.test?secret=ABC&issuer=Enlogada%20Clinic&algorithm=SHA1&digits=6&period=30');
  const codes = generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[A-HJKMNP-TV-Z2-9]{5}-[A-HJKMNP-TV-Z2-9]{5}$/);
  assert.equal(normaliseRecoveryCode('abcde-12345 '), 'ABCDE12345');
});

// [1.200.0] A code works once (RFC 6238 section 5.2): which step a code is for, and whether it is fresh.
const { matchingStep, isFreshStep } = require('../../src/utils/totp');

test('matchingStep names the step a code is for, within one step either side', () => {
  const at = 1234567890 * 1000;
  const step = Math.floor(at / 30000);
  assert.equal(matchingStep(RFC_SECRET, totp(RFC_SECRET, at), at), step);
  assert.equal(matchingStep(RFC_SECRET, totp(RFC_SECRET, at - 30000), at), step - 1);
  assert.equal(matchingStep(RFC_SECRET, totp(RFC_SECRET, at + 30000), at), step + 1);
  assert.equal(matchingStep(RFC_SECRET, totp(RFC_SECRET, at - 90000), at), null);
  assert.equal(matchingStep(RFC_SECRET, 'abcdef', at), null);
});

test('a step is fresh only when it is later than the last one used', () => {
  assert.equal(isFreshStep(null, 100), true, 'never used');
  assert.equal(isFreshStep(100, 101), true, 'the next code');
  assert.equal(isFreshStep(100, 100), false, 'the same code again');
  assert.equal(isFreshStep(100, 99), false, 'an earlier code after a later one');
  assert.equal(isFreshStep('100', 101), true, 'a BIGINT read back as text');
  assert.equal(isFreshStep(100, null), false, 'no code at all');
});

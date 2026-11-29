const test = require('node:test');
const assert = require('node:assert/strict');

// Two-step sign-in. [1.198.0] The secret is stored encrypted, and a changed key reads as "not set up".
process.env.JWT_SECRET = process.env.JWT_SECRET || 'unit-test-secret-that-is-long-enough-0123456789';
const { seal, open, hashRecoveryCode } = require('../../src/utils/secretBox');

test('a sealed secret opens to itself, and never reads as the secret', () => {
  const sealed = seal('JBSWY3DPEHPK3PXP');
  assert.match(sealed, /^v1:[^:]+:[^:]+:[^:]+$/);
  assert.equal(sealed.includes('JBSWY3DPEHPK3PXP'), false);
  assert.equal(open(sealed), 'JBSWY3DPEHPK3PXP');
  assert.notEqual(seal('JBSWY3DPEHPK3PXP'), sealed, 'a fresh IV each time');
});

test('tampered, foreign or empty values open to null, never throw', () => {
  const sealed = seal('ABC');
  const parts = sealed.split(':');
  parts[3] = Buffer.from('xyz').toString('base64url');
  assert.equal(open(parts.join(':')), null);
  assert.equal(open('v2:a:b:c'), null);
  assert.equal(open(''), null);
  assert.equal(open(null), null);
});

test('a changed key makes every stored secret unreadable', () => {
  const sealed = seal('ABC');
  const before = process.env.TWO_STEP_ENCRYPTION_KEY;
  process.env.TWO_STEP_ENCRYPTION_KEY = 'a-different-key-entirely-0123456789abcdef';
  try {
    assert.equal(open(sealed), null);
  } finally {
    if (before === undefined) delete process.env.TWO_STEP_ENCRYPTION_KEY;
    else process.env.TWO_STEP_ENCRYPTION_KEY = before;
  }
  assert.equal(open(sealed), 'ABC');
});

test('a recovery code is stored as a keyed hash', () => {
  const h = hashRecoveryCode('ABCDE12345');
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(h, hashRecoveryCode('ABCDE12345'));
  assert.notEqual(h, hashRecoveryCode('ABCDE12346'));
});

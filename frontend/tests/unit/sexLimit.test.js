import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { blocks, packageSexLimit, sexLimitLabel } from '../../src/lib/sexLimit';

// The server's rule, read directly, so the picker can never disagree with what booking refuses.
const server = createRequire(import.meta.url)('../../../backend/src/utils/sexLimit.js');

const LIMITS = [null, 'Female', 'Male'];
const SEXES = ['Female', 'Male'];

describe('the picker and the server agree on who a test is for', () => {
  it.each(LIMITS.flatMap((l) => SEXES.map((s) => [l, s])))('limit %s, patient %s', (limit, sex) => {
    expect(blocks(limit, sex)).toBe(server.blocks(limit, sex));
  });

  it.each([
    [[null, null]], [[null, 'Female']], [['Female', 'Female']], [['Male']], [['Female', 'Male']], [[]],
  ])('a package of %j takes the same limit', (limits) => {
    const tests = limits.map((sexLimit) => ({ sexLimit }));
    expect(packageSexLimit(tests)).toEqual(server.packageSexLimit(tests));
    for (const own of [null, 'Female', 'Male']) {
      expect(packageSexLimit(tests, own)).toEqual(server.packageSexLimit(tests, own));
    }
  });
});

describe('sexLimitLabel', () => {
  it('names who it is for, and says nothing for anyone', () => {
    expect(sexLimitLabel('Female')).toBe('For female patients');
    expect(sexLimitLabel(null)).toBe('');
  });

  it('does not block when the patient is not known yet', () => {
    expect(blocks('Female', undefined)).toBe(false);
  });
});

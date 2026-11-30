import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { SENIOR_AGE, seniorRefusal } from '../../src/lib/statutoryDiscount.js';

// [1.203.0] The Senior Citizen discount's age is one figure per side, and the two sides agree.
const require = createRequire(import.meta.url);
const server = require('../../../backend/src/utils/priority.js');

describe('the Senior Citizen discount age', () => {
  it('is the server\'s figure', () => {
    expect(SENIOR_AGE).toBe(server.SENIOR_AGE);
    expect(SENIOR_AGE).toBe(60);
  });
  it('says why a younger profile cannot choose it, with its real age', () => {
    expect(seniorRefusal(28)).toBe('The Senior Citizen discount is for patients 60 and over (RA 9994). This profile is 28.');
    expect(seniorRefusal(59)).toMatch(/This profile is 59\.$/);
  });
  it('lets 60 and over choose it, and leaves an unknown age to the server', () => {
    expect(seniorRefusal(60)).toBeNull();
    expect(seniorRefusal(83)).toBeNull();
    expect(seniorRefusal(null)).toBeNull();
    expect(seniorRefusal(undefined)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { documentKindFor } from '../../src/lib/profileDocument.js';

const require = createRequire(import.meta.url);
const server = require('../../../backend/src/utils/profileDocument.js');

describe('which document proves who a profile is [1.208.0]', () => {
  const cases = [
    ['2008-12-02', '2026-12-02'], // 18 today
    ['2008-12-03', '2026-12-02'], // 18 tomorrow
    ['1980-01-01', '2026-12-02'],
    ['2020-05-05', '2026-12-02'],
    ['2004-02-29', '2022-02-28'],
  ];

  it('agrees with the server on every case', () => {
    for (const [birthdate, today] of cases) {
      expect(documentKindFor(birthdate, today), `${birthdate} on ${today}`).toBe(server.documentKindFor(birthdate, today));
    }
  });

  it('asks for nothing until the birthdate is filled in', () => {
    expect(documentKindFor('', '2026-12-02')).toBeNull();
    expect(documentKindFor('2030-01-01', '2026-12-02')).toBeNull();
  });
});

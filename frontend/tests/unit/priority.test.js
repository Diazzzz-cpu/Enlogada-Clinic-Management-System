import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { PRIORITY_LABEL, PRIORITY_REASONS, whoIsSeenFirst } from '../../src/lib/priority.js';

// [1.204.0] The badge and the "seen first" sentences name every reason the server can stamp.
const require = createRequire(import.meta.url);
const server = require('../../../backend/src/constants/queueOrder.js');
const serverLabels = require('../../../backend/src/utils/priority.js').REASON_LABEL;

describe('priority reasons in the browser', () => {
  it('are the server\'s reasons, in its order, ASAP included', () => {
    expect(PRIORITY_REASONS).toEqual(server.PRIORITY_REASONS);
    expect(PRIORITY_REASONS).toContain('asap');
  });
  it('carry the server\'s words', () => {
    expect(PRIORITY_LABEL).toEqual(serverLabels);
  });
  it('are all named in the sentence the Desk and the booking pass show', () => {
    expect(whoIsSeenFirst()).toBe('Senior citizens, PWDs, pregnant patients and ASAP requests');
  });
});

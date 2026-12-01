import { describe, it, expect } from 'vitest';
import { purgeFinished, readPending, stillPending, COMPLETE_MARK } from '../e2e/purgeOutcome.js';

// [1.204.0] The teardown counted a purge as done when it found any "E2E purge" line, so one that stopped
// after its first line read as a success and its run's window was never cleaned.
const first = '2026-12-01 08:36:07 [\x1b[32mINFO\x1b[39m]: E2E purge: 86 visit(s), 68 throwaway account(s)';
const done = `2026-12-01 08:36:09 [\x1b[32mINFO\x1b[39m]: ${COMPLETE_MARK}`;

describe('whether a purge finished', () => {
  it('finished only with its last line and a clean exit', () => {
    expect(purgeFinished({ status: 0, output: `${first}\n${done}\n` })).toEqual({
      finished: true, reason: null, summary: '2026-12-01 08:36:07 [INFO]: E2E purge: 86 visit(s), 68 throwaway account(s)',
    });
    expect(purgeFinished({ status: 0, output: 'INFO: Nothing to purge beyond fixtures. E2E purge complete.' }).finished).toBe(true);
  });
  it('the batch that left the bookings: its first line and nothing after is NOT done', () => {
    const r = purgeFinished({ status: 0, output: `${first}\n` });
    expect(r.finished).toBe(false);
    expect(r.reason).toContain('stopped before it finished');
  });
  it('a failure, a crash, a kill or a refused start is not done, and says which', () => {
    expect(purgeFinished({ status: 0, output: `${first}\nERROR: E2E purge failed (non-fatal): timeout\n` }).reason).toBe('failed (non-fatal): timeout');
    expect(purgeFinished({ status: 1, output: `${first}\n${done}` }).reason).toBe('exited with status 1');
    expect(purgeFinished({ status: null, signal: 'SIGTERM', output: first }).reason).toBe('was stopped (SIGTERM)');
    expect(purgeFinished({ error: Object.assign(new Error('x'), { code: 'ENOENT' }) }).reason).toBe('could not run: ENOENT');
  });
});

describe('the windows still owed a purge', () => {
  const a = { since: '2026-12-01T00:24:08.000Z', until: '2026-12-01T00:36:07.000Z' };
  const b = { since: '2026-12-01T01:25:00.000Z', until: '2026-12-01T01:49:43.000Z' };
  it('reads the file, and drops anything it cannot trust rather than guessing', () => {
    expect(readPending(JSON.stringify([a, b]))).toEqual([a, b]);
    expect(readPending('')).toEqual([]);
    expect(readPending('not json')).toEqual([]);
    expect(readPending(JSON.stringify([{ since: a.until, until: a.since }, { since: 'x', until: 'y' }, a]))).toEqual([a]);
  });
  it('keeps a retry that did not finish and this run if its own did not; forgets what finished', () => {
    expect(stillPending([{ ...a, finished: true }], { ...b, finished: true })).toEqual([]);
    expect(stillPending([{ ...a, finished: false }], { ...b, finished: true })).toEqual([a]);
    expect(stillPending([{ ...a, finished: true }], { ...b, finished: false })).toEqual([b]);
    expect(stillPending([], { ...b, finished: false })).toEqual([b]);
  });
});

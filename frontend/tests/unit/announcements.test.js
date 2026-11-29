import { describe, it, expect } from 'vitest';
import { endOf, daysBetween, stillShowing, toLocalInput } from '../../src/lib/announcements';

// [1.176.0] The home page's announcements: when one ends, and which are showing.
describe('announcement window', () => {
  const start = new Date(2026, 11, 12, 9, 0);

  it('lasting 13 days ends 13 days later, to the minute', () => {
    expect(endOf(start, 13).getTime()).toBe(new Date(2026, 11, 25, 9, 0).getTime());
    expect(endOf(start, '13').getTime()).toBe(new Date(2026, 11, 25, 9, 0).getTime());
  });

  it('no end for days that are not a whole number from 1 to 365', () => {
    for (const d of [0, 1.5, 366, '', 'abc']) expect(endOf(start, d)).toBeNull();
  });

  it('an edit starts from the whole days it was set for', () => {
    expect(daysBetween(start, endOf(start, 13))).toBe(13);
  });

  it('only those started and not yet ended are shown', () => {
    const now = new Date(2026, 11, 20, 12, 0);
    const items = [
      { id: 1, starts_at: start, ends_at: endOf(start, 13) },
      { id: 2, starts_at: start, ends_at: new Date(2026, 11, 20, 11, 59) },
      { id: 3, starts_at: new Date(2026, 11, 21), ends_at: new Date(2026, 11, 30) },
    ];
    expect(stillShowing(items, now).map((a) => a.id)).toEqual([1]);
  });

  it('a datetime-local value in local time', () => {
    expect(toLocalInput(new Date(2026, 0, 5, 7, 3))).toBe('2026-01-05T07:03');
  });
});

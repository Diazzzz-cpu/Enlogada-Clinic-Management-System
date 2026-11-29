import { describe, it, expect } from 'vitest';
import { calendarDate } from '../../src/lib/date.js';

/**
 * A birthdate is a calendar date, never a moment. [1.190.0] On this development PC Windows is set to
 * Singapore, which used UTC+7:30 before 1982, so midnight in Manila on 14 March 1980 read back as the
 * 13th through local getters. These hold on any computer, whatever its zone.
 */
describe('calendarDate', () => {
  it('takes a YYYY-MM-DD value as written', () => {
    expect(calendarDate('1980-03-14')).toBe('1980-03-14');
  });
  it('reads a DATE the API sent as an instant on the clinic\'s calendar: 1980, before Singapore moved to UTC+8', () => {
    // pg serialises DATE '1980-03-14' as midnight in Manila (UTC+8): 16:00 UTC the day before.
    expect(calendarDate('1980-03-13T16:00:00.000Z')).toBe('1980-03-14');
    // As it arrives from a server whose own clock used Singapore's 1980 offset (UTC+7:30).
    expect(calendarDate('1980-03-13T16:30:00.000Z')).toBe('1980-03-14');
  });
  it('a recent date, and the edges of the day', () => {
    expect(calendarDate('2017-02-13T16:00:00.000Z')).toBe('2017-02-14');
    expect(calendarDate('1975-06-29T16:00:00.000Z')).toBe('1975-06-30');
  });
  it('nothing, or nonsense, is an empty field rather than a wrong date', () => {
    expect(calendarDate(null)).toBe('');
    expect(calendarDate('')).toBe('');
    expect(calendarDate('not a date')).toBe('');
  });
});

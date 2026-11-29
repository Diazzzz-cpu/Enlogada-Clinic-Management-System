import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import {
  windowsForDay, windowLabel, arrivalSentence, bookingWindowLabel, windowStatusLabel, minuteOf,
} from '../../src/lib/arrivalWindows.js';

// Arrival windows. [1.192.0] The server decides what can be booked; the screens must cut and word
// the windows the same way, so the two are held to each other here.
const require = createRequire(import.meta.url);
const server = require('../../../backend/src/utils/arrivalWindows.js');

const DAYS = [
  { openMinutes: 480, closeMinutes: 1020, lunchStart: 720, lunchEnd: 780 },
  { openMinutes: 480, closeMinutes: 720, lunchStart: 720, lunchEnd: 780 },
  { openMinutes: 540, closeMinutes: 660, lunchStart: 720, lunchEnd: 780 },
  { openMinutes: 480, closeMinutes: 1020, windowMinutes: 60 },
  { openMinutes: 0, closeMinutes: 1439, lunchStart: 720, lunchEnd: 780 },
];

describe('the same windows as the server', () => {
  it.each(DAYS)('%o', (day) => {
    expect(windowsForDay(day)).toEqual(server.windowsForDay(day));
  });
  it('the same sentence', () => {
    for (const w of server.windowsForDay(DAYS[0])) {
      expect(arrivalSentence(w)).toBe(server.arrivalSentence(w));
      expect(windowLabel(w)).toBe(server.windowLabel(w));
    }
  });
});

describe('what a screen says about a booking and a window', () => {
  it('a booking with its window end, and one without', () => {
    expect(bookingWindowLabel({ scheduled_time: '08:00:00', window_end: '10:00' })).toBe('8:00 AM to 10:00 AM');
    expect(bookingWindowLabel({ scheduled_time: '13:00' })).toBe('From 1:00 PM');
    expect(bookingWindowLabel({})).toBe('');
  });
  it('a slot from the availability API', () => {
    expect(windowLabel({ time: '15:00', end: '17:00' })).toBe('3:00 PM to 5:00 PM');
    expect(windowStatusLabel({ status: 'available' })).toBe('Available');
    expect(windowStatusLabel({ status: 'almost' })).toBe('Almost full');
    expect(windowStatusLabel({ status: 'full' })).toBe('Full');
    expect(windowStatusLabel({ status: 'not_offered', reason: 'morning_only' })).toBe('Morning only');
    expect(windowStatusLabel({ status: 'not_offered', reason: 'first_window_only' })).toBe('First window only');
    expect(windowStatusLabel({ status: 'available', tooSoon: true })).toBe('Closed for booking');
    expect(minuteOf('7:05')).toBe(425);
  });
});

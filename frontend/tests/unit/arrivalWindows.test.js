import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import {
  windowsForDay, windowLabel, arrivalSentence, bookingWindowLabel, windowStatusLabel, windowFitNote, minuteOf,
  beThereBy, acknowledgementSentence, beThereByLabel,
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
  // [1.202.0] The last arrival at 3:30 PM, and a short last piece joining the window before it.
  { openMinutes: 480, closeMinutes: 1020, lunchStart: 720, lunchEnd: 780, lastArrival: 930 },
  { openMinutes: 480, closeMinutes: 615, lunchStart: 720, lunchEnd: 780 },
];

describe('the same windows as the server', () => {
  it.each(DAYS)('%o', (day) => {
    expect(windowsForDay(day)).toEqual(server.windowsForDay(day));
  });
  it('the same sentence, the same time to be there, the same tick', () => {
    const options = { leadMinutes: 20, openMinutes: 480 };
    for (const w of server.windowsForDay(DAYS[5])) {
      expect(arrivalSentence(w, options)).toBe(server.arrivalSentence(w, options));
      expect(beThereBy(w, options)).toBe(server.beThereBy(w, options));
      expect(acknowledgementSentence(w, options)).toBe(server.acknowledgementSentence(w, options));
      expect(windowLabel(w)).toBe(server.windowLabel(w));
    }
    expect(beThereByLabel({ be_there_by: '09:40' })).toBe('9:40 AM');
    expect(beThereByLabel({})).toBe('');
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
    expect(windowStatusLabel({ status: 'too_long', reason: 'too_long' })).toBe('Booked at the clinic');
    expect(windowStatusLabel({ status: 'full' })).toBe('Full');
    expect(windowStatusLabel({ status: 'not_offered', reason: 'morning_only' })).toBe('Morning only');
    expect(windowStatusLabel({ status: 'not_offered', reason: 'first_window_only' })).toBe('First window only');
    expect(windowStatusLabel({ status: 'available', tooSoon: true })).toBe('Closed for booking');
    expect(minuteOf('7:05')).toBe(425);
  });
});

// [1.199.0]
describe('windowFitNote', () => {
  const ultrasound = { department: 'Ultrasound', perWindow: 48, windowMinutes: 120 };
  it('says nothing for a test that fits the booking minutes', () => {
    expect(windowFitNote(15, ultrasound)).toBeNull();
    expect(windowFitNote(48, ultrasound)).toBeNull();
    expect(windowFitNote(null, ultrasound)).toBeNull();
  });
  it('says a longer test is booked only into an empty window', () => {
    expect(windowFitNote(50, ultrasound)).toMatch(/^Takes 50 minutes, more than Ultrasound's 48 booking minutes per window: .*nothing else booked/);
  });
  it('says a test longer than the window is booked at the clinic', () => {
    expect(windowFitNote(130, ultrasound)).toMatch(/longer than an arrival window \(120 minutes\): patients book it at the clinic/);
  });
  it('says nothing for a department that takes no online bookings', () => {
    expect(windowFitNote(50, { ...ultrasound, perWindow: 0 })).toBeNull();
  });
});

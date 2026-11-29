/**
 * Arrival windows, as the screens show them. [1.192.0]
 *
 * Mirrors backend/src/utils/arrivalWindows.js (windowsForDay and the one sentence a patient is told),
 * held to it by tests/unit/arrivalWindows.test.js. The server decides what can be booked; this only
 * words it and draws it.
 */

/** Minutes of the day for "HH:MM" or "HH:MM:SS"; NaN for anything else. */
export function minuteOf(time) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

/** "8:00 AM" for a minute of the day. */
export function clock(minute) {
  const m = ((minute % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** The windows of an open day, as the server cuts them. */
export function windowsForDay({ openMinutes, closeMinutes, windowMinutes = 120, lunchStart = null, lunchEnd = null, minMinutes = 30 }) {
  if (!Number.isFinite(openMinutes) || !Number.isFinite(closeMinutes) || closeMinutes <= openMinutes) return [];
  const length = Number.isFinite(windowMinutes) && windowMinutes >= 15 ? windowMinutes : 120;
  const hasLunch = Number.isFinite(lunchStart) && Number.isFinite(lunchEnd) && lunchStart < lunchEnd;
  const segments = hasLunch
    ? [[openMinutes, Math.min(closeMinutes, lunchStart)], [Math.max(openMinutes, lunchEnd), closeMinutes]]
    : [[openMinutes, closeMinutes]];
  const noon = hasLunch ? lunchStart : 720;
  const out = [];
  for (const [from, to] of segments) {
    if (to <= from) continue;
    for (let start = from; start < to; start += length) {
      const end = Math.min(start + length, to);
      if (end - start < minMinutes && start !== from) continue;
      out.push({ index: out.length, start, end, morning: start < noon });
    }
  }
  return out;
}

/** "8:00 AM to 10:00 AM" for a window, or for a slot from the availability API ({ time, end }). */
export function windowLabel(w) {
  if (!w) return '';
  const start = Number.isFinite(w.start) ? w.start : minuteOf(w.time);
  const end = Number.isFinite(w.end) ? w.end : minuteOf(w.end);
  if (!Number.isFinite(end)) return clock(start);
  return `${clock(start)} to ${clock(end)}`;
}

/** "Come any time from 8:00 AM to 10:00 AM. Patients are served in order of arrival." */
export const arrivalSentence = (w) => `Come any time from ${windowLabel(w)}. Patients are served in order of arrival.`;

/**
 * A booking's window from what a booking row carries: its stored start (`scheduled_time`) and, when the
 * API sends it, `window_end`. Without an end the start alone is said, never a made-up end.
 */
export function bookingWindow(booking) {
  const start = minuteOf(booking?.scheduled_time ?? booking?.time);
  const end = minuteOf(booking?.window_end ?? booking?.end);
  if (!Number.isFinite(start)) return null;
  return { start, end: Number.isFinite(end) ? end : NaN };
}

/** The label a list shows for a booking: "8:00 AM to 10:00 AM", or "from 8:00 AM" with no end on file. */
export function bookingWindowLabel(booking) {
  const w = bookingWindow(booking);
  if (!w) return '';
  return Number.isFinite(w.end) ? `${clock(w.start)} to ${clock(w.end)}` : `From ${clock(w.start)}`;
}

/** "Available", "Almost full", "Full", or why a test rules a window out. */
export function windowStatusLabel(slot) {
  if (slot?.tooSoon) return 'Closed for booking';
  switch (slot?.status) {
    case 'almost': return 'Almost full';
    case 'full': return 'Full';
    case 'not_offered': return slot.reason === 'first_window_only' ? 'First window only' : 'Morning only';
    // [1.199.0] Longer than a window: booked at the clinic, never "Full".
    case 'too_long': return 'Booked at the clinic';
    default: return 'Available';
  }
}

/**
 * [1.199.0] Services Catalog's note beside a test that is longer than its department's booking minutes
 * per window, or null. Such a test is booked online only into a window where nothing else is booked
 * for that department; longer than the window itself, it is booked at the clinic only. A department
 * whose booking minutes are 0 takes no online bookings at all (Clinic Schedule says so), so no note.
 */
export function windowFitNote(minutes, { department, perWindow, windowMinutes }) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0 || !Number.isFinite(perWindow) || perWindow <= 0) return null;
  if (Number.isFinite(windowMinutes) && m > windowMinutes) {
    return `Takes ${m} minutes, longer than an arrival window (${windowMinutes} minutes): patients book it at the clinic, not online.`;
  }
  if (m > perWindow) {
    return `Takes ${m} minutes, more than ${department}'s ${perWindow} booking minutes per window: it is booked online only into a window with nothing else booked for ${department}.`;
  }
  return null;
}

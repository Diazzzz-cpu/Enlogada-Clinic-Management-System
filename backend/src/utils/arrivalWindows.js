/**
 * Arrival windows instead of appointment times. [1.192.0]
 *
 * The clinic serves first come, first served, and a booking gets its queue ticket when the patient
 * checks in [1.92.0], so an exact time was a promise the clinic could not keep. A booking is now for a
 * date and a two-hour window ("Come any time from 8:00 AM to 10:00 AM"), and the window's start is
 * stored where the time used to be (appointments.scheduled_time).
 *
 * Pure and unit-tested: the windows of a day, the window a time falls in, and whether a window has
 * room for a booking's minutes in every department it needs. Minutes of the day throughout (8:00 AM
 * is 480), as the rest of the booking code counts them.
 */

const MINUTES_IN_DAY = 24 * 60;

/**
 * The windows of one open day: from opening, `windowMinutes` long, skipping the lunch gap; an hours
 * override that changes the day clips them. Each says whether it is a morning window (it starts before
 * lunch, or before noon when the clinic has no lunch gap).
 *
 * [1.202.0] The clinic accepts its last patient at `lastArrival` ("before 3:30pm"), so windows are cut from
 * opening to that time when it is earlier than closing, and a last piece shorter than half a window joins
 * the one before it: weekdays 8-10, 10-12, 1-3:30 (the 3:00-3:30 piece joins 1-3). Saturday (8-12) is
 * unchanged. A piece of half a window or more stays its own window (8:00-11:00 gives 8-10 and 10-11).
 *
 * @returns {{ index: number, start: number, end: number, morning: boolean }[]}
 */
function windowsForDay({
  openMinutes, closeMinutes: dayClose, windowMinutes = 120, lunchStart = null, lunchEnd = null, lastArrival = null,
}) {
  const closeMinutes = Number.isFinite(lastArrival) && lastArrival > openMinutes ? Math.min(dayClose, lastArrival) : dayClose;
  if (!Number.isFinite(openMinutes) || !Number.isFinite(closeMinutes) || closeMinutes <= openMinutes) return [];
  const length = Number.isFinite(windowMinutes) && windowMinutes >= 15 ? windowMinutes : 120;
  const hasLunch = Number.isFinite(lunchStart) && Number.isFinite(lunchEnd) && lunchStart < lunchEnd;
  const segments = hasLunch
    ? [[openMinutes, Math.min(closeMinutes, lunchStart)], [Math.max(openMinutes, lunchEnd), closeMinutes]]
    : [[openMinutes, closeMinutes]];
  const noon = hasLunch ? lunchStart : 12 * 60;
  const out = [];
  for (const [from, to] of segments) {
    if (to <= from) continue;
    for (let start = from; start < to; start += length) {
      const end = Math.min(start + length, to);
      // A last piece shorter than half a window joins the one before it in the same stretch.
      if (end - start < length / 2 && start !== from) { out[out.length - 1].end = end; continue; }
      out.push({ index: out.length, start, end, morning: start < noon });
    }
  }
  return out;
}

/**
 * The window a time belongs to, for an existing booking made at an exact time: the window holding
 * it; a time in the lunch gap goes to the next window (the patient planned to come about then, and
 * later is safer for a fasting test than earlier); after the last window, the last one.
 */
function windowFor(windows, minute) {
  if (!windows.length || !Number.isFinite(minute)) return null;
  const holding = windows.find((w) => minute >= w.start && minute < w.end);
  if (holding) return holding;
  return windows.find((w) => w.start > minute) || windows[windows.length - 1];
}

/** True when `minute` is the start of one of the windows: the only times a booking is made at. */
const isWindowStart = (windows, minute) => windows.some((w) => w.start === minute);

/**
 * The minutes a window holds for bookings in one department: the department's own figure for a full
 * window when the clinic set one, else the window's length times the booking share (40% of each window
 * by default, 60% held for walk-ins). A window cut short by the hours gets its share of either.
 */
function bookingMinutes(window, { windowMinutes = 120, bookingShare = 0.4, perWindow = null }) {
  const length = window.end - window.start;
  const full = Number.isFinite(perWindow) && perWindow >= 0 ? perWindow : windowMinutes * bookingShare;
  return Math.floor((full * length) / windowMinutes);
}

/**
 * Whether a window has room for a booking. `needed` and `used` are minutes by department; `capacity`
 * the window's booking minutes by department; `windowLength` the window's own minutes. Full when ANY
 * department the booking needs lacks the minutes (a package draws from every department it touches);
 * "almost" when, once booked, a needed department would have less than a quarter of its minutes left.
 *
 * [1.199.0] A department with nothing booked in the window takes ONE booking however long, up to the
 * window's own length: BPS w/ NST (50 minutes) never fitted Ultrasound's default 48, and every window
 * read full to a patient looking at an empty day. A booking after that is measured as before. A
 * department whose booking minutes are 0 takes no bookings, empty or not.
 *
 * A booking longer than the window itself (`too_long`, naming the departments) fits no window at all:
 * it is booked at the clinic (`tooLongSentence`), never reported as full.
 *
 * @returns {{ status: 'available'|'almost'|'full'|'too_long', short: string[] }}
 */
function windowRoom({ needed = {}, used = {}, capacity = {}, windowLength = null }) {
  const departments = Object.keys(needed).filter((d) => needed[d] > 0);
  const length = Number.isFinite(windowLength) && windowLength > 0 ? windowLength : null;
  const tooLong = length ? departments.filter((d) => needed[d] > length) : [];
  if (tooLong.length) return { status: 'too_long', short: tooLong };
  const fits = (d) => {
    const cap = capacity[d] || 0;
    const booked = used[d] || 0;
    if (booked + needed[d] <= cap) return true;
    return Boolean(length) && cap > 0 && booked === 0;
  };
  const short = departments.filter((d) => !fits(d));
  if (short.length) return { status: 'full', short };
  const tight = departments.some((d) => {
    const cap = capacity[d] || 0;
    return cap > 0 && cap - (used[d] || 0) - needed[d] < cap / 4;
  });
  return { status: tight ? 'almost' : 'available', short: [] };
}

/** [1.199.0] The refusal for a booking no window can hold: "BPS w/ NST is longer than ..." */
function tooLongSentence(names = []) {
  const list = names.length ? names.join(', ') : 'This test';
  const many = names.length > 1;
  return `${list} ${many ? 'are' : 'is'} longer than an arrival window, so ${many ? 'they are' : 'it is'} booked at the clinic, not online. Please call or visit the clinic to book ${many ? 'them' : 'it'}.`;
}

/**
 * Which windows a booking's tests allow (CHANGE 2): a "morning windows only" test leaves out every
 * window from lunch on, a "first window only" test (OGTT 75g) every window but the first. A package
 * takes the strictest rule of any test in it. `limits` is each test's `window_limit`.
 */
function allowedByTests(window, limits = []) {
  if (limits.includes('first')) return window.index === 0;
  if (limits.includes('morning')) return window.morning;
  return true;
}

/** "8:00 AM", for a minute of the day. */
function clock(minute) {
  const m = ((minute % MINUTES_IN_DAY) + MINUTES_IN_DAY) % MINUTES_IN_DAY;
  const h = Math.floor(m / 60);
  const suffix = h < 12 ? 'AM' : 'PM';
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${suffix}`;
}

/** "8:00 AM to 10:00 AM". */
const windowLabel = (window) => `${clock(window.start)} to ${clock(window.end)}`;

/**
 * [1.202.0] When to be at the clinic: the window's start less the lead (20 minutes, "20 mins arrival before
 * the procedure"), never earlier than opening time. A minute of the day.
 */
function beThereBy(window, { leadMinutes = 20, openMinutes = null } = {}) {
  const lead = Number.isFinite(leadMinutes) && leadMinutes >= 0 ? leadMinutes : 20;
  const by = window.start - lead;
  return Number.isFinite(openMinutes) ? Math.max(by, openMinutes) : by;
}

/** True when "be there by" is the opening time itself: the first window, or one the lead reaches past opening. */
const atOpening = (window, { leadMinutes = 20, openMinutes = null } = {}) => (
  Number.isFinite(openMinutes) && beThereBy(window, { leadMinutes, openMinutes }) <= openMinutes
);

const NO_PLACE_IN_LINE = 'Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait.';

/**
 * The one sentence every confirmation, pass, email and reminder uses (docs/ASSUMED_CLINIC_ANSWERS.md, the
 * clinic's answer of 30 Nov 2026 [1.202.0]):
 * "Be at the clinic by 9:40 AM, 20 minutes before your window (10:00 AM to 12:00 PM) starts. Booking does not
 * hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait."
 * For a window at opening: "Be at the clinic when it opens at 8:00 AM." and the same second sentence.
 */
function arrivalSentence(window, { leadMinutes = 20, openMinutes = null } = {}) {
  const lead = Number.isFinite(leadMinutes) && leadMinutes >= 0 ? leadMinutes : 20;
  if (atOpening(window, { leadMinutes: lead, openMinutes })) {
    return `Be at the clinic when it opens at ${clock(openMinutes)}. ${NO_PLACE_IN_LINE}`;
  }
  return `Be at the clinic by ${clock(beThereBy(window, { leadMinutes: lead, openMinutes }))}, ${lead} minutes before your window (${windowLabel(window)}) starts. ${NO_PLACE_IN_LINE}`;
}

/** [1.202.0] The tick a patient gives before booking: "I will be at the clinic by 9:40 AM. I understand ..." */
const acknowledgementSentence = (window, options = {}) => (
  `I will be at the clinic by ${clock(beThereBy(window, options))}. I understand patients who arrive before me are served first.`
);

/** "HH:MM" for a minute of the day, the form scheduled_time is stored in. */
const hhmm = (minute) => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** Minutes of the day for "HH:MM" or "HH:MM:SS"; NaN for anything else. */
function minuteOf(time) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(time || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
}

module.exports = {
  windowsForDay, windowFor, isWindowStart, bookingMinutes, windowRoom, tooLongSentence, allowedByTests,
  clock, windowLabel, arrivalSentence, beThereBy, atOpening, acknowledgementSentence, hhmm, minuteOf,
};

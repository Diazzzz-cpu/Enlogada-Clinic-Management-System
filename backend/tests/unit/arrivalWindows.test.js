const test = require('node:test');
const assert = require('node:assert/strict');
const {
  windowsForDay, windowFor, isWindowStart, bookingMinutes, windowRoom, tooLongSentence, allowedByTests, arrivalSentence, hhmm, minuteOf,
  beThereBy, acknowledgementSentence,
} = require('../../src/utils/arrivalWindows');
const { departmentMinutes, totalMinutes, durationLabel } = require('../../src/utils/visitMinutes');

// Arrival windows instead of appointment times. [1.192.0]
const LUNCH = { lunchStart: 720, lunchEnd: 780 };
const span = (ws) => ws.map((w) => `${hhmm(w.start)}-${hhmm(w.end)}`);

test('a weekday is 8-10, 10-12, 1-3 and 3-5; a Saturday 8-10 and 10-12', () => {
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 1020, ...LUNCH })), ['08:00-10:00', '10:00-12:00', '13:00-15:00', '15:00-17:00']);
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 720, ...LUNCH })), ['08:00-10:00', '10:00-12:00']);
  const [first, , third] = windowsForDay({ openMinutes: 480, closeMinutes: 1020, ...LUNCH });
  assert.equal(first.morning, true);
  assert.equal(third.morning, false);
});

test('an override that changes the hours clips the windows', () => {
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 660, ...LUNCH })), ['08:00-10:00', '10:00-11:00']);
  assert.deepEqual(span(windowsForDay({ openMinutes: 540, closeMinutes: 1020, ...LUNCH })), ['09:00-11:00', '11:00-12:00', '13:00-15:00', '15:00-17:00']);
  // A sliver after a full window is not a window of its own. [1.202.0] It joins the window before it (the
  // clinic's rule: a last piece shorter than half a window), where it was dropped before.
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 615, ...LUNCH })), ['08:00-10:15']);
  assert.deepEqual(windowsForDay({ openMinutes: 600, closeMinutes: 600 }), []);
});

test('the window length and the lunch gap are settings', () => {
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 720, windowMinutes: 60 })), ['08:00-09:00', '09:00-10:00', '10:00-11:00', '11:00-12:00']);
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 1020 })), ['08:00-10:00', '10:00-12:00', '12:00-14:00', '14:00-16:00', '16:00-17:00']);
});

test('an existing booking goes to the window holding its time; the lunch gap to the next', () => {
  const ws = windowsForDay({ openMinutes: 480, closeMinutes: 1020, ...LUNCH });
  assert.equal(hhmm(windowFor(ws, minuteOf('09:30')).start), '08:00');
  assert.equal(hhmm(windowFor(ws, minuteOf('10:00')).start), '10:00');
  assert.equal(hhmm(windowFor(ws, minuteOf('12:30')).start), '13:00');
  assert.equal(hhmm(windowFor(ws, minuteOf('16:30:00')).start), '15:00');
  assert.equal(hhmm(windowFor(ws, minuteOf('18:00')).start), '15:00');
  assert.equal(isWindowStart(ws, 600), true);
  assert.equal(isWindowStart(ws, 630), false);
});

test('booking minutes: 40% of a window by default, or the clinic\'s own figure, pro rata when cut short', () => {
  assert.equal(bookingMinutes({ start: 480, end: 600 }, {}), 48);
  assert.equal(bookingMinutes({ start: 480, end: 600 }, { perWindow: 90 }), 90);
  assert.equal(bookingMinutes({ start: 600, end: 660 }, { perWindow: 90 }), 45);
  assert.equal(bookingMinutes({ start: 480, end: 600 }, { bookingShare: 0.5 }), 60);
  assert.equal(bookingMinutes({ start: 480, end: 600 }, { perWindow: 0 }), 0, 'a department can take no bookings');
});

test('a window is full when any department the booking needs lacks the minutes', () => {
  const capacity = { Laboratory: 48, Ultrasound: 48 };
  assert.deepEqual(windowRoom({ needed: { Laboratory: 5 }, used: { Laboratory: 10 }, capacity }), { status: 'available', short: [] });
  assert.deepEqual(windowRoom({ needed: { Laboratory: 5, Ultrasound: 30 }, used: { Ultrasound: 20 }, capacity }), { status: 'full', short: ['Ultrasound'] });
  assert.equal(windowRoom({ needed: { Ultrasound: 15 }, used: { Ultrasound: 25 }, capacity }).status, 'almost');
  assert.equal(windowRoom({ needed: { Xray: 8 }, used: {}, capacity }).status, 'full', 'a department with no booking minutes');
  // Ultrasound being full does not close the window to a lab booking.
  assert.equal(windowRoom({ needed: { Laboratory: 5 }, used: { Ultrasound: 48 }, capacity }).status, 'available');
});

test('morning-only tests leave out the afternoon; OGTT keeps only the first window', () => {
  const ws = windowsForDay({ openMinutes: 480, closeMinutes: 1020, ...LUNCH });
  assert.deepEqual(ws.filter((w) => allowedByTests(w, ['morning'])).map((w) => hhmm(w.start)), ['08:00', '10:00']);
  assert.deepEqual(ws.filter((w) => allowedByTests(w, ['morning', 'first'])).map((w) => hhmm(w.start)), ['08:00']);
  assert.equal(ws.filter((w) => allowedByTests(w, [null, undefined])).length, 4);
});

// [1.202.0] The clinic's last patient is accepted before 3:30 PM: windows run to that time, and the short
// last piece joins the one before it. Saturday is unchanged.
test('windows end at the last arrival time, and a short last piece joins the one before it', () => {
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 1020, lastArrival: 930, ...LUNCH })), ['08:00-10:00', '10:00-12:00', '13:00-15:30']);
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 720, lastArrival: 930, ...LUNCH })), ['08:00-10:00', '10:00-12:00']);
  // A last piece of half a window or more stays its own window.
  assert.deepEqual(span(windowsForDay({ openMinutes: 480, closeMinutes: 1020, lastArrival: 960, ...LUNCH })), ['08:00-10:00', '10:00-12:00', '13:00-15:00', '15:00-16:00']);
});

// [1.202.0] A booking holds no place in line: the patient is told when to be there, and why.
test('be there by: the window start less the lead, never before opening', () => {
  const opts = { leadMinutes: 20, openMinutes: 480 };
  assert.equal(hhmm(beThereBy({ start: 600, end: 720 }, opts)), '09:40');
  assert.equal(hhmm(beThereBy({ start: 480, end: 600 }, opts)), '08:00');
  assert.equal(hhmm(beThereBy({ start: 490, end: 600 }, opts)), '08:00');
});

test('the one sentence a patient is told', () => {
  const opts = { leadMinutes: 20, openMinutes: 480 };
  assert.equal(arrivalSentence({ start: 600, end: 720 }, opts), 'Be at the clinic by 9:40 AM, 20 minutes before your window (10:00 AM to 12:00 PM) starts. Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait.');
  assert.equal(arrivalSentence({ start: 480, end: 600 }, opts), 'Be at the clinic when it opens at 8:00 AM. Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait.');
  assert.equal(acknowledgementSentence({ start: 780, end: 930 }, opts), 'I will be at the clinic by 12:40 PM. I understand patients who arrive before me are served first.');
});

test('a visit\'s minutes: ultrasound and X-ray add up; the lab is its longest test plus 2 a further test', () => {
  const byDept = departmentMinutes([
    { category: 'Laboratory', minutes: 5 }, { category: 'Laboratory', minutes: 15 }, { category: 'Laboratory', minutes: 5 },
    { category: 'Ultrasound', minutes: 15 }, { category: 'Ultrasound', minutes: 20 },
    { category: 'Xray', estimated_minutes: 5 },
  ]);
  assert.deepEqual(byDept, { Laboratory: 19, Ultrasound: 35, Xray: 5 });
  assert.equal(totalMinutes(byDept), 59);
  assert.deepEqual(departmentMinutes([{ category: 'Laboratory', minutes: 5 }]), { Laboratory: 5 });
  assert.deepEqual(departmentMinutes([{ category: 'Ultrasound', minutes: null }]), { Ultrasound: 15 }, 'no estimate on file: the default');
  assert.deepEqual(departmentMinutes([]), {});
});

test('how long, in words', () => {
  assert.equal(durationLabel(35), 'About 35 minutes');
  assert.equal(durationLabel(60), 'About 1 hour');
  assert.equal(durationLabel(70), 'About 1 hour 10 minutes');
  assert.equal(durationLabel(1), 'About 1 minute');
});

// [1.199.0] A test longer than a window's booking minutes could never be booked online.
test('an empty department takes one booking however long, up to the window itself; the next is measured', () => {
  const capacity = { Ultrasound: 48, Laboratory: 48, Xray: 0 };
  const two = 120;
  // BPS w/ NST (50) into an empty window: accepted.
  assert.notEqual(windowRoom({ needed: { Ultrasound: 50 }, used: {}, capacity, windowLength: two }).status, 'full');
  // A whole window's worth, still one booking into an empty department.
  assert.notEqual(windowRoom({ needed: { Ultrasound: 120 }, used: {}, capacity, windowLength: two }).status, 'full');
  // Something already booked: measured as before, and 50 no longer fits beside 15.
  assert.deepEqual(windowRoom({ needed: { Ultrasound: 50 }, used: { Ultrasound: 15 }, capacity, windowLength: two }), { status: 'full', short: ['Ultrasound'] });
  // After the long one, the window is full for the next.
  assert.equal(windowRoom({ needed: { Ultrasound: 15 }, used: { Ultrasound: 50 }, capacity, windowLength: two }).status, 'full');
  // A department that takes no bookings stays closed, empty or not.
  assert.equal(windowRoom({ needed: { Xray: 200 }, used: {}, capacity, windowLength: 240 }).status, 'full');
  // Without the window's length the old rule holds (callers that do not pass it).
  assert.equal(windowRoom({ needed: { Ultrasound: 50 }, used: {}, capacity }).status, 'full');
  // A package: the empty-department rule applies per department.
  assert.notEqual(windowRoom({ needed: { Ultrasound: 50, Laboratory: 7 }, used: { Laboratory: 10 }, capacity, windowLength: two }).status, 'full');
});

test('a test longer than the window itself fits no window, and is not called full', () => {
  const capacity = { Ultrasound: 48 };
  assert.deepEqual(windowRoom({ needed: { Ultrasound: 130 }, used: {}, capacity, windowLength: 120 }), { status: 'too_long', short: ['Ultrasound'] });
  // A window clipped by an override is shorter, so the same test can be too long for it alone.
  assert.equal(windowRoom({ needed: { Ultrasound: 50 }, used: {}, capacity, windowLength: 45 }).status, 'too_long');
  const one = tooLongSentence(['BPS w/ NST']);
  assert.match(one, /^BPS w\/ NST is longer than an arrival window, so it is booked at the clinic, not online\./);
  assert.doesNotMatch(one, /full/i);
  assert.match(tooLongSentence(['A', 'B']), /^A, B are longer .* they are booked at the clinic/);
});

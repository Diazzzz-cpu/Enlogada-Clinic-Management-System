const arrivalWindowRepository = require('../repositories/arrivalWindowRepository');
const clinicSettingRepository = require('../repositories/clinicSettingRepository');
const auditService = require('./auditService');
const {
  windowsForDay, windowRoom, tooLongSentence, bookingMinutes, allowedByTests, minuteOf, hhmm, windowLabel,
  beThereBy, atOpening, arrivalSentence, acknowledgementSentence,
} = require('../utils/arrivalWindows');
const { departmentMinutes, totalMinutes, durationLabel } = require('../utils/visitMinutes');

/**
 * Arrival windows: the clinic's settings for them, the windows of a date, and whether a window has
 * room for a booking. [1.192.0] The day's hours come from appointmentService.resolveDay (the weekly
 * pattern with the date's override over it), which the caller passes in, so this never disagrees with
 * what booking accepts.
 *
 * What happens to the old per-slot settings: `slot_interval_minutes` is no longer read for booking (a
 * booking is at a window's start), and `max_concurrent_bookings` is read for one thing only, on the
 * weekly pattern and on an override alike: 0 means the day takes no bookings (walk-ins only). Any other
 * value no longer limits anything; the booking minutes per department do.
 */

// [1.202.0] The clinic's answers: 2 patients in 10 walk in (booking share 80), the last patient is accepted
// before 3:30 PM, and a patient is asked to be there 20 minutes before their window. The check-in rule
// (check_in_from_window_start) is gone: nobody is turned away for the time they came.
const DEFAULTS = {
  arrival_window_minutes: 120, lunch_start: '12:00', lunch_end: '13:00', booking_share_percent: 80,
  last_arrival_time: '15:30', arrival_lead_minutes: 20,
};

const toNumber = (value, fallback, { min, max }) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

const fail = (status, message, details) => {
  const error = new Error(message);
  error.statusCode = status;
  if (details) error.details = details;
  return error;
};

class ArrivalWindowService {
  /** The clinic's window settings, each with its default when unset or unreadable. */
  async settings() {
    const read = async (key) => clinicSettingRepository.get(key);
    const [length, lunchStart, lunchEnd, share, last, lead] = await Promise.all(
      ['arrival_window_minutes', 'lunch_start', 'lunch_end', 'booking_share_percent', 'last_arrival_time', 'arrival_lead_minutes'].map(read)
    );
    const start = minuteOf(lunchStart ?? DEFAULTS.lunch_start);
    const end = minuteOf(lunchEnd ?? DEFAULTS.lunch_end);
    const lastArrival = minuteOf(last ?? DEFAULTS.last_arrival_time);
    return {
      windowMinutes: toNumber(length, DEFAULTS.arrival_window_minutes, { min: 15, max: 600 }),
      lunchStart: Number.isFinite(start) ? start : null,
      lunchEnd: Number.isFinite(end) ? end : null,
      bookingShare: toNumber(share, DEFAULTS.booking_share_percent, { min: 0, max: 100 }) / 100,
      lastArrival: Number.isFinite(lastArrival) ? lastArrival : null,
      leadMinutes: toNumber(lead, DEFAULTS.arrival_lead_minutes, { min: 0, max: 240 }),
    };
  }

  /** The windows of an open day (`day` from resolveDay), with the settings they were cut with. */
  async windowsFor(day) {
    const settings = await this.settings();
    if (!day?.isOpen) return { settings, windows: [] };
    return {
      settings,
      windows: windowsForDay({
        openMinutes: day.openMinutes, closeMinutes: day.closeMinutes, windowMinutes: settings.windowMinutes,
        lunchStart: settings.lunchStart, lunchEnd: settings.lunchEnd, lastArrival: settings.lastArrival,
      }),
    };
  }

  /**
   * [1.202.0] What a patient is told about a window: when to be there (window start less the lead, never
   * before the day opens), the one sentence, and the tick they give before booking.
   */
  arrivalFor(window, settings, day) {
    const options = { leadMinutes: settings.leadMinutes, openMinutes: day?.openMinutes ?? null };
    return {
      beThereBy: hhmm(beThereBy(window, options)),
      atOpening: atOpening(window, options),
      sentence: arrivalSentence(window, options),
      acknowledgement: acknowledgementSentence(window, options),
    };
  }

  /** Each department's booking minutes for one window. */
  async capacityFor(window, settings, departments = null) {
    const own = new Map((await arrivalWindowRepository.findBookingMinutes()).map((r) => [r.category, Number(r.minutes_per_window)]));
    const names = departments || await arrivalWindowRepository.findDepartments();
    const out = {};
    for (const name of names) {
      out[name] = bookingMinutes(window, {
        windowMinutes: settings.windowMinutes, bookingShare: settings.bookingShare, perWindow: own.has(name) ? own.get(name) : null,
      });
    }
    return out;
  }

  /** [1.199.0] The names of a demand's tests in these departments, for a sentence. */
  testsIn(demand, departments) {
    return [...new Set((demand.tests || []).filter((t) => departments.includes(t.category)).map((t) => t.name).filter(Boolean))];
  }

  /** Minutes already booked, by window start ("HH:MM") and department. */
  async usedByWindow(date, excludeAppointmentId = null) {
    const rows = await arrivalWindowRepository.findBookedTests(date, excludeAppointmentId);
    const byBooking = new Map();
    for (const r of rows) {
      if (!byBooking.has(r.appointment_id)) byBooking.set(r.appointment_id, { time: r.time, tests: [] });
      byBooking.get(r.appointment_id).tests.push({ category: r.category, minutes: r.minutes });
    }
    const used = {};
    for (const { time, tests } of byBooking.values()) {
      const minutes = departmentMinutes(tests);
      used[time] ||= {};
      for (const [dept, m] of Object.entries(minutes)) used[time][dept] = (used[time][dept] || 0) + m;
    }
    return used;
  }

  /** What a booking asks of the clinic: minutes by department, and the window rules its tests carry. */
  async demandOf({ testIds = [], packageIds = [], visitId = null }) {
    const tests = visitId
      ? await arrivalWindowRepository.findVisitTests(visitId)
      : await arrivalWindowRepository.findRequestedTests(testIds, packageIds);
    const needed = departmentMinutes(tests);
    return {
      tests,
      needed,
      totalMinutes: totalMinutes(needed),
      limits: tests.map((t) => t.window_limit).filter(Boolean),
      limitedBy: tests.filter((t) => t.window_limit).map((t) => ({ name: t.name, limit: t.window_limit })),
    };
  }

  /**
   * Each window of a date for the availability screen: the slots array's shape kept (`time`,
   * `available`, `tooSoon`), with the window's end, its status (available, almost full, full) and,
   * when a test rules it out, why. With no tests named, a window is offered when any department has
   * room; booking then asks again with the real tests.
   */
  async describeWindows({ date, day, demand = null, isTooSoon = () => false, excludeAppointmentId = null }) {
    const { settings, windows } = await this.windowsFor(day);
    if (!windows.length) return { settings, windows: [] };
    const used = await this.usedByWindow(date, excludeAppointmentId);
    const noBookings = Number(day.maxConcurrent) === 0;
    const out = [];
    for (const w of windows) {
      const time = hhmm(w.start);
      const capacity = await this.capacityFor(w, settings);
      const tooSoon = isTooSoon(w.start);
      let status;
      let short = [];
      if (noBookings) status = 'full';
      else if (demand && Object.keys(demand.needed).length) ({ status, short } = windowRoom({ needed: demand.needed, used: used[time] || {}, capacity, windowLength: w.end - w.start }));
      else {
        const rooms = Object.keys(capacity).map((d) => windowRoom({ needed: { [d]: 1 }, used: used[time] || {}, capacity, windowLength: w.end - w.start }).status);
        status = rooms.includes('available') ? 'available' : rooms.includes('almost') ? 'almost' : 'full';
      }
      const ruledOut = demand && !allowedByTests(w, demand.limits);
      // [1.199.0] Longer than the window: never "full"; the sentence says it is booked at the clinic.
      const tooLong = status === 'too_long';
      const arrival = this.arrivalFor(w, settings, day);
      out.push({
        time,
        end: hhmm(w.end),
        label: windowLabel(w),
        morning: w.morning,
        // [1.202.0] When to be there, and the tick the patient gives before booking.
        beThereBy: arrival.beThereBy,
        arrivalSentence: arrival.sentence,
        acknowledgement: arrival.acknowledgement,
        status: ruledOut ? 'not_offered' : status,
        available: !tooSoon && !ruledOut && status !== 'full' && !tooLong,
        ...(tooSoon && { tooSoon: true }),
        ...(ruledOut && { reason: demand.limits.includes('first') ? 'first_window_only' : 'morning_only' }),
        ...(short.length && !tooLong && { fullIn: short }),
        ...(tooLong && { reason: 'too_long', message: tooLongSentence(this.testsIn(demand, short)) }),
      });
    }
    return { settings, windows: out };
  }

  /**
   * Refuses a booking for a window that is not one, is ruled out by a test, or lacks the minutes in
   * a department it needs. Inside the booking's transaction, after its advisory lock.
   */
  async assertRoom({ date, day, time, demand, excludeAppointmentId = null }) {
    const { settings, windows } = await this.windowsFor(day);
    const minute = minuteOf(time);
    const window = windows.find((w) => w.start === minute);
    if (!window) throw fail(400, 'Choose one of the arrival windows offered.');
    if (Number(day.maxConcurrent) === 0) {
      throw fail(409, 'The clinic is taking no bookings on this date. Choose another day, or come in as a walk-in.');
    }
    if (!allowedByTests(window, demand.limits)) {
      const names = demand.limitedBy.map((t) => t.name).join(', ');
      throw fail(409, demand.limits.includes('first')
        ? `${names} is done in the first window of the day only. Choose ${windowLabel(windows[0])}.`
        : `${names} ${demand.limitedBy.length > 1 ? 'are' : 'is'} done in the morning only. Choose a morning window.`,
      { windowRule: demand.limits.includes('first') ? 'first_window_only' : 'morning_only' });
    }
    const used = (await this.usedByWindow(date, excludeAppointmentId))[hhmm(window.start)] || {};
    const capacity = await this.capacityFor(window, settings);
    const room = windowRoom({ needed: demand.needed, used, capacity, windowLength: window.end - window.start });
    if (room.status === 'too_long') {
      throw fail(409, tooLongSentence(this.testsIn(demand, room.short)), { tooLong: room.short });
    }
    if (room.status === 'full') {
      throw fail(409, `This window is full for ${room.short.join(' and ')}. Choose another window, or come in as a walk-in.`, { fullIn: room.short });
    }
    return { window, settings };
  }

  /** The window a booking's stored time starts, on its day; null when it is not a window's start. */
  async windowOf(day, time) {
    const { windows } = await this.windowsFor(day);
    return windows.find((w) => w.start === minuteOf(time)) || null;
  }

  /**
   * [1.193.0] Adds each booking row's window: `window_end` ("HH:MM") and `window_label` ("8:00 AM to
   * 10:00 AM"), from its date and stored start, so a list can say the window and never a service time.
   * A start that is no window's (a booking from before windows) gets no end, and the screens say "From
   * 9:30 AM". One resolveDay per date, however many rows share it. [1.202.0] Each also carries
   * `be_there_by`, `be_there_at_opening` and `arrival_sentence`.
   */
  async withWindows(rows, { dateKey = 'scheduled_date', timeKey = 'scheduled_time' } = {}) {
    if (!Array.isArray(rows) || rows.length === 0) return rows;
    // Required here: appointmentService requires this file.
    const { resolveDay } = require('./appointmentService');
    const days = new Map();
    const ymd = (v) => {
      if (!v) return null;
      if (v instanceof Date) {
        return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
      }
      return String(v).slice(0, 10);
    };
    const out = [];
    for (const row of rows) {
      const date = ymd(row?.[dateKey]);
      const time = row?.[timeKey];
      if (!date || !time) { out.push(row); continue; }
      if (!days.has(date)) {
        const day = await resolveDay(date);
        days.set(date, { day, ...(await this.windowsFor(day)) });
      }
      const { day, settings, windows } = days.get(date);
      const w = windows.find((x) => x.start === minuteOf(time));
      if (!w) { out.push(row); continue; }
      // [1.202.0] When to be there, said the one way: `be_there_by` ("HH:MM") and the sentence.
      const arrival = this.arrivalFor(w, settings, day);
      out.push({
        ...row,
        window_end: hhmm(w.end),
        window_label: windowLabel(w),
        be_there_by: arrival.beThereBy,
        be_there_at_opening: arrival.atOpening,
        arrival_sentence: arrival.sentence,
      });
    }
    return out;
  }

  /** "About 35 minutes", for the patient. */
  durationLabel(minutes) { return durationLabel(minutes); }

  /** Clinic Schedule: each department's booking minutes per full window, and the default it falls back to. */
  async bookingMinutesView() {
    const settings = await this.settings();
    const own = new Map((await arrivalWindowRepository.findBookingMinutes()).map((r) => [r.category, r]));
    const departments = await arrivalWindowRepository.findDepartments();
    return {
      windowMinutes: settings.windowMinutes,
      bookingSharePercent: Math.round(settings.bookingShare * 100),
      lunchStart: settings.lunchStart === null ? null : hhmm(settings.lunchStart),
      lunchEnd: settings.lunchEnd === null ? null : hhmm(settings.lunchEnd),
      departments: departments.map((name) => {
        const row = own.get(name);
        return {
          department: name,
          minutesPerWindow: row ? Number(row.minutes_per_window) : null,
          defaultMinutes: Math.floor(settings.windowMinutes * settings.bookingShare),
          updatedBy: row?.updated_by_name || null,
          updatedAt: row?.updated_at || null,
        };
      }),
    };
  }

  /** Sets (or, with null, clears back to the default) one department's booking minutes. Logged. */
  async setBookingMinutes(department, minutes, user) {
    const departments = await arrivalWindowRepository.findDepartments();
    if (!departments.includes(department)) throw fail(404, 'No such department.');
    if (minutes === null || minutes === '' || minutes === undefined) {
      await arrivalWindowRepository.clearBookingMinutes(department);
    } else {
      const n = Number(minutes);
      if (!Number.isInteger(n) || n < 0 || n > 1440) throw fail(400, 'Give the minutes as a whole number from 0 to 1440.');
      await arrivalWindowRepository.setBookingMinutes(department, n, user?.userId || null);
    }
    await auditService.log({
      actorId: user?.userId, action: 'schedule.booking_minutes_changed', entityType: 'test_category', entityId: null,
      description: minutes === null || minutes === '' || minutes === undefined
        ? `${department}: booking minutes per window back to the default share`
        : `${department}: ${Number(minutes)} booking minutes per full window`,
    });
    return this.bookingMinutesView();
  }
}

module.exports = new ArrivalWindowService();

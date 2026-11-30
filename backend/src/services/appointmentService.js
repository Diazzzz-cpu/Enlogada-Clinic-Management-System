const paymentMethodRepository = require('../repositories/paymentMethodRepository');
const paymentRepository = require('../repositories/paymentRepository');
const paymentSubmissionRepository = require('../repositories/paymentSubmissionRepository');
const db = require('../config/database');
const { formatTime12 } = require('../constants/clockFormat');
const { isStaffUser } = require('../constants/roles');
const { assertNoRepeat } = require('./repeatTestGuard');
const paymentGatewayService = require('./paymentGatewayService');
const { BOOKING_NOTICE_MINUTES } = require('../constants/slotHold');
const { minuteOfDay, isTooSoon, noticeLabel } = require('../utils/bookingNotice');
const appointmentRepository = require('../repositories/appointmentRepository');
const patientRepository = require('../repositories/patientRepository');
const visitRepository = require('../repositories/visitRepository');
const scheduleRepository = require('../repositories/scheduleRepository');
const hmoRepository = require('../repositories/hmoRepository');
const discountRepository = require('../repositories/discountRepository');
const testRepository = require('../repositories/testRepository');
const patientService = require('./patientService');
const notificationService = require('./notificationService');
const queueEstimateService = require('./queueEstimateService');
const testService = require('./testService');
const packageService = require('./packageService');
const hmoService = require('./hmoService');
const { discardHmoCard } = require('../config/upload');
const visitService = require('./visitService');
const paymentService = require('./paymentService');
const discountService = require('./discountService');
const unpaidExpiryService = require('./unpaidExpiryService');
const { toCentavos, toPesos } = require('../utils/shortfall');
const { formatCurrency } = require('../utils/money');
const auditService = require('./auditService');
const appointmentEmailService = require('./appointmentEmailService');
const logger = require('../config/logger');
const { assertReferralIfRequired, assertDoctorRequestIfRequired, normaliseReferral } = require('./referralService');
const accountHolderGuard = require('./accountHolderGuard');
const arrivalWindowService = require('./arrivalWindowService');
const { windowLabel } = require('../utils/arrivalWindows');

async function assertClientOwnsPatient(requestingUser, patientId) {
  if (!requestingUser?.roles?.includes('Client')) return; // staff roles are not ownership-restricted
  const patient = await patientService.getPatientById(patientId);
  if (patient.user_id !== requestingUser.userId) {
    const error = new Error('Access forbidden. This patient profile does not belong to your account.');
    error.statusCode = 403;
    throw error;
  }
  // [1.187.0] An adult who is not the account's owner books from their own account, or at the desk.
  await accountHolderGuard.assertMayActFor(patient, requestingUser);
}

function timeToMinutes(timeStr) {
  const [h, m] = String(timeStr).split(':').map(Number);
  return h * 60 + m;
}

/** How far ahead the clinic takes bookings. [1.124.0] A probe booked a date five years out. */
const BOOKING_HORIZON_DAYS = 365;

/**
 * What the clinic offers on one date: the weekly pattern, with that date's override over it. [1.124.0]
 *
 * The ONE answer to "is this a time the clinic offers", shared by the availability screen, booking
 * and rescheduling. Booking used to check the weekly pattern alone, while the screen read the
 * override too: a date the clinic had CLOSED could still be booked through the API, and a date's
 * changed hours or capacity applied to what the patient was shown but not to what was accepted.
 * `??` throughout, as before: an override's NULL means "the weekday's answer", and a capacity of 0
 * is a real value.
 *
 * @returns {Promise<{isOpen: boolean, note: string|null, openMinutes?: number, closeMinutes?: number,
 *   interval?: number, maxConcurrent?: number}>}
 */
async function resolveDay(date) {
  const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
  const hours = await scheduleRepository.findOperatingHoursForDay(dayOfWeek);
  const override = await scheduleRepository.findOverrideForDate(date);
  const isOpen = override ? override.is_open : Boolean(hours?.is_open);
  const note = override?.note || null;
  if (!hours || !isOpen) return { isOpen: false, note };
  return {
    isOpen: true,
    note,
    openMinutes: timeToMinutes(override?.open_time ?? hours.open_time),
    closeMinutes: timeToMinutes(override?.close_time ?? hours.close_time),
    interval: override?.slot_interval_minutes ?? hours.slot_interval_minutes,
    maxConcurrent: override?.max_concurrent_bookings ?? hours.max_concurrent_bookings,
  };
}

/**
 * Is this date/time a slot the clinic actually offers? Returns the capacity ceiling the caller
 * needs, as `max_concurrent_bookings`.
 *
 * Shared by booking and rescheduling because the two must agree. A reschedule that skipped this
 * would let a patient move a booking to a Sunday, or to 19:00 — through a UI that never offered
 * either, but the API is reachable directly and the check is the only thing that makes the
 * availability screen more than a suggestion. [1.124.0] It now asks `resolveDay`, so it also
 * refuses a closed DATE, a time off the slot grid (09:07 was accepted) and a time already gone.
 * [1.144.0] "Already gone" is now "less than the booking notice away" (an hour): 11:00 booked at
 * 10:59 went through, and so would 11:00 from a grid fetched before 11:00.
 */
async function assertSlotWithinOperatingHours(scheduledDate, scheduledTime) {
  const fail = (message, statusCode = 409) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    throw error;
  };
  if (!/^([01]\d|2[0-3]):[0-5]\d(:00)?$/.test(String(scheduledTime || ''))) {
    fail('Choose one of the times offered.', 400);
  }
  const day = await resolveDay(scheduledDate);
  if (!day.isOpen) {
    fail(day.note ? `The clinic is closed on the selected date: ${day.note}.` : 'The clinic is closed on the selected date.');
  }
  const requested = timeToMinutes(scheduledTime);
  if (requested < day.openMinutes || requested >= day.closeMinutes) {
    fail('The selected time is outside clinic operating hours.');
  }
  // [1.192.0] A booking is for an arrival window, stored as the window's start.
  const { windows } = await arrivalWindowService.windowsFor(day);
  if (!windows.some((w) => w.start === requested)) {
    fail(`Choose one of the arrival windows offered: ${windows.map((w) => windowLabel(w)).join(', ')}.`, 400);
  }
  // [1.192.0] Booking closes an hour before the window opens (the notice, [1.144.0]).
  if (scheduledDate === todayLocalDateString()) {
    const nowMinute = minuteOfDay(new Date());
    if (isTooSoon(requested, nowMinute, BOOKING_NOTICE_MINUTES)) {
      const next = windows.find((w) => !isTooSoon(w.start, nowMinute, BOOKING_NOTICE_MINUTES));
      const notice = `Booking closes ${noticeLabel(BOOKING_NOTICE_MINUTES)} before a window opens.`;
      fail(!next
        ? `${notice} There are no more windows today. Choose another day, or come in as a walk-in.`
        : `${notice} The next window you can book today is ${windowLabel(next)}.`);
    }
  }
  return { max_concurrent_bookings: day.maxConcurrent, day };
}

// appointments.reschedule_reason is VARCHAR(500). [1.105.0]
const RESCHEDULE_REASON_MAX = 500;

// One message for both places a reschedule can be refused: the pre-check, and the losing side of
// the compare-and-swap in updateSchedule. A caller cannot tell — and should not need to — whether
// the check-in landed a moment before their request or a moment after it.
function refuseReschedule(status) {
  const error = new Error(
    status === 'Confirmed'
      ? 'This appointment has already been checked in and cannot be rescheduled.'
      : status
        ? `A ${String(status).toLowerCase()} appointment cannot be rescheduled.`
        : 'This appointment changed while you were rescheduling it. Please reload and try again.'
  );
  error.statusCode = 409;
  return error;
}

/** [1.202.0] The patient's tick, from JSON (true) or a multipart form ('true'). */
const isTicked = (value) => value === true || value === 'true';

/**
 * [1.202.0] A patient's booking or move carries their tick: "I will be at the clinic by 9:40 AM. I understand
 * patients who arrive before me are served first." Refused 400 without it, in words, naming the time.
 */
function assertArrivalAcknowledged(value, arrival) {
  if (isTicked(value)) return;
  const error = new Error(
    `Please tick that you will be at the clinic by ${formatTime12(arrival.beThereBy)}, and that patients who arrive before you are served first. A booking does not hold a place in line.`
  );
  error.statusCode = 400;
  error.details = { arrivalAcknowledgement: arrival.acknowledgement, beThereBy: arrival.beThereBy };
  throw error;
}

function todayLocalDateString() {
  return formatDateOnly(new Date());
}

/**
 * A booking may be for today or any day after it, never before. [1.33.0]
 *
 * The client's date picker has carried `min={todayStr()}` all along, but that is a hint to the
 * browser and nothing more: it does not survive a typed value in every browser, and it does not
 * exist at all for anything talking to the API directly. Nothing on the server ever compared the
 * requested date to today, so POST /appointments would happily create a real visit and a real
 * appointment row for last Tuesday — occupying a slot in a day that has already happened, on a
 * queue nobody will ever call.
 *
 * INCLUSIVE of today, deliberately. The elapsed part of today is already handled where it
 * belongs, in getAvailableSlots and assertSlotWithinOperatingHours, which refuse a time less than
 * the booking notice away [1.144.0]. Rejecting
 * today outright here would refuse a walk-in booked for this afternoon.
 *
 * String comparison rather than Date arithmetic: both sides are YYYY-MM-DD, which sorts
 * lexicographically as it sorts chronologically, and it avoids constructing a Date from a bare
 * date string — which is parsed as UTC midnight and is a day out in Manila. Same reason
 * formatDateOnly exists.
 */
function assertNotInThePast(scheduledDate, verb = 'Book') {
  const today = todayLocalDateString();
  // [1.124.0] A real calendar date, and not beyond the booking horizon.
  const real = /^\d{4}-\d{2}-\d{2}$/.test(String(scheduledDate || ''))
    && formatDateOnly(new Date(`${scheduledDate}T12:00:00`)) === scheduledDate;
  if (!real) {
    const error = new Error('Choose a real date.');
    error.statusCode = 400;
    throw error;
  }
  const horizon = new Date();
  horizon.setDate(horizon.getDate() + BOOKING_HORIZON_DAYS);
  if (scheduledDate > formatDateOnly(horizon)) {
    const error = new Error(`${verb} a date within the next ${BOOKING_HORIZON_DAYS} days.`);
    error.statusCode = 400;
    throw error;
  }
  if (scheduledDate < today) {
    const error = new Error(
      `${verb} a date from today onwards. ${scheduledDate} has already passed.`
    );
    error.statusCode = 400;
    throw error;
  }
}

/**
 * A DATE column as the calendar date it actually is.
 *
 * node-pg parses DATE at LOCAL midnight, so toISOString() on it returns the previous day
 * everywhere east of UTC — in Philippine time, every date in the system, always. Local getters,
 * same rule as frontend/src/lib/date.js.
 */
function formatDateOnly(value) {
  const d = value instanceof Date ? value : new Date(value);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const holds = (user, permission) =>
  (user?.roles || []).includes('SuperAdmin') || (user?.permissions || []).includes(permission);

/**
 * Who may book, and how it is paid. [1.132.0] Payment first.
 *
 * A patient books from the portal and pays for it there (or their HMO approves it); a payment
 * sent WITH a patient's booking is refused, as nothing here could take it.
 *
 * Staff book at the clinic, where the patient is, so a self-pay booking is paid in the same
 * request (`payment`), never held unpaid; an HMO booking waits on its HMO. A booking opens a
 * visit with its tests, so it needs what starting a walk-in needs (visits:create, tests:assign),
 * plus the right to take the money (billing:process) or to raise the claim (hmo:request). Before
 * this, any member of staff could book, a laboratory account included.
 */
function assertMayBook(user, { hmo, payNow }) {
  const refuse = (status, message) => {
    const error = new Error(message);
    error.statusCode = status;
    throw error;
  };
  if (!isStaffUser(user)) {
    if (payNow) refuse(400, 'A booking is paid from your portal once it is made.');
    return;
  }
  if (!holds(user, 'visits:create') || !holds(user, 'tests:assign')) {
    refuse(403, 'Booking a patient opens a visit with their tests, which your account cannot do.');
  }
  if (hmo) {
    if (!holds(user, 'hmo:request')) refuse(403, 'Your account cannot raise an HMO claim, which an HMO booking is.');
    if (payNow) refuse(400, 'An HMO booking waits for its HMO, so it is not paid as it is made. Book it as self-pay to take payment now.');
    return;
  }
  if (!holds(user, 'billing:process')) {
    refuse(403, 'A booking made at the clinic is paid there and then, so it is made by someone who can take the payment.');
  }
  if (!payNow) {
    refuse(400, 'A booking made at the clinic is paid there and then. Take the payment with the booking (payment method and amount).');
  }
  if (!payNow.paymentMethod || payNow.amount === undefined || payNow.amount === null || payNow.amount === '') {
    refuse(400, 'Say how the booking is paid: the payment method and the amount.');
  }
}

/** Takes the payment for a booking being made, inside the booking's transaction. [1.132.0] */
function payOnTheSpot(visitId, payNow, processedBy) {
  return paymentService.processPayment({
    patientVisitId: visitId,
    processedBy,
    paymentMethod: payNow.paymentMethod,
    referenceNumber: payNow.referenceNumber || null,
    amount: payNow.amount,
    // Announced after the booking commits, not from inside its transaction.
    announce: false,
  });
}

/** The till's "Payment Confirmed" notice, for a booking paid as it was made. Never fails it. */
async function announcePayment(payment, patientName) {
  await notificationService.notifyRoles(['Admin', 'SuperAdmin'], {
    title: 'Payment Confirmed',
    target: { kind: 'receipt', receipt: payment.receipt_number },
    message: `Receipt #${payment.receipt_number} — ${patientName}, ${formatCurrency(payment.amount)}`,
    type: 'success',
  });
}

class AppointmentService {
  /**
   * Bookable times for one date, from the weekly pattern plus any override for that date.
   *
   * @param {string} date  'YYYY-MM-DD', the clinic's LOCAL date.
   * @returns {Promise<object>} Every slot in the day, each flagged available or not — not only the
   *   free ones, so the picker can show a taken slot as taken rather than omitting it.
   *
   * A per-date override wins over the weekday pattern, which is how a public holiday closes or a
   * Saturday runs shorter hours without anybody editing the weekly schedule.
   */
  async getAvailableSlots(date, { testIds = [], packageIds = [], appointmentId = null, requestingUser = null } = {}) {
    // A day that has already passed is closed, whatever the operating hours say. [1.33.0]
    //
    // Without this the grid came back fully open for any past date: `isPast` below is scoped to
    // today, so for an earlier day every slot reported available and the UI offered last Tuesday
    // as bookable. Answering here rather than only refusing at POST means the client never shows
    // a slot it would then reject — the screen and the API agree instead of arguing.
    //
    // Shaped as "not open" rather than as an error because that is what it is, and the caller
    // already renders that state. An error would turn a date-picker keystroke into a red toast.
    if (date < todayLocalDateString()) {
      return { date, isOpen: false, slots: [] };
    }

    // Past the booking horizon, or not a date at all: nothing to offer. [1.124.0]
    const horizon = new Date();
    horizon.setDate(horizon.getDate() + BOOKING_HORIZON_DAYS);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || date > formatDateOnly(horizon)) {
      return { date, isOpen: false, slots: [], note: `Bookings open up to ${BOOKING_HORIZON_DAYS} days ahead.` };
    }

    // ── What the clinic has said about THIS date, over the weekly pattern [1.57.0] ───────────
    //
    // The pattern cannot express "not this Thursday". Before overrides, a Holy Week closure or a
    // day with one sonographer instead of two had to be handled by telephoning every patient who
    // took a slot the clinic could not honour. `resolveDay` is the same answer booking and
    // rescheduling check against. [1.124.0]
    const day = await resolveDay(date);
    if (!day.isOpen) {
      return {
        date,
        isOpen: false,
        slots: [],
        // Why, when the clinic has said. A closed day with no reason reads as a broken website;
        // "Closed — Holy Week" reads as a clinic that is shut.
        note: day.note,
      };
    }

    const isToday = date === todayLocalDateString();
    const nowMinute = minuteOfDay(new Date());

    // [1.192.0] One entry per ARRIVAL WINDOW, in the slots array's shape (time, available, tooSoon),
    // with its end, label and status ("available", "almost", "full", or "not_offered" when a test on
    // the booking rules it out). Given the tests (or, moving a booking, the booking), a window is
    // measured against what they need in each department; without them, it is offered while any
    // department has room, and booking asks again with the real tests.
    // [1.144.0] Today, a window less than the booking notice away (an hour) is not offered (`tooSoon`).
    let demand = null;
    let exclude = null;
    if (appointmentId) {
      const moving = await appointmentRepository.findById(appointmentId);
      // Only the booking's own account, or staff, may measure the windows by it: it names the
      // departments a patient's visit needs.
      const mayRead = moving && (isStaffUser(requestingUser)
        || await assertClientOwnsPatient(requestingUser, moving.patient_id).then(() => true, () => false));
      if (mayRead) {
        demand = await arrivalWindowService.demandOf({ visitId: moving.patient_visit_id });
        exclude = moving.id;
      }
    } else if ((testIds || []).length || (packageIds || []).length) {
      demand = await arrivalWindowService.demandOf({ testIds, packageIds });
    }
    const { settings, windows } = await arrivalWindowService.describeWindows({
      date, day, demand, excludeAppointmentId: exclude,
      isTooSoon: (start) => isToday && isTooSoon(start, nowMinute, BOOKING_NOTICE_MINUTES),
    });

    // `note` rides along on an OPEN day too: "Half day — staff training" is exactly the sort of
    // thing a patient should read before choosing a time, not after arriving.
    return {
      date,
      isOpen: true,
      slots: windows,
      note: day.note,
      noticeMinutes: BOOKING_NOTICE_MINUTES,
      windowMinutes: settings.windowMinutes,
      ...(demand && {
        minutesNeeded: demand.needed,
        duration: arrivalWindowService.durationLabel(demand.totalMinutes),
        windowRule: demand.limits.includes('first') ? 'first_window_only' : demand.limits.includes('morning') ? 'morning_only' : null,
      }),
    };
  }

  // Books an appointment and everything that belongs to it in ONE transaction.
  //
  // The tests and the optional HMO request used to be two further HTTP calls made by the browser
  // after this one had already committed. A failure in either left an appointment that existed
  // while the patient was told the booking failed -- and because a non-cancelled appointment
  // occupies its slot, that phantom then refused the patient's own retry as "no longer
  // available". Both now live inside this transaction, so a booking either exists completely or
  // not at all.
  async createAppointment({
    patientId, scheduledDate, scheduledTime, notes, createdBy, requestingUser,
    testIds = [], packageIds = [], hmo = null, hmoCardFile = null, doctorRequestFile = null, referral = null,
    payNow = null, discountClaim = null, discountIdFile = null, sexLimitReason = null, arrivalAcknowledged = false
  }) {
    // db.withTransaction rather than a hand-managed db.pool.connect(). Everything underneath —
    // testService.attachTests, hmoService.createRequest and the auditService.log inside it — runs
    // on this one connection automatically, so nothing under the advisory lock can check out a
    // second connection while holding the first. With a bounded pool that is a deadlock: ten
    // concurrent bookings hold all ten connections, each waiting for one that will never come
    // free. It also removes the `committed` flag this used to need — the post-commit work below
    // is now structurally outside the transaction rather than inside its try.
    let outcome;
    let payerName = 'a patient';
    let declaredDiscount = null;
    try {
      // Inside the try, though it runs before the transaction: multer has already written the card
      // by the time this method is entered, so a 403 here would otherwise leave it on disk forever.
      await assertClientOwnsPatient(requestingUser, patientId);

      // [1.124.0] A booking is for something. A probe booked with no tests: a slot taken, a visit
      // with nothing to do or to charge. The booking screen already required one.
      if ((testIds || []).length === 0 && (packageIds || []).length === 0) {
        const error = new Error('Choose at least one test or package to book.');
        error.statusCode = 400;
        throw error;
      }

      // Payment first. [1.132.0] Steven: a booking made at the clinic is paid there and then, in
      // this same request, so the desk never holds a slot for someone who has not paid; an HMO
      // booking waits on its HMO instead (see `provisional` below).
      assertMayBook(requestingUser, { hmo: Boolean(hmo), payNow });

      // [1.153.0] Steven: no account published, no booking. Payment first has nothing to stand on
      // otherwise: the patient has nowhere to send money, and with no time to pay, an unpaid booking
      // held its slot until its day passed. An HMO booking too: refused, it has to be paid. A booking
      // at the desk is paid there, so it needs no account. An Admin's Today says why nobody is booking.
      if (!isStaffUser(requestingUser) && !paymentGatewayService.isConfigured()
        && (await paymentMethodRepository.findActive()).length === 0) {
        const error = new Error('Online booking is closed for now, because the clinic has no payment account set up. Please call the clinic, or come in as a walk-in.');
        error.statusCode = 409;
        throw error;
      }

      // Still ahead of the transaction, so a booking that cannot succeed never takes the slot's
      // advisory lock, and inside the try so a rejection still discards the uploaded card.
      //
      // A staff caller reaches here without assertClientOwnsPatient having read anything, so an
      // unknown patientId would otherwise pass this assertion with an undefined type and fail
      // later as a foreign-key violation — a 500 where a 404 is the honest answer.
      const bookingPatient = await patientRepository.findPatientById(patientId);
      if (!bookingPatient) {
        const error = new Error('Patient not found');
        error.statusCode = 404;
        throw error;
      }
      // [1.154.0] An archived record is read, not worked on. The Desk has refused a visit on one since
      // [1.56.0], and a booking was the way round it: made online, for a record the front desk then
      // could not find when the patient arrived. Past results stay readable; the clinic restores it.
      if (bookingPatient.archived_at) {
        const error = new Error(isStaffUser(requestingUser)
          ? `${bookingPatient.first_name} ${bookingPatient.last_name}'s record is archived. Restore it on Patient Records before booking.`
          : 'This patient record is inactive, so it cannot be booked online. Please contact the clinic, who can restore it.');
        error.statusCode = 409;
        throw error;
      }
      payerName = `${bookingPatient.first_name} ${bookingPatient.last_name}`;
      // [1.107.0] A patient's HMO booking carries the doctor's signed request, and that paper also
      // answers "who referred them", so a patient no longer types the doctor's name. Optional otherwise.
      assertDoctorRequestIfRequired({
        isStaff: isStaffUser(requestingUser),
        hasDoctorRequest: Boolean(doctorRequestFile),
        hasHmoClaim: Boolean(hmo),
        patientTypeName: bookingPatient.patient_type_name
      });
      assertReferralIfRequired({
        patientTypeName: bookingPatient.patient_type_name,
        hasHmoClaim: Boolean(hmo),
        referringPhysician: referral?.referringPhysician,
        hasDoctorRequest: Boolean(doctorRequestFile)
      });

      // Cheapest guard first, and outside the transaction: a past date needs no advisory lock and
      // no capacity check to be refused. [1.33.0]
      assertNotInThePast(scheduledDate);

      outcome = await db.withTransaction(async () => {
        // 1. Validate the requested slot against clinic operating hours
        const hours = await assertSlotWithinOperatingHours(scheduledDate, scheduledTime);

        // 2. Serialize concurrent bookings for the same slot (no row exists yet to lock
        //    on an empty slot, so an advisory lock closes that race window).
        //    Everything from here to COMMIT runs while other bookings for this slot wait, so keep
        //    it short -- in particular, never put a file write or a network call in here.
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${scheduledDate}|${scheduledTime}`]);
        // [1.170.0] The patient's lock, which archiving takes, and the record asked again.
        await patientRepository.lockPatient(patientId);
        if ((await patientRepository.findPatientById(patientId))?.archived_at) {
          const error = new Error('This patient record was just archived, so it cannot be booked. Please contact the clinic.');
          error.statusCode = 409;
          throw error;
        }

        // 3. Has this patient already booked this exact slot? Checked inside the lock, so it is
        //    race-free, and BEFORE the capacity check below -- which matters at the seeded
        //    max_concurrent_bookings of 1, where the patient's own booking would otherwise be the
        //    thing that makes the slot look full. Returning the existing booking is what makes a
        //    retry after a lost response safe: the patient re-enters the same patient, date and
        //    time, which is a natural idempotency key they regenerate for free.
        //
        //    Keyed on the patient, not the account: one account owns several profiles, so two
        //    dependents at the same time are two different patients and correctly both allowed.
        const existing = await appointmentRepository.findActiveByPatientAndSlot(
          { patientId, scheduledDate, scheduledTime }
        );
        if (existing) {
          // [1.124.0] A re-sent booking ADDS its tests to the one already made, and that one may
          // be paid: the tests went on a settled visit nobody would charge for, which [1.55.0]
          // closed at the Desk and this path still allowed.
          // [1.157.0] A package already on it is not an addition: a lost reply re-sent after paying
          // was refused as if the patient were changing a paid booking.
          const lines = await testRepository.findTestsByVisitId(existing.patient_visit_id);
          const onIt = new Set(lines.map((t) => t.test_id));
          const packagesOnIt = new Set(lines.map((t) => t.package_id).filter(Boolean));
          const adding = packageIds.some((id) => !packagesOnIt.has(parseInt(id, 10)))
            || testIds.some((id) => !onIt.has(parseInt(id, 10)));
          // [1.170.0] The visit's lock before asking whether it is paid, as taking payment does.
          if (adding) await visitRepository.lockVisit(existing.patient_visit_id);
          if (adding && await paymentRepository.hasPaidPayment(existing.patient_visit_id)) {
            // [1.192.0] Names the other ways, not "another day": another window that day will do.
            const error = new Error('This booking has already been paid, so its tests are final. Book the extra tests in another window, or come in as a walk-in for them.');
            error.statusCode = 409;
            throw error;
          }
          // [1.151.0] Nor under a payment already sent: the bill is locked while a proof waits
          // (services/billLock.js), and this path went round it. 190 sent, 890 recorded.
          if (adding && await paymentSubmissionRepository.findPendingForVisit(existing.patient_visit_id)) {
            const error = new Error('Your payment for this booking is waiting to be checked, so its tests cannot change. Book the extra tests in another window, or come in as a walk-in for them.');
            error.statusCode = 409;
            throw error;
          }
          if (adding && !isStaffUser(requestingUser)) {
            await assertNoRepeat({
              patientId, patientName: payerName, day: scheduledDate, testIds, packageIds,
              exceptVisitId: existing.patient_visit_id, requestingUser,
            });
          }
          let visitTests;
          if (packageIds.length) {
            await packageService.attachPackages(existing.patient_visit_id, packageIds, { requestingUser });
          }
          if (testIds.length) {
            visitTests = await testService.attachTests(existing.patient_visit_id, testIds, { requestingUser, sexLimitReason });
          } else {
            visitTests = await testRepository.findTestsByVisitId(existing.patient_visit_id);
          }

          // A booking made at the clinic is paid as it is made [1.132.0]: a re-sent one whose first
          // reply was lost is already paid, and is returned as it is.
          const payment = payNow && !(await paymentRepository.hasPaidPayment(existing.patient_visit_id))
            ? await payOnTheSpot(existing.patient_visit_id, payNow, createdBy)
            : null;

          return { appointment: existing, visitTests, hmoRequest: null, payment, alreadyBooked: true, testsAdded: adding };
        }

        // [1.157.0] The same test in another slot that day. The slot's lock above does not cover two
        // tabs booking DIFFERENT slots, so this patient's day has a lock of its own, always taken
        // after the slot's, so the two can never wait on each other in a circle.
        if (!isStaffUser(requestingUser)) {
          await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`patient-day|${patientId}|${scheduledDate}`]);
          await assertNoRepeat({
            patientId, patientName: payerName, day: scheduledDate, testIds, packageIds, requestingUser,
          });
        }

        // [1.192.0] Room in the window, department by department: a package draws on every department
        // it touches, and the window is refused when any of them lacks the minutes. Walk-ins are never
        // measured against this: it is the bookings' share of each window.
        const { window: bookedWindow, settings: windowSettings } = await arrivalWindowService.assertRoom({
          date: scheduledDate, day: hours.day, time: scheduledTime,
          demand: await arrivalWindowService.demandOf({ testIds, packageIds }),
        });
        // [1.202.0] A booking holds no place in line, and the patient says they know it: refused without
        // the tick, naming the time. Staff bookings are exempt (the patient is at the desk).
        if (!isStaffUser(requestingUser)) {
          assertArrivalAcknowledged(arrivalAcknowledged, arrivalWindowService.arrivalFor(bookedWindow, windowSettings, hours.day));
        }

        // 3b. [1.146.0] Checked before anything is written: a senior's age, the ID number, the photo.
        if (discountClaim) {
          if (isStaffUser(requestingUser)) {
            const error = new Error('Staff give a discount at the till, after seeing the ID.');
            error.statusCode = 400;
            throw error;
          }
          declaredDiscount = await discountService.assertDeclarable({
            kind: discountClaim.kind, idNumber: discountClaim.idNumber, idFile: discountIdFile, patient: bookingPatient,
          });
        }

        // 4. Create the patient_visit record first (visit_type = 'Appointment')
        //
        // The referring physician goes on at creation rather than being written back afterwards
        // by hmoService: this path is minting the visit, so it can simply record it, and
        // assertVisitNamesReferrer then finds the visit already named one and has nothing to do.
        //
        // No queue ticket. [1.92.0] A booking gets its ticket, and its place in the queue, when the
        // desk checks the patient in (updateStatus). A ticket issued now would come from the day the
        // booking was MADE, which for any booking made ahead is another day's line.
        const visit = await visitRepository.createVisit({
          patientId,
          visitType: 'Appointment',
          notes,
          queueNumber: null,
          createdBy,
          ...normaliseReferral(referral || {}),
          doctorRequest: doctorRequestFile,
          // [1.136.0] Stored now, so the patient's "Booked online" never changes afterwards.
          bookedOnline: !isStaffUser(requestingUser),
        });

        // 5. Create the appointment record linked to the visit
        //
        // Provisional — a HOLD rather than a claim — only for a client's own self-pay booking.
        // [1.35.0] That is the single case where nobody has committed anything: the patient is at
        // home, the money has not moved, and until this change an abandoned checkout kept the slot
        // for good because capacity asked only whether the row existed.
        //
        // The three exclusions are each a case where the booking is already real:
        //   staff caller  — the patient is standing at the desk
        //   HMO claim     — settled at the clinic by design, so it must never be made conditional
        //                   on an online payment that is never going to happen
        //   no gateway    — with no online payment configured the instruction is "pay at the
        //                   counter", and a slot that expires while the patient travels to the
        //                   clinic would be a worse bug than the one being fixed
        // [1.123.0] Payment first: the clinic's own GCash/bank details count as paying online too.
        // A self-pay booking a patient makes now holds its slot for the payment window whenever
        // the clinic takes payment online at all; before, only the (switched-off) gateway did,
        // so an unpaid booking held its slot for good.
        //
        // [1.132.0] Payment first, for every booking. An HMO booking, staff-made or not, holds its
        // slot until its own start while the claim waits (the HMO's approval is its payment, see
        // hmoService.settleBookingAfterDecision). A booking made at the clinic is paid below, in
        // this transaction, so it takes its slot outright.
        const selfPayOnline = !isStaffUser(requestingUser) && !hmo;
        const gatewayOn = paymentGatewayService.isConfigured();
        // [1.153.0] Without an account or the gateway a patient's booking was refused above.
        const payingOnline = selfPayOnline ? (gatewayOn ? true : 'manual') : false;

        const appointment = await appointmentRepository.createAppointment({
          patientVisitId: visit.id,
          scheduledDate,
          scheduledTime,
          notes,
          provisional: hmo ? 'hmo' : payingOnline,
          arrivalAcknowledged: !isStaffUser(requestingUser) && isTicked(arrivalAcknowledged),
        });

        // [1.146.0] A Senior Citizen or PWD discount declared with the booking: the bill is
        // discounted now, and granted when whoever takes the payment has checked the ID.
        if (declaredDiscount) {
          await discountRepository.declareOnVisit(visit.id, {
            discountTypeId: declaredDiscount.id,
            idNumber: String(discountClaim.idNumber).trim(),
            idFilePath: discountIdFile.filename,
            idMimeType: discountIdFile.mimetype,
          });
          await auditService.log({
            actorId: requestingUser?.userId, action: 'discount.declared', entityType: 'patient_visit', entityId: visit.id,
            description: `Declared ${declaredDiscount.name} (${declaredDiscount.percentage}%) when booking, ID ${String(discountClaim.idNumber).trim()}: to be checked when paid`,
          });
        }

        // 6. Attach the chosen tests, and the HMO claim if one was made. Order matters:
        //    hmo_request_tests references visit_tests.
        // Packages first: both writes are ON CONFLICT DO NOTHING against
        // uq_visit_tests_visit_test, so for a test that is both inside a bundle and picked
        // individually, whichever lands first sets the price. The package's allocated share is
        // the one that must survive, or the bundle quietly costs more than its fixed price.
        if (packageIds.length) {
          await packageService.attachPackages(visit.id, packageIds, { requestingUser });
        }
        const visitTests = testIds.length
          ? await testService.attachTests(visit.id, testIds, { requestingUser, sexLimitReason })
          : (packageIds.length ? await testRepository.findTestsByVisitId(visit.id) : []);

        let hmoRequest = null;
        if (hmo && visitTests.length) {
          hmoRequest = await hmoService.createRequest({
            hmoProviderId: hmo.providerId,
            approvalCode: hmo.approvalCode || null,
            visitTestIds: visitTests.map((vt) => vt.id),
            cardFile: hmoCardFile
          }, requestingUser, { ownershipAlreadyAsserted: true });
        }

        // Paid as it is made [1.132.0], through the till's own path (one receipt, the cash-up, the
        // statutory register), in this transaction: the booking exists paid, or not at all.
        const payment = payNow ? await payOnTheSpot(visit.id, payNow, createdBy) : null;

        return {
          appointment: { ...appointment, queue_number: visit.queue_number },
          visitTests,
          hmoRequest,
          payment,
          alreadyBooked: false,
          queueNumber: visit.queue_number
        };
      });
    } catch (err) {
      // Nothing committed, so nothing references the card or the doctor's request, and the bytes
      // multer wrote are unreachable. This is the ONLY place they are discarded on failure: past
      // this catch the transaction has committed, and deleting them would break a booking that
      // exists.
      discardHmoCard(hmoCardFile, doctorRequestFile, discountIdFile);
      throw err;
    }

    // ── Committed from here. Nothing below may delete the evidence or fail the booking. ──────
    if (outcome.alreadyBooked) {
      if (outcome.payment) await announcePayment(outcome.payment, payerName);
      // A retry re-sends the evidence the original booking already carries, and this path files
      // no new claim for it to attach to. Drop the bytes rather than letting a re-submission swap
      // the evidence under a claim an Admin may already have reviewed.
      discardHmoCard(hmoCardFile, doctorRequestFile, discountIdFile);
      // No notification either: staff were already told about this booking when it was made.
      //
      // [1.151.0] With the bill, as a new booking has: without it the confirmation added up the
      // tests for itself and left out a declared discount, and read an HMO booking as one to pay.
      const again = await paymentService.getBillingSummary(outcome.appointment.patient_visit_id).catch(() => null);
      return { ...outcome, amountDue: again ? again.totalAmount : null, hmoPending: Number(again?.hmoPendingCount) > 0 };
    }

    if (outcome.payment) await announcePayment(outcome.payment, payerName);

    // Module 18 (Notification): Receptionist owns intake/check-in for a booked appointment;
    // Admin/SuperAdmin have standing oversight (matches the existing Appointments Oversight
    // page). Outside the transaction so a notification failure can never roll back a real
    // booking — and notifyRoles swallows its own errors, so it cannot fail the request either.
    await notificationService.notifyRoles(['Receptionist', 'Admin', 'SuperAdmin'], {
      title: 'New Appointment Booked',
      target: { kind: 'booking', reference: outcome.appointment.appointment_reference },
      message: `${outcome.appointment.appointment_reference} — ${scheduledDate} at ${formatTime12(scheduledTime)}`,
      type: 'info'
    });

    if (outcome.hmoRequest && !outcome.alreadyBooked) {
      hmoService.announceClaim(outcome.hmoRequest.id).catch(() => { /* the booking stands */ });
    }

    // And tell the patient. [1.24.0] Staff got a notification and the patient got nothing but a
    // confirmation screen that vanishes when the tab closes — taking the reference the front desk
    // asks for with it. The email also carries the preparation instructions, which is the part
    // that stops somebody arriving unable to be tested.
    //
    // Sent after the reply, not before it. [1.74.0] Awaiting it made every booking wait on Gmail:
    // 3–4 seconds a send on an ordinary run, and 44 seconds for one on 2026-09-14 — the patient's
    // Book button spinning for all of it, and three specs failing at their 90-second timeout. The
    // booking is committed and correct before this line and emailBookingConfirmation never throws,
    // so there is nothing for the caller to wait for. The .catch is the rule for background work:
    // server.js shuts down on an unhandled rejection. Cancel and reschedule do the same.
    this.emailBookingConfirmation(outcome.appointment.id).catch(() => {});

    // [1.146.0] The amount to pay, as the bill states it: a declared discount makes it less than
    // the sum of the tests, which is what the confirmation screen used to add up for itself.
    const bill = await paymentService.getBillingSummary(outcome.appointment.patient_visit_id).catch(() => null);
    // [1.193.0] The window, so the confirmation says it whole.
    const [withWindow] = await arrivalWindowService.withWindows([outcome.appointment]);
    return { ...outcome, appointment: withWindow, amountDue: bill ? bill.totalAmount : null };
  }

  /**
   * Looks up a booking by the reference its QR encodes. This is the check-in scan.
   *
   * @param {string} reference
   * @returns {Promise<object|null>}
   *
   * The QR carries this string and nothing else, precisely so a scan and a typed reference are the
   * same lookup — packing a second value into the code would stop check-in working.
   */
  async verifyByReference(reference) {
    const appointment = await appointmentRepository.findByReference(reference);
    if (!appointment) {
      const error = new Error('Appointment not found. Invalid reference code.');
      error.statusCode = 404;
      throw error;
    }
    // [1.193.0] With its arrival window, for the Desk's booking card.
    const [withWindow] = await arrivalWindowService.withWindows([appointment]);
    return withWindow;
  }

  /**
   * The patient's own bookings, each carrying a wait estimate when it is in today's queue.
   *
   * [1.62.0] The estimate is applied through the SAME `queueEstimateService` the staff queue uses,
   * with the same rate and the same rounding. Two independent calculations of "how long until I am
   * seen" would disagree within a minute of each other, and the patient would be looking at one
   * while the receptionist read the other — which is worse than neither screen having a number.
   */
  /**
   * A patient lets go of their own UNPAID booking. [1.146.0] Steven: when their HMO says no, or
   * they change their mind, waiting for the time to pay to run out kept a slot from somebody else
   * for nothing. Removed as the sweep removes an unpaid booking, with its Activity Log line and any
   * payment proof kept on record. Never a paid one (a receipt is final [1.155.0]: it is moved instead), one
   * already checked in (the desk has it), or one whose payment is waiting to be checked.
   */
  async releaseUnpaid(appointmentId, requestingUser) {
    const id = parseInt(appointmentId, 10);
    const refuse = (status, message) => {
      const error = new Error(message);
      error.statusCode = status;
      throw error;
    };
    if (!Number.isInteger(id) || id <= 0) refuse(400, 'Invalid booking.');
    const first = await visitRepository.findUnpaidBooking({ appointmentId: id });
    if (!first) refuse(404, 'Booking not found.');
    // [1.169.0] Checked and removed in one transaction, behind the visit's lock, and the booking read
    // again once the lock is held: released while the desk checked it in, both answered yes and a
    // patient standing at the desk with a ticket had their booking deleted.
    return db.withTransaction(async () => {
      await visitRepository.lockVisit(first.id);
      const booking = await visitRepository.findUnpaidBooking({ appointmentId: id });
      if (!booking) refuse(404, 'Booking not found.');
      if (booking.user_id !== requestingUser?.userId) {
        refuse(403, 'Access forbidden. This booking does not belong to your account.');
      }
      if (booking.paid) {
        refuse(409, 'This booking is paid, so it stays yours. It can be moved to another time, but a payment is final.');
      }
      if (booking.appointment_status !== 'Pending') {
        refuse(409, 'You have already checked in for this booking. Please speak to the front desk.');
      }
      if (booking.proof_waiting) {
        refuse(409, 'Your payment for this booking is waiting to be checked by the clinic. If you do not want to go ahead, please call the clinic before it is confirmed.');
      }
      // [1.175.0] Part of it is paid and confirmed: a partial payment is not refunded, so the booking stays.
      if (booking.payment_locked) {
        refuse(409, 'Part of this booking has been paid and the clinic has confirmed it, so it cannot be released. Pay the rest to keep it, or call the clinic.');
      }
      await unpaidExpiryService.removeNow(booking, { why: 'released_by_patient', actorId: requestingUser.userId });
      return { reference: booking.appointment_reference, released: true };
    });
  }

  async getClientBookings(userId) {
    const rows = await appointmentRepository.findByPatientUserId(userId);
    if (!rows.length) return rows;
    // The amount to pay is the bill the cashier will record, discount included. [1.146.0] It was
    // the sum of the tests, so a senior who declared the discount was asked for the full price.
    const billed = rows.map((b) => (b.discount_percentage == null ? b : {
      ...b,
      amount_due: discountService.computeBreakdown({
        subtotal: b.amount_due, hmoCoverage: 0, percentage: b.discount_percentage, isStatutory: b.discount_is_statutory,
      }).netDue.toFixed(2),
    }));
    // [1.175.0] A short payment: what the cashier confirmed, and what is still to pay against the
    // bill, in centavos (utils/shortfall.js). A paid one that took more than the bill: what is to be
    // handed back, said only once a cashier has confirmed it, until it has been.
    const bookings = billed.map((b) => {
      const locked = Boolean(b.has_confirmed_short) && !b.is_paid;
      const remaining = Math.max(0, toCentavos(b.amount_due) - toCentavos(b.amount_received || 0));
      const over = Number(b.overpaid_amount) || 0;
      return {
        ...b,
        payment_locked: locked,
        amount_received: locked ? toPesos(toCentavos(b.amount_received)).toFixed(2) : '0.00',
        amount_remaining: locked ? toPesos(remaining).toFixed(2) : null,
        to_return: b.is_paid && over > 0 && !b.overpayment_returned ? over.toFixed(2) : null,
        returned_amount: b.is_paid && over > 0 && b.overpayment_returned ? over.toFixed(2) : null,
      };
    });

    // One rate for the whole list. Rows with a null `patients_ahead` are not in today's queue and
    // are returned untouched, without an estimate.
    const rate = await queueEstimateService.getServiceRate();
    // [1.193.0] Each with its arrival window, so the portal says the window and never a time.
    return arrivalWindowService.withWindows(bookings.map((booking) => (
      booking.patients_ahead === null || booking.patients_ahead === undefined
        ? booking
        : { ...booking, ...queueEstimateService.estimateFor(booking.patients_ahead, rate) }
    )));
  }

  async getAllAppointments({ status, dateFrom, dateTo, page, limit } = {}) {
    const limitNum = limit ? Math.min(Math.max(parseInt(limit, 10) || 0, 1), 100) : null;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);

    const rows = await appointmentRepository.findAll({
      status,
      dateFrom,
      dateTo,
      limit: limitNum,
      offset: limitNum ? (pageNum - 1) * limitNum : 0,
    });

    // [1.193.0] Each with its arrival window, for the Desk, Today and Appointments.
    const withWindows = await arrivalWindowService.withWindows(Array.from(rows));
    if (!limitNum) return withWindows;
    return {
      appointments: withWindows,
      total: rows.total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(rows.total / limitNum)),
    };
  }

  /**
   * Emails the patient their own booking. [1.24.0]
   *
   * Wrapped rather than inlined at each call site because all three appointment emails share the
   * same shape — read the context, skip quietly if there is nobody to write to, never let a mail
   * problem surface as a failed booking. Every caller is past its COMMIT.
   */
  async emailBookingConfirmation(appointmentId) {
    try {
      const ctx = await appointmentRepository.findEmailContextById(appointmentId);
      if (!ctx) return;
      await appointmentEmailService.sendBookingConfirmation({
        to: ctx.email,
        patientName: `${ctx.first_name} ${ctx.last_name}`,
        reference: ctx.appointment_reference,
        date: ctx.scheduled_date,
        time: ctx.scheduled_time,
        queueNumber: ctx.queue_number,
        tests: ctx.tests || [],
      });
    } catch (err) {
      // The booking is already committed and correct. An email problem is not the patient's
      // problem and must not be reported as one.
      logger.error(`Booking confirmation email failed for appointment ${appointmentId}: ${err.message}`);
    }
  }

  /**
   * Moves an existing booking to a different slot.
   *
   * Cancel-and-rebook was the only way to change a booking, and it is not equivalent: between the
   * two calls the patient holds nothing, and at the seeded capacity of one patient per slot
   * somebody else can take the replacement in the gap. The patient ends up with no appointment
   * having started with one, which is a worse outcome than being told the new time is unavailable.
   * Here the move either happens or the original stands.
   *
   * Only a Pending booking can move. 'Confirmed' is the receptionist's check-in — the patient is
   * at the desk, so a new date is not what anyone means — and Completed / No Show / Cancelled are
   * all finished.
   *
   * A move says why. [1.105.0] Whoever moves it — the patient, or staff on their behalf — gives a
   * reason, which is kept on the booking, in the audit entry, in the staff notification and in
   * the patient's email. Checked first, the way a payment rejection's reason is: it is a fact
   * about the request, and refusing it reveals nothing about the booking.
   */
  async rescheduleAppointment(id, { scheduledDate, scheduledTime, reason, arrivalAcknowledged = false }, requestingUser) {
    const why = String(reason ?? '').trim();
    if (!why) {
      const error = new Error('Say why the appointment is being moved.');
      error.statusCode = 400;
      throw error;
    }
    if (why.length > RESCHEDULE_REASON_MAX) {
      const error = new Error(`Keep the reason under ${RESCHEDULE_REASON_MAX} characters.`);
      error.statusCode = 400;
      throw error;
    }

    const appointment = await appointmentRepository.findById(id);
    if (!appointment) {
      const error = new Error('Appointment not found');
      error.statusCode = 404;
      throw error;
    }

    await assertClientOwnsPatient(requestingUser, appointment.patient_id);

    if (appointment.status !== 'Pending') {
      throw refuseReschedule(appointment.status);
    }

    // Moving a booking backwards into the past is the same defect as creating one there, and this
    // is the only other writer of scheduled_date. Checked after the ownership and status guards
    // so a client learns "not yours" before "wrong date" — the weaker statement first. [1.33.0]
    assertNotInThePast(scheduledDate, 'Move it to');

    const previous = {
      date: formatDateOnly(appointment.scheduled_date),
      time: String(appointment.scheduled_time).slice(0, 5),
    };

    // [1.151.0] Nothing to move. It went through, recorded a "reason" and emailed the patient that
    // their appointment had moved to the time it was already at. A booking whose hold ran out may
    // ask for its own time again, since it no longer holds it (restartLapsedHold, below).
    const holdLapsed = appointment.held_until && new Date(appointment.held_until) <= new Date();
    if (!holdLapsed && previous.date === scheduledDate && previous.time === String(scheduledTime).slice(0, 5)) {
      const error = new Error('This booking is already in that window. Choose a different date or window.');
      error.statusCode = 409;
      throw error;
    }

    const updated = await db.withTransaction(async () => {
      const hours = await assertSlotWithinOperatingHours(scheduledDate, scheduledTime);

      // Same advisory lock as booking, on the same key, so a reschedule and a fresh booking
      // competing for the last place in a slot are serialised against each other rather than both
      // reading a stale count.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${scheduledDate}|${scheduledTime}`]);

      // Another of this patient's bookings already sitting in the target slot. Refused rather
      // than merged: two bookings becoming one silently loses whatever was attached to this one.
      const clash = await appointmentRepository.findActiveByPatientAndSlot({
        patientId: appointment.patient_id, scheduledDate, scheduledTime,
      });
      if (clash && clash.id !== appointment.id) {
        const error = new Error('This patient already has a booking in that window.');
        error.statusCode = 409;
        throw error;
      }

      // [1.157.0] Booking CBC on two days and moving one onto the other's day was the way round
      // the same-day rule. The desk moves a booking on its own judgement, as it does a repeat.
      if (!isStaffUser(requestingUser) && previous.date !== scheduledDate) {
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`patient-day|${appointment.patient_id}|${scheduledDate}`]);
        const lines = await testRepository.findTestsByVisitId(appointment.patient_visit_id);
        await assertNoRepeat({
          patientId: appointment.patient_id,
          patientName: `${appointment.first_name} ${appointment.last_name}`,
          day: scheduledDate,
          testIds: lines.map((line) => line.test_id),
          exceptVisitId: appointment.patient_visit_id,
          requestingUser,
        });
      }

      // Excluding itself, so moving to a different date at the same time of day is not blocked
      // by its own row.
      // [1.192.0] Room in the new window for this booking's own tests, not counting itself.
      const { window: newWindow, settings: windowSettings } = await arrivalWindowService.assertRoom({
        date: scheduledDate, day: hours.day, time: scheduledTime,
        demand: await arrivalWindowService.demandOf({ visitId: appointment.patient_visit_id }),
        excludeAppointmentId: appointment.id,
      });
      // [1.202.0] Moving a booking asks for the patient's tick again, for the new window's time.
      const patientMoving = !isStaffUser(requestingUser);
      if (patientMoving) {
        assertArrivalAcknowledged(arrivalAcknowledged, arrivalWindowService.arrivalFor(newWindow, windowSettings, hours.day));
      }

      let moved = await appointmentRepository.updateSchedule(id, {
        scheduledDate, scheduledTime, reason: why, arrivalAcknowledged: patientMoving,
      });

      // Compare-and-swap: no row means the status stopped being Pending between the read above and
      // this write — the receptionist checked the patient in at the desk while the move was in
      // flight. Checked before the audit entry on purpose: a log line attesting to a move that did
      // not happen is worse than no line, and throwing here rolls the transaction back before the
      // post-commit notification and reschedule email can go out.
      if (!moved) {
        const current = await appointmentRepository.findById(id);
        throw refuseReschedule(current?.status);
      }

      // [1.130.0] Not paid in time, so it had released its slot: the new slot is held for a fresh
      // time to pay, or the move would land a booking that holds nothing and cannot be paid.
      const reheld = await appointmentRepository.restartLapsedHold(id, { gateway: paymentGatewayService.isConfigured() });
      if (reheld) moved = reheld;
      // [1.132.0] One still waiting on its HMO holds the new slot until the new start instead.
      const hmoHeld = await appointmentRepository.holdForHmo(moved.patient_visit_id);
      if (hmoHeld) moved = hmoHeld;

      // Audited: a booking moving is a change to a commitment made to a patient, and when staff
      // do it on someone's behalf the record of who and when is the whole point. Low volume, so
      // none of the fan-out concern that keeps logPhiRead off worklists applies.
      await auditService.log({
        actorId: requestingUser?.userId,
        action: 'appointment.rescheduled',
        entityType: 'appointment',
        entityId: appointment.id,
        description:
          `${appointment.appointment_reference}: ${previous.date} ${previous.time} → ` +
          `${scheduledDate} ${String(scheduledTime).slice(0, 5)} — ${why}`,
      });

      return moved;
    });

    // After the commit, and notifyRoles swallows its own errors, so a notification problem can
    // never report a completed move as failed.
    await notificationService.notifyRoles(['Receptionist', 'Admin', 'SuperAdmin'], {
      title: 'Appointment Rescheduled',
      target: { kind: 'booking', reference: appointment.appointment_reference },
      message:
        `${appointment.first_name} ${appointment.last_name} — ${previous.date} ${previous.time} → ` +
        `${scheduledDate} ${String(scheduledTime).slice(0, 5)}. Reason: ${why}`,
      type: 'info',
    });

    // The patient needs this one more than staff do, and especially when reception moved it on
    // their behalf over the phone — otherwise the only record of the new time is a conversation.
    // Not awaited, for the reason given in createAppointment. [1.74.0]
    this.emailRescheduleNotice(id, previous, { date: scheduledDate, time: scheduledTime }, why).catch(() => {});

    return { ...updated, queue_number: appointment.queue_number, previous };
  }

  /** The reschedule notice. Never throws: a mail problem is logged, never reported as a failed move. */
  async emailRescheduleNotice(id, previous, moved, reason) {
    try {
      const ctx = await appointmentRepository.findEmailContextById(id);
      if (ctx) {
        await appointmentEmailService.sendRescheduleNotice({
          to: ctx.email,
          patientName: `${ctx.first_name} ${ctx.last_name}`,
          reference: ctx.appointment_reference,
          from: previous,
          moved,
          reason,
          queueNumber: ctx.queue_number,
        });
      }
    } catch (err) {
      logger.error(`Reschedule email failed for appointment ${id}: ${err.message}`);
    }
  }

  async updateStatus(id, status, requestingUser = null) {
    const appointment = await appointmentRepository.findById(id);
    if (!appointment) {
      const error = new Error('Appointment not found');
      error.statusCode = 404;
      throw error;
    }
    // What a person may do to a booking by hand: check it in, and nothing else. [1.131.0]
    // Steven: unpaid is temporary. An unpaid booking whose time is up is removed
    // (unpaidExpiryService), and a paid one is moved, never written off, so there is no
    // "Cancelled" and no "No Show" to set. A finished booking cannot change.
    const refuse = (message) => {
      const error = new Error(message);
      error.statusCode = 409;
      throw error;
    };
    if (['Cancelled', 'No Show', 'Completed'].includes(appointment.status)) {
      refuse(`This booking is ${appointment.status === 'No Show' ? 'marked a no-show' : appointment.status.toLowerCase()}, so it can no longer change.`);
    }
    if (status !== 'Confirmed') {
      refuse('A booking is checked in, or moved. An unpaid one is released on its own when its time is up.');
    }
    // [1.175.0] Payment-locked: part paid and confirmed, the rest owed online. No check-in until it is
    // paid, as for any unpaid booking the till cannot take: one receipt carries one payment method.
    if (status === 'Confirmed' && appointment.status === 'Pending'
      && await paymentSubmissionRepository.findPaymentLock(appointment.patient_visit_id)) {
      refuse('Part of this booking has been paid online and the rest is still owed. Take the rest on Online Payments (record the further transfer there), then check the patient in.');
    }
    const bookedFor = formatDateOnly(appointment.scheduled_date);
    const today = todayLocalDateString();
    // [1.202.0] Nobody is turned away for the time they came: the clinic's answer. [1.192.0]'s check-in
    // from the window's opening (built and left off) is removed with its setting; a patient early, late or
    // on another day is checked in, as before.
    // [1.130.0] A booking whose time to pay ran out released its slot ([1.123.0]), and someone else
    // may hold that slot now. Checking it in would seat two patients in one slot; the patient who
    // comes anyway is a walk-in.
    if (status === 'Confirmed' && appointment.status === 'Pending' && appointment.held_until
      && new Date(appointment.held_until) < new Date()) {
      // [1.146.0] Said for what actually happened: an HMO booking whose claim nobody decided by
      // its start was told it "was not paid in time", which sends the desk looking for a payment.
      const hmo = await hmoRepository.findDecisionForVisit(appointment.patient_visit_id);
      refuse(hmo?.pending > 0
        ? "This booking's HMO claim was not decided by its appointment time, so its slot was released. Start a walk-in visit for the patient, and raise the HMO claim on it."
        : 'This booking was not paid in time, so its slot was released. Start a walk-in visit for the patient instead.');
    }

    // Checking a patient in is only meaningful against the booking the receptionist just looked
    // at. Passing the status they read makes this a compare-and-swap against a reschedule landing
    // in the same instant — without it, a move that commits while this call waits on the row lock
    // would be confirmed on top of, leaving Confirmed against a date the patient was never told.
    // Other transitions stay unguarded: they are legitimate from more than one starting state.
    //
    // Checking in is also when a booking joins today's queue. [1.92.0] The visit is stamped with
    // the moment the patient arrived and given today's next ticket, in the same transaction as the
    // status, so a check-in never lands without its place in line or the reverse. Only the FIRST
    // check-in moves it: confirming a booking that is already Confirmed must not send the patient
    // to the back of the line with a new number. When the booking was made stays on the
    // appointment row.
    let joined = null;
    const updated = await db.withTransaction(async () => {
      // [1.169.0] The visit's lock first, which releasing a booking holds too, so a check-in and a
      // release at the same moment take turns and the second sees what the first did.
      await visitRepository.lockVisit(appointment.patient_visit_id);
      const row = await appointmentRepository.updateAppointmentStatus(id, status, { expectedStatus: appointment.status });
      if (row && appointment.status !== 'Confirmed') {
        joined = await visitRepository.joinTodaysQueue(appointment.patient_visit_id);
        // [1.194.0] Joined the queue: the priority stamp, as a walk-in gets at registration.
        if (joined) joined = (await visitService.stampPriority(appointment.patient_visit_id, requestingUser)) || joined;
        // [1.124.0] Checked in on another day than the booking's: the patient is seen today, so
        // the booking is today's. Left alone, it was served today AND still held its own date's
        // slot, and the portal kept showing that date.
        if (bookedFor !== today) {
          await appointmentRepository.moveToTodayAtCheckIn(
            id, `Checked in on ${today}; the booking was for ${bookedFor}.`
          );
        }
      }
      return row;
    });

    if (!updated) {
      const error = new Error(
        'This appointment changed while you were checking it in. Please reload and try again.'
      );
      error.statusCode = 409;
      throw error;
    }

    // Confirming an appointment IS the receptionist's half of the release rule (the QR scan /
    // reference check-in at the front desk). If the booking was already paid online, this is
    // the moment the ticket reaches the modality; if it wasn't, releaseVisitIfReady reports
    // 'unpaid' and the visit correctly stays with the cashier. Reception no longer sets the
    // visit status itself — that call is the release rule's alone.
    if (status === 'Confirmed') {
      await visitService.releaseVisitIfReady(appointment.patient_visit_id);
    }

    // The ticket goes back with the reply, so the desk can tell the patient their number.
    return { ...updated, queue_number: joined?.queue_number ?? appointment.queue_number ?? null };
  }

  /**
   * Takes back a check-in made by mistake: the wrong person's booking, or one for another day. [1.156.0]
   *
   * Only until a department has started on it. The visit leaves today's queue and its ticket goes, and a
   * booking the check-in moved to today returns to its own date if that time is still free. If someone
   * else has it, the booking stays on today, unchecked, for the desk to move: the reply says so.
   */
  async undoCheckIn(id, { reason }, requestingUser) {
    const why = String(reason ?? '').trim();
    const refuse = (statusCode, message) => {
      const error = new Error(message);
      error.statusCode = statusCode;
      return error;
    };
    if (!why) throw refuse(400, 'Say why the check-in is being undone. It is kept in the Activity Log.');
    if (why.length > RESCHEDULE_REASON_MAX) throw refuse(400, `Keep the reason under ${RESCHEDULE_REASON_MAX} characters.`);

    const appointment = await appointmentRepository.findById(id);
    if (!appointment) throw refuse(404, 'Appointment not found');
    if (appointment.status !== 'Confirmed') throw refuse(409, 'This booking is not checked in, so there is nothing to undo.');
    const started = await appointmentRepository.findWorkStartedOnVisit(appointment.patient_visit_id);
    if (started) throw refuse(409, `${started.name} has already been started by its department, so this check-in can no longer be undone.`);

    const time = String(appointment.scheduled_time).slice(0, 5);
    const from = appointment.checked_in_from_date ? formatDateOnly(appointment.checked_in_from_date) : null;
    let backToDate = null;
    if (from && from >= todayLocalDateString()) {
      const day = await resolveDay(from);
      const taken = await appointmentRepository.countActiveInSlot({ scheduledDate: from, scheduledTime: time, excludeId: appointment.id });
      if (day && taken < day.maxConcurrent) backToDate = from;
    }

    const restored = await db.withTransaction(async () => {
      // [1.170.0] The visit's lock, then the department's work asked again: undone while the
      // department attached its report, both went through. Attaching a report takes this lock too.
      await visitRepository.lockVisit(appointment.patient_visit_id);
      const startedNow = await appointmentRepository.findWorkStartedOnVisit(appointment.patient_visit_id);
      if (startedNow) throw refuse(409, `${startedNow.name} has already been started by its department, so this check-in can no longer be undone.`);
      const row = await appointmentRepository.undoCheckIn(id, { backToDate });
      if (!row) throw refuse(409, 'This booking changed while you were undoing it. Please reload and try again.');
      await visitRepository.leaveTodaysQueue(appointment.patient_visit_id, appointment.created_at);
      await auditService.log({
        actorId: requestingUser?.userId,
        action: 'appointment.check_in_undone',
        entityType: 'appointment',
        entityId: appointment.id,
        description: `${appointment.appointment_reference}: check-in undone, ticket ${appointment.queue_number} given up`
          + `${backToDate ? `, back to ${backToDate} ${time}` : ''}. ${why}`,
      });
      return row;
    });

    return {
      appointment: restored,
      movedBack: Boolean(backToDate),
      // Its own date's time went to someone else while it was checked in.
      needsMoving: Boolean(from) && !backToDate,
    };
  }
}

module.exports = new AppointmentService();
module.exports.resolveDay = resolveDay;

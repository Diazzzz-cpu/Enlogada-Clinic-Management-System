const { sendEmail } = require('../config/email');
const { formatTime12 } = require('../constants/clockFormat');
const { windowLabel } = require('../utils/arrivalWindows');
const logger = require('../config/logger');
const env = require('../config/environment');

/**
 * What the patient receives about their own booking. [1.24.0]
 *
 * The system sent exactly two emails: a password reset, and a result release. Booking online
 * produced an in-app notification for *staff* and nothing at all for the patient — so the only
 * record of their appointment was a confirmation screen that vanished when they closed the tab,
 * taking the reference code the front desk asks for with it.
 *
 * That is the standard email a booking system sends, and its absence pushes work onto the clinic:
 * every patient who cannot find their reference becomes a phone call to reception.
 *
 * ── Preparation is the part that actually saves a visit ───────────────────────────────────────
 * A Fasting Blood Sugar needs eight hours without food; a pelvic ultrasound needs a full bladder.
 * A patient told neither arrives unable to be tested, and the slot is lost with them. The
 * instructions are included here because this is the message they will still have on the morning
 * of the appointment — the booking screen is not.
 *
 * ── Never throws, never blocks ────────────────────────────────────────────────────────────────
 * Every function here is called AFTER the booking has committed, and sendEmail already swallows
 * SMTP failures. A clinic with no SMTP configured gets a logged skip and a working booking, which
 * is the correct trade: the appointment is the thing that matters, the email is a courtesy.
 */

const CLINIC_NAME = 'Enlogada Ultrasound and Diagnostic Clinic';

/** A DATE/date-string as something a patient reads, not an ISO instant. */
const readableDate = (value) => {
  const d = value instanceof Date ? value : new Date(`${value}T12:00:00`);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-PH', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
};

// Was `.slice(0, 5)`, which printed 24-hour "09:30" while the screen said "9:30 AM" — the
// clinic quoting two different times for one appointment. [1.36.0]
const readableTime = (value) => formatTime12(value);

/**
 * A booking's arrival window in words, worked out from its date and stored start. [1.193.0] One place,
 * so every email says the same window the portal and the pass say: "8:00 AM to 10:00 AM", and the one
 * sentence (utils/arrivalWindows.js arrivalSentence). A start that is no window's (a booking from
 * before windows, left where it was) is said as "from 9:30 AM", never with a made-up end.
 */
async function windowText(date, time) {
  // Required here, not at the top: appointmentService requires this file.
  const { resolveDay } = require('./appointmentService');
  const arrivalWindowService = require('./arrivalWindowService');
  try {
    const day = await resolveDay(String(date).slice(0, 10));
    const window = await arrivalWindowService.windowOf(day, time);
    if (window) {
      // [1.202.0] When to be there, said the one way (arrivalWindowService.arrivalFor).
      const arrival = arrivalWindowService.arrivalFor(window, await arrivalWindowService.settings(), day);
      return { label: windowLabel(window), sentence: arrival.sentence, beThereBy: readableTime(arrival.beThereBy) };
    }
  } catch { /* said from the start alone below */ }
  return {
    label: `from ${readableTime(time)}`,
    sentence: `Come from ${readableTime(time)}. Patients are served in the order they arrive.`,
    beThereBy: null,
  };
}

/** Bare-minimum HTML escaping. Test names and instructions are clinic-authored, not user input,
 *  but they land in an email body and a stray angle bracket should not break the layout. */
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
));

const shell = (heading, inner) => `
  <div style="font-family: Arial, sans-serif; max-width: 560px; padding: 20px; color: #1e293b;">
    <h2 style="margin:0 0 16px;">${esc(heading)}</h2>
    ${inner}
    <p style="margin-top:24px;">Thank you,<br/><strong>${CLINIC_NAME}</strong></p>
  </div>
`;

// [1.202.0] "Be at the clinic by" stands out above everything else: a booking holds no place in line.
const beThereBlock = (window) => (window.beThereBy ? `
  <p data-be-there-by style="margin:16px 0;padding:12px 14px;border:2px solid #769046;border-radius:8px;font-size:16px;">
    Be at the clinic by <strong style="font-size:18px;">${esc(window.beThereBy)}</strong>
  </p>` : '');

const detailTable = ({ reference, date, window, queueNumber }) => `
  ${beThereBlock(window)}
  <table style="border-collapse:collapse;margin:16px 0;font-size:14px;">
    <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Reference</td>
        <td style="padding:4px 0;"><strong>${esc(reference)}</strong></td></tr>
    <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Date</td>
        <td style="padding:4px 0;"><strong>${esc(readableDate(date))}</strong></td></tr>
    <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Arrival window</td>
        <td style="padding:4px 0;"><strong>${esc(window.label)}</strong></td></tr>
    <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Queue</td>
        <td style="padding:4px 0;">${queueNumber
          ? `<strong>${esc(queueNumber)}</strong>`
          : '<span style="color:#64748b;">Given at the front desk when you arrive, in order of arrival</span>'}</td></tr>
  </table>
  <p style="font-size:14px;margin:0 0 12px;">${esc(window.sentence)}</p>
`;
// A booking has no queue ticket until the patient checks in [1.92.0], so the row says where the
// number comes from rather than disappearing, which read as the email having left it out.

/**
 * Preparation instructions, one per test that has any.
 *
 * Rendered only when at least one test needs something. A "Preparation: none required" block on
 * every booking trains the patient to skip the section, which is precisely the wrong habit for
 * the one time it says do not eat.
 */
const preparationBlock = (tests = []) => {
  const needing = tests.filter((t) => t.preparation && String(t.preparation).trim());
  if (needing.length === 0) return '';

  return `
    <div style="margin:16px 0;padding:12px 14px;border:1px solid #fde68a;background:#fffbeb;border-radius:8px;">
      <p style="margin:0 0 8px;font-weight:bold;color:#92400e;">Before your appointment</p>
      <ul style="margin:0;padding-left:18px;color:#78350f;font-size:14px;">
        ${needing.map((t) => `<li style="margin-bottom:6px;"><strong>${esc(t.test_name || t.name)}</strong> — ${esc(t.preparation)}</li>`).join('')}
      </ul>
    </div>
  `;
};

const testList = (tests = []) => {
  if (!tests.length) return '';
  return `
    <p style="margin:16px 0 4px;font-weight:bold;">Tests booked</p>
    <ul style="margin:0;padding-left:18px;font-size:14px;">
      ${tests.map((t) => `<li>${esc(t.test_name || t.name)}</li>`).join('')}
    </ul>
  `;
};

class AppointmentEmailService {
  /** Sent once, immediately after a booking commits. */
  async sendBookingConfirmation({ to, patientName, reference, date, time, queueNumber, tests }) {
    if (!to) {
      // A walk-in registered at the desk has no account and no address. Not a failure.
      logger.debug('Booking confirmation skipped: no email address on the patient.');
      return { skipped: true };
    }
    const window = await windowText(date, time);

    return sendEmail({
      to,
      subject: `Your appointment on ${readableDate(date)} — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>Your appointment is confirmed. Please keep this email — the reference below is what our
           front desk uses to check you in.</p>
        ${detailTable({ reference, date, window, queueNumber })}
        ${testList(tests)}
        ${preparationBlock(tests)}
        <p style="font-size:14px;">If you need to move this booking to another day or window, you can
           do it from your account.</p>
      `),
    });
  }

  /**
   * Sent when a booking moves — by the patient, or by reception on their behalf.
   *
   * The slots are `from` / `moved` rather than `from` / `to`, because `to` is already the
   * recipient. Naming both `to` is not a style question: destructuring took the second and the
   * address silently became a `{date, time}` object.
   */
  async sendRescheduleNotice({ to, patientName, reference, from, moved, reason, queueNumber }) {
    if (!to) return { skipped: true };
    const [was, window] = await Promise.all([windowText(from.date, from.time), windowText(moved.date, moved.time)]);

    // The reason is said back to the patient. [1.105.0] When reception moved it for them over the
    // phone, this is the only written record of why.
    return sendEmail({
      to,
      subject: `Your appointment has moved to ${readableDate(moved.date)} — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>Your appointment has been rescheduled.</p>
        <p style="font-size:14px;color:#64748b;margin:8px 0;">
          Was: ${esc(readableDate(from.date))}, ${esc(was.label)}
          ${reason ? `<br>Reason: ${esc(reason)}` : ''}
        </p>
        ${detailTable({ reference, date: moved.date, window, queueNumber })}
        <p style="font-size:14px;">Your reference code has <strong>not</strong> changed, so any
           booking pass you already have is still valid.</p>
      `),
    });
  }

  /**
   * Sent the day before. [1.25.0]
   *
   * Worth more here than in most booking systems, because this is where the preparation
   * instruction actually lands: "nothing to eat after 10pm tonight" is useful the evening before
   * and nearly useless at the moment of booking, which may have been three weeks earlier. The
   * clinic has been counting 'No Show' since the beginning with no tool against it; this is the
   * standard one.
   */
  async sendReminder({ to, patientName, reference, date, time, queueNumber, tests }) {
    if (!to) return { skipped: true };
    const window = await windowText(date, time);

    // Names the day rather than saying "tomorrow". The job can be run at any offset, so
    // "tomorrow" would simply be wrong at --days=2 — and it is ambiguous even at one day, since
    // an email sent at 23:50 and read at 00:10 means two different dates to writer and reader.
    return sendEmail({
      to,
      // [1.202.0] The "be there by" time in the subject line too: the one thing a patient must not miss.
      subject: window.beThereBy
        ? `Reminder: be at the clinic by ${window.beThereBy} on ${readableDate(date)}`
        : `Reminder: your appointment on ${readableDate(date)}, ${window.label}`,
      html: shell(`Hello ${patientName},`, `
        <p>This is a reminder of your appointment on
           <strong>${esc(readableDate(date))}</strong>, <strong>${esc(window.label)}</strong>.</p>
        ${detailTable({ reference, date, window, queueNumber })}
        ${preparationBlock(tests)}
        <p style="font-size:14px;">Please bring a valid ID. If you can no longer make it, move the booking
           from your account to another day or window.</p>
      `),
    });
  }

  /**
   * Sent when the clinic closes a day, or shortens it, under a patient's booking. [1.123.0]
   * Their booking still stands, so they are asked to choose a new time rather than told it is
   * cancelled: a paid booking is moved, never written off.
   */
  async sendScheduleChangeNotice({ to, patientName, reference, date, time, closed }) {
    if (!to) return { skipped: true };
    const window = await windowText(date, time);

    return sendEmail({
      to,
      subject: `Please choose a new time for your appointment on ${readableDate(date)}`,
      html: shell(`Hello ${patientName},`, `
        <p>${closed
          ? `The clinic will be <strong>closed on ${esc(readableDate(date))}</strong>.`
          : `The clinic's hours on <strong>${esc(readableDate(date))}</strong> have changed.`}
           Your booking for <strong>${esc(window.label)}</strong> (reference ${esc(reference)})
           needs a new day or window.</p>
        <p>Please choose another date in your patient portal under <strong>Visits</strong>, or
           contact the clinic and we will move it for you. Your booking, and any payment on it,
           stays as it is.</p>
      `),
    });
  }

  /**
   * Sent when an unpaid booking is released because its time is up. [1.131.0] It disappears from
   * the portal, so the patient is told why, and how to book again.
   */
  async sendBookingReleased({ to, patientName, reference, date, time, why }) {
    if (!to) return { skipped: true };
    const window = await windowText(date, time);

    const because = {
      payment_window: 'because it was not paid within its time to pay. Its slot is open to other patients again.',
      // [1.132.0] An HMO booking is kept once its HMO approves it.
      hmo_undecided: 'because your HMO had not approved it by the time it was booked for. Its slot is open to other patients again.',
    }[why] || 'because it was not paid and nobody came on the day.';

    return sendEmail({
      to,
      subject: `Your booking for ${readableDate(date)} has been released`,
      html: shell(`Hello ${patientName},`, `
        <p>Your booking for <strong>${esc(readableDate(date))}</strong>,
           <strong>${esc(window.label)}</strong> (reference ${esc(reference)}) has been released,
           ${because}</p>
        <p style="font-size:14px;">You are welcome to book again from your patient portal whenever
           suits you. A booking is kept once it is paid, or once your HMO approves it.</p>
      `),
    });
  }

  /**
   * The HMO's answer on a booking that was waiting for it. [1.132.0] Payment first: an approved
   * booking is kept as if paid; a refused one is the patient's to pay, within the time given, or
   * its slot is released. The portal has no bell, so this is how the patient hears.
   */
  async sendHmoDecision({ to, patientName, reference, date, time, approved, refusedTests = [], reason = null, payBy = null, atOwnPrice = [] }) {
    if (!to) return { skipped: true };

    const window = await windowText(date, time);
    const when = `<strong>${esc(readableDate(date))}</strong>, <strong>${esc(window.label)}</strong>`;
    const why = reason ? ` The reason given: ${esc(reason)}.` : '';
    const payClock = payBy ? esc(readableTime(new Date(payBy).toTimeString().slice(0, 5))) : null;

    if (approved) {
      return sendEmail({
        to,
        subject: `Your HMO approved your booking for ${readableDate(date)}`,
        html: shell(`Hello ${patientName},`, `
          <p>Your HMO approved your booking for ${when} (reference ${esc(reference)}), so it is
             confirmed. Your QR booking pass is in your patient portal: show it at the front desk,
             with your HMO card.</p>
          ${refusedTests.length ? `<p style="font-size:14px;">Not covered, and paid at the clinic:
             ${esc(refusedTests.join(', '))}.${why}</p>` : ''}
          ${atOwnPrice.length ? `<p style="font-size:14px;">Your HMO covers only part of ${esc(atOwnPrice.join(', '))},
             so the package price no longer applies and each test is charged at its own price. Your
             patient portal shows what is left for you to pay.</p>` : ''}
          <p style="font-size:14px;">${esc(window.sentence)}</p>
        `),
      });
    }

    // [1.146.0] Paying it yourself is one choice; not going ahead is the other, and it was never
    // said. And a decision made at the last minute leaves only minutes: the desk can still help.
    const lapsed = payBy && new Date(payBy) <= new Date();
    return sendEmail({
      to,
      subject: `Your HMO did not approve your booking for ${readableDate(date)}`,
      html: shell(`Hello ${patientName},`, `
        <p>Your HMO did not approve your booking for ${when} (reference ${esc(reference)}).${why}</p>
        ${lapsed
          ? `<p>Its appointment time has come, so the booking has been released. If you are at the
               clinic, the front desk can see you as a walk-in, paid at the counter.</p>`
          : `<p>You can still keep it by paying for it yourself${payClock ? ` by <strong>${payClock}</strong>` : ''},
               from your patient portal. If you reach the clinic before then, you can pay at the counter.</p>
             <p style="font-size:14px;">Not going ahead? You can release the booking from your
               portal, or do nothing: if it is not paid by then, its slot is released.</p>`}
      `),
    });
  }

  /**
   * Their online payment was accepted, so the booking pass now exists.
   *
   * ── Why this is an email and not a notification ────────────────────────────────────────────
   *
   * The patient portal has no notification bell. Writing an in-app notification for a Client
   * would produce a row nobody can ever see — so for a patient, email IS the channel, and the
   * portal card is where they look it up afterwards.
   *
   * That matters more here than for most messages: the patient has paid and is waiting on
   * something the clinic controls. Silence reads as "it did not go through", and the usual next
   * step is paying a second time.
   */
  /** [1.156.0] Says nothing of what the report was: it may not have been theirs. */
  async sendReportWithdrawn({ to, patientName }) {
    if (!to) return { skipped: true };
    return sendEmail({
      to,
      subject: `A report was withdrawn — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>The clinic has withdrawn a report it gave you online while it is being checked. Please do not
           rely on that report, and please delete any copy you were sent.</p>
        <p style="font-size:14px;">If you have a question about this, please contact the clinic.</p>
      `),
    });
  }

  /** [1.155.0] Money going back is never a surprise, and the receipt they hold no longer tells the whole story. */
  async sendRefund({ to, patientName, receiptNumber, amount, tests = [], reason, returnedVia, owesAgain = false }) {
    if (!to) {
      logger.debug('Refund email skipped: no email address on the patient.');
      return { skipped: true };
    }

    return sendEmail({
      to,
      subject: `Refund of ${amount} — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>The clinic is giving back <strong>${esc(amount)}</strong> from receipt <strong>${esc(receiptNumber)}</strong>, by ${esc(returnedVia)}.</p>
        ${tests.length ? `<p>${owesAgain ? 'It was for' : 'For'}: ${tests.map((t) => esc(t)).join(', ')}.</p>` : ''}
        <p>Reason: ${esc(reason)}</p>
        ${owesAgain
          ? '<p>This payment was recorded by mistake, so the visit is unpaid again. The clinic will contact you if anything more is needed.</p>'
          : '<p>Those tests have been cancelled. Anything else on the receipt goes ahead as planned.</p>'}
        <p style="font-size:14px;">If you have a question about this, please contact the clinic.</p>
      `),
    });
  }

  async sendPaymentVerified({ to, patientName, reference, receiptNumber, amount, toReturn = null }) {
    if (!to) {
      logger.debug('Payment verified email skipped: no email address on the patient.');
      return { skipped: true };
    }

    return sendEmail({
      to,
      subject: `Payment received — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>We have checked your payment and your booking is confirmed. Your QR booking pass is now
           in your account — show it at the front desk when you arrive.</p>
        <table style="border-collapse:collapse;margin:16px 0;font-size:14px;">
          <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Booking</td>
              <td style="padding:4px 0;"><strong>${esc(reference || '—')}</strong></td></tr>
          <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Receipt</td>
              <td style="padding:4px 0;"><strong>${esc(receiptNumber || '—')}</strong></td></tr>
          <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Amount</td>
              <td style="padding:4px 0;"><strong>${esc(amount || '')}</strong></td></tr>
        </table>
        ${toReturn ? `<p style="font-size:14px;">You sent more than the bill. The clinic recorded the bill,
           and <strong>${esc(toReturn)}</strong> will be handed back to you at the counter on your
           appointment day.</p>` : ''}
        <p style="font-size:14px;">Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait. The queue number is given at the front desk.</p>
      `),
    });
  }

  /**
   * A payment that arrived short of the bill. [1.175.0] What the cashier confirmed received, what is
   * still to pay, and the account to send it to: the same one, so the two are counted together. Once
   * the patient has sent two transfers, the rest is settled at the clinic.
   */
  async sendPaymentShort({ to, patientName, reference, received, remaining, account = null, atClinic = false }) {
    if (!to) {
      logger.debug('Short payment email skipped: no email address on the patient.');
      return { skipped: true };
    }
    const where = atClinic
      ? `<p style="font-size:14px;">Two transfers have been sent for this booking, so please settle the rest at the
           clinic: the cashier can record a further transfer to the same account for you.</p>`
      : account
        ? `<p style="font-size:14px;">Please send <strong>${esc(remaining)}</strong> to the <strong>same account</strong>
             your first transfer went to, so the two are counted together:</p>
           <table style="border-collapse:collapse;margin:8px 0 16px;font-size:14px;">
             <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Account</td>
                 <td style="padding:4px 0;"><strong>${esc(account.label || '')}</strong></td></tr>
             <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Number</td>
                 <td style="padding:4px 0;"><strong>${esc(account.number || '')}</strong></td></tr>
             ${account.name ? `<tr><td style="padding:4px 16px 4px 0;color:#64748b;">Name</td>
                 <td style="padding:4px 0;"><strong>${esc(account.name)}</strong></td></tr>` : ''}
           </table>
           <p style="font-size:14px;">Then sign in and open the booking to send the screenshot of that transfer.</p>`
        : `<p style="font-size:14px;">The account your first transfer went to is no longer published, so please
             contact the clinic to settle the rest.</p>`;

    return sendEmail({
      to,
      subject: `Part of your payment arrived — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>We checked the payment you sent for your booking
           ${reference ? `<strong>${esc(reference)}</strong>` : ''}. It is less than the bill, so your booking is not
           confirmed yet. It is kept for you while the rest is paid.</p>
        <table style="border-collapse:collapse;margin:16px 0;font-size:14px;">
          <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Received</td>
              <td style="padding:4px 0;"><strong>${esc(received)}</strong></td></tr>
          <tr><td style="padding:4px 16px 4px 0;color:#64748b;">Still to pay</td>
              <td style="padding:4px 0;"><strong>${esc(remaining)}</strong></td></tr>
        </table>
        ${where}
      `),
    });
  }

  /**
   * Their online payment could not be confirmed, and why.
   *
   * The reason is the whole message. A patient told only "rejected" rings the clinic, and whoever
   * answers has to go and look it up — which is the same failure [1.27.0] fixed for HMO refusals.
   * The service refuses to record a rejection without one, so there is always something to say.
   */
  async sendPaymentRejected({ to, patientName, reference, reason, payBy = null, released = false }) {
    if (!to) {
      logger.debug('Payment rejected email skipped: no email address on the patient.');
      return { skipped: true };
    }
    // [1.146.0] What happens next, as it actually will. This promised "your appointment time is
    // still reserved" and "you can settle at the counter" with no limit, after [1.123.0] made the
    // time to pay end, and [1.145.0] made it end at the appointment itself.
    const payClock = payBy ? esc(readableTime(new Date(payBy).toTimeString().slice(0, 5))) : null;
    const next = released
      ? `<p style="font-size:14px;">Your appointment time has passed, so this booking has been
           released. If you did send the money, bring this reference to the clinic: the front desk
           can see you as a walk-in, and the cashier will match your payment to it.</p>`
      : payClock
        ? `<p style="font-size:14px;">You can send the payment again from your account by
             <strong>${payClock}</strong>, your appointment time at the latest. If you reach the
             clinic before then, you can pay at the counter instead. If it is not confirmed by then,
             the booking is released.</p>`
        : `<p style="font-size:14px;">You can send the payment again from your account: sign in
             and open the booking to upload a new confirmation.</p>`;

    return sendEmail({
      to,
      subject: `We could not confirm your payment — ${CLINIC_NAME}`,
      html: shell(`Hello ${patientName},`, `
        <p>We were not able to confirm the payment you sent for your booking
           ${reference ? `<strong>${esc(reference)}</strong>` : ''}, so no payment has been recorded.</p>
        <table style="border-collapse:collapse;margin:16px 0;font-size:14px;">
          <tr><td style="padding:4px 16px 4px 0;color:#64748b;vertical-align:top;">Reason</td>
              <td style="padding:4px 0;"><strong>${esc(reason)}</strong></td></tr>
        </table>
        ${next}
      `),
    });
  }

  // ── Sent by the server on its own, once each [1.148.0] ────────────────────────────────────────
  //
  // services/patientMessageService.js decides who and when. None carries a report, a test name or
  // a finding: the portal holds those behind a sign-in, and an inbox is read by whoever has it open.

  /**
   * The results of a visit are ready to view. A notice, not the report: [1.113.0] still holds,
   * reports are emailed only when the patient asks the clinic.
   */
  async sendResultsReady({ to, accountName, patientName, visitDate, forSelf }) {
    if (!to) return { skipped: true };
    const whose = forSelf ? 'your visit' : `${esc(patientName)}'s visit`;
    return sendEmail({
      to,
      subject: `Results are ready in your patient portal — ${CLINIC_NAME}`,
      html: shell(`Hello ${accountName},`, `
        <p>The results from ${whose} on <strong>${esc(readableDate(visitDate))}</strong> are ready.</p>
        <p>Sign in to your patient portal to view them: <a href="${esc(env.FRONTEND_URL)}">${esc(env.FRONTEND_URL)}</a>,
           then open <strong>Results</strong>.</p>
        <p style="font-size:14px;color:#64748b;">The original report, with the clinic's seal, is kept
           at the clinic for you to collect. We send this email once for each visit.</p>
      `),
    });
  }

  /**
   * A PAID booking nobody came for. Paid is final ([1.155.0]: a missed visit is not one of the two refund cases), so the money is not
   * lost: the booking is moved. The patient was otherwise never told, and the Desk's list of paid
   * bookings nobody came for waited on staff to ring them.
   */
  async sendMissedBooking({ to, patientName, reference, date, time, hasAccount }) {
    if (!to) return { skipped: true };
    const window = await windowText(date, time);
    const how = hasAccount
      ? `<p>Choose a new time in your patient portal: <a href="${esc(env.FRONTEND_URL)}">${esc(env.FRONTEND_URL)}</a>,
           then <strong>Visits</strong> and <strong>Reschedule</strong>.</p>`
      : `<p>To choose a new time, call the clinic on <strong>${esc(env.CLINIC_PHONE)}</strong> or ask at the front desk.</p>`;
    return sendEmail({
      to,
      subject: `You missed your appointment on ${readableDate(date)}`,
      html: shell(`Hello ${patientName},`, `
        <p>We did not see you at your appointment on <strong>${esc(readableDate(date))}</strong>,
           <strong>${esc(window.label)}</strong> (reference <strong>${esc(reference)}</strong>).</p>
        <p><strong>Your payment still stands</strong>: nothing is lost, and the booking only needs a new time.</p>
        ${how}
      `),
    });
  }

  /** "How was your visit?": the clinic's paper feedback form, in the portal. [1.112.0] */
  async sendFeedbackInvite({ to, accountName, patientName, visitDate, forSelf }) {
    if (!to) return { skipped: true };
    const whose = forSelf ? 'your visit' : `${esc(patientName)}'s visit`;
    return sendEmail({
      to,
      subject: `How was your visit? — ${CLINIC_NAME}`,
      html: shell(`Hello ${accountName},`, `
        <p>Thank you for ${whose} on <strong>${esc(readableDate(visitDate))}</strong>. Would you tell
           us how it went? A few short questions, in Cebuano, Tagalog or English: it takes a minute.</p>
        <p>Sign in to your patient portal, <a href="${esc(env.FRONTEND_URL)}">${esc(env.FRONTEND_URL)}</a>,
           and choose <strong>Rate visit</strong> on Home. You can choose not to show your name.</p>
        <p style="font-size:14px;color:#64748b;">We ask once for each visit.</p>
      `),
    });
  }
}

module.exports = new AppointmentEmailService();

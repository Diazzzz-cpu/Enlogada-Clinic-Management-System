import React from 'react';
import { printElement } from '../lib/printArea';
import { QRCodeSVG } from 'qrcode.react';
import { Button } from './ui/button';
import { Printer, CheckCircle2, Wallet, ShieldCheck } from 'lucide-react';
import AppointmentTime from './ui/appointment-time';
import { formatCurrency } from '../lib/currency';
import { formatTime12 } from '../lib/date';
import DataBadge from './ui/data-badge';
import PayBookingPanel from './portal/PayBookingPanel';
import { resultsReadySentence } from '../lib/duration';
import { laboratoryFirst, LAB_FIRST_SENTENCE } from '../lib/visitAdvice';

/**
 * What the patient sees the moment a booking succeeds.
 *
 * ── The QR is a receipt, not a booking confirmation ─────────────────────────────────────────
 *
 * This screen used to render the scannable pass unconditionally, which quietly contradicted the
 * rule everywhere else in the app: `AppointmentsTab` issues the pass only when `is_paid`, and
 * `appointmentRepository.findByPatientUserId` documents why. A booking is NEVER paid at the
 * instant it is created — payment happens afterwards — so this screen was the one place that
 * handed out a pass for money the clinic had not received.
 *
 * The damage was not that reception would honour it. It is that the patient reasonably stops
 * here: they have a QR, the screen says "present this at the front desk", and nothing on it
 * mentions paying. They arrive expecting to walk in.
 *
 * So the pass appears only when there is nothing left to settle. Otherwise the reference is
 * printed as TEXT — the counter path never depended on the QR — and the screen says what is
 * owed and where to pay it.
 */
const BookingConfirmation = ({
  visitId = null,
  referenceCode,
  queueNumber,
  patientName,
  scheduledDate,
  scheduledTime,
  windowEnd = null,
  // [1.202.0] When to be there, from the availability window the booking took.
  beThereBy = null,
  arrivalSentence = null,
  amountDue = 0,
  tests = [],
  heldUntil = null,
  isHmo = false,
  onClose,
  // [1.151.0] The page behind this dialog holds its own copy of the booking, and went on saying "Pay
  // by 1:49 AM" and offering Release after the proof had gone in from here.
  onPaymentChanged,
}) => {
  // Set once proof has been uploaded from this screen. The panel switches itself to "sent for
  // checking", but the Status field further down would still read "Awaiting payment" — and to a
  // patient who has just paid, that reads as "it did not go through". [1.49.0] records where that
  // ends: the next step is paying twice.
  const [proofSent, setProofSent] = React.useState(false);

  const owed = Number(amountDue) || 0;
  // An HMO booking is not the patient's to settle — the claim decides what, if anything, they
  // owe — so it gets its own message rather than a demand for money that may never be due.
  const awaitingPayment = !isHmo && owed > 0;
  const showPass = !awaitingPayment && !isHmo;

  return (
    <div className="space-y-5">
      {awaitingPayment ? (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
          <Wallet className="mt-0.5 h-5 w-5 flex-shrink-0" aria-hidden="true" />
          <span className="text-sm font-bold">
            Slot reserved — pay {formatCurrency(owed)} to get your pass
            {/* Payment first [1.123.0]: the slot is kept only until then. */}
            {heldUntil && (
              <span className="block text-fine font-semibold">
                Pay by {formatTime12(new Date(heldUntil).toTimeString().slice(0, 5))} to keep this slot.
              </span>
            )}
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-emerald-700">
          <CheckCircle2 className="h-5 w-5 flex-shrink-0" aria-hidden="true" />
          <span className="text-sm font-bold">Your appointment is booked.</span>
        </div>
      )}

      <div className="print-area space-y-4 rounded-2xl border border-line bg-surface p-5 text-center max-sm:rounded-none max-sm:border-0 max-sm:p-0">
        <div className="space-y-0.5">
          <h3 className="m-0 text-sm font-extrabold uppercase tracking-wide text-slate-900">
            Enlogada Ultrasound &amp; Diagnostic Clinic
          </h3>
          <p className="m-0 text-xs text-gray-500">Appointment Confirmation</p>
        </div>

        {showPass ? (
          <>
            <div className="flex justify-center py-2">
              <div
                data-testid="booking-pass-qr"
                className="inline-block rounded-xl border border-gray-200 bg-surface p-3"
              >
                <QRCodeSVG value={referenceCode} size={144} />
              </div>
            </div>
            <p className="m-0 text-fine text-gray-400">
              Present this code at the front desk, or let reception scan it on arrival.
            </p>
          </>
        ) : (
          /* Deliberately NOT a greyed-out or blurred QR. A pass that looks present but disabled
             reads as a loading failure, and a patient will keep waiting for it to resolve. There
             is simply no pass yet, and the screen says what produces one. */
          <div
            data-testid={isHmo ? 'booking-hmo-review' : 'booking-awaiting-payment'}
            className="space-y-2 rounded-xl border border-line bg-slate-50 px-4 py-4 text-left"
          >
            <p className="m-0 flex items-center gap-1.5 text-note font-bold text-slate-900">
              {isHmo ? (
                <ShieldCheck className="h-4 w-4 flex-shrink-0 text-azure-600" aria-hidden="true" />
              ) : (
                <Wallet className="h-4 w-4 flex-shrink-0 text-amber-600" aria-hidden="true" />
              )}
              {isHmo ? 'Your HMO claim is being reviewed' : 'Your pass appears once payment is confirmed'}
            </p>
            <p className="m-0 text-fine leading-relaxed text-slate-600">
              {isHmo ? (
                <>
                  The clinic checks your coverage before your visit. Your slot is kept until your
                  appointment time while your HMO decides, and we email you their answer. Bring your
                  HMO card and the reference below to the front desk.
                </>
              ) : (
                <>
                  Pay {formatCurrency(owed)} below and upload your confirmation — a cashier checks
                  it and your scannable pass appears. You can also do this later from{' '}
                  <strong>Visits</strong>
                  {/* [1.151.0] Only when nothing is timing it. This said "or pay at the counter on
                      the day" right under "Pay by 1:49 AM to keep this slot", and a patient who
                      took it at its word arrived to find the booking gone. */}
                  {heldUntil ? ', before the time above.' : ', or pay at the counter on the day.'}
                </>
              )}
            </p>
          </div>
        )}

        {/* Paying happens HERE, not one screen away. The patient is most willing to settle in the
            seconds after booking, and an unpaid booking only HOLDS its slot [1.35.0] — so the walk
            to another tab is a slot nobody can use and a patient nothing chases, the portal having
            no notification bell [1.49.0].

            `no-print`: a QR to scan and a file picker are meaningless on paper. The sentence above
            stays printable, so a printed confirmation still says where to pay. */}
        {awaitingPayment && visitId && (
          <div className="no-print max-sm:text-left">
            <PayBookingPanel
              visitId={visitId}
              amountDue={owed}
              tests={tests}
              onSettled={() => { setProofSent(true); onPaymentChanged?.(); }}
              onRefused={onPaymentChanged}
            />
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 border-t border-line pt-3 max-sm:grid-cols-1">
          <div className="space-y-0.5">
            <span className="field-label">Reference Code</span>
            <DataBadge variant="reference" label="Reference code" copyable>{referenceCode}</DataBadge>
          </div>
          <div className="space-y-0.5">
            <span className="field-label">Queue Ticket</span>
            {/* A booking gets its ticket when the patient checks in at the desk. [1.92.0] */}
            {queueNumber ? (
              <span className="text-lg font-extrabold text-brand-600">{queueNumber}</span>
            ) : (
              <span className="block text-fine text-ink-soft">Given at the desk when you check in</span>
            )}
          </div>
        </div>

        {awaitingPayment && (
          <div className="grid grid-cols-2 gap-3 border-t border-line pt-3">
            <div className="space-y-0.5">
              <span className="field-label">Amount Due</span>
              <span className="text-lg font-extrabold tabular-nums text-slate-900">
                {formatCurrency(owed)}
              </span>
            </div>
            <div className="space-y-0.5">
              <span className="field-label">Status</span>
              <span className="text-sm font-extrabold text-amber-700">
                {proofSent ? 'Payment sent for checking' : 'Awaiting payment'}
              </span>
            </div>
          </div>
        )}

        {(patientName || scheduledDate) && (
          <div className="space-y-0.5 border-t border-line pt-3 text-xs text-gray-500">
            {patientName && <p className="m-0 font-semibold">{patientName}</p>}
            {scheduledDate && (
              <div className="m-0 space-y-1">
                <p className="m-0 font-semibold text-ink">{scheduledDate}</p>
                {/* Two named times, not one. [1.63.0] This said "at 9:00 AM" and a patient read
                    that as when to turn up — so they arrived at 9:00, queued to check in, and
                    their 9:00 slot started late through nobody's fault. */}
                <AppointmentTime scheduledTime={scheduledTime} windowEnd={windowEnd} beThereBy={beThereBy} arrivalSentence={arrivalSentence} />
                {/* [1.202.0] From the visit's LONGEST result time: "usually", "about", never a promise. */}
                {resultsReadySentence(tests) && (
                  <p data-testid="results-ready-note" className="m-0 text-fine text-ink-soft">{resultsReadySentence(tests)}</p>
                )}
                {laboratoryFirst(tests) && (
                  <p data-testid="lab-first" className="m-0 text-fine font-semibold text-ink">{LAB_FIRST_SENTENCE}</p>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex justify-end space-x-2">
        <Button
          type="button"
          variant="outline"
          onClick={() => printElement()}
          className="flex items-center space-x-1.5 text-xs font-bold"
        >
          <Printer className="h-3.5 w-3.5" />
          <span>Print</span>
        </Button>
        <Button type="button" onClick={onClose} className="text-xs font-bold">
          Done
        </Button>
      </div>
    </div>
  );
};

export default BookingConfirmation;

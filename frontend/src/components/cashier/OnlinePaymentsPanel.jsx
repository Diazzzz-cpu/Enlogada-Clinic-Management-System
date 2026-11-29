import React, { useState } from 'react';
import LoadingState from '../ui/loading-state';
import { AlertTriangle, Banknote, Check, ChevronDown, Clock, Eye, History, Scale, ShieldAlert, Undo2, Wallet, X } from 'lucide-react';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Input } from '../ui/input';
import { ConfirmDialog } from '../ui/confirm-dialog';
import ProofReviewDialog from './ProofReviewDialog';
import AttachedFile from '../AttachedFile';
import DataBadge from '../ui/data-badge';
import { Textarea } from '../ui/textarea';
import { Checkbox } from '../ui/checkbox';
import EmptyState from '../ui/empty-state';
import { formatCurrency } from '../../lib/currency';
import {
  reviewConcerns, appointmentUrgency, URGENT_MINUTES, decisionFor, prefillAmounts, transfersToDecide, toPesos,
  amountFlags, groupByPatient,
} from '../../lib/paymentReview';
import { formatAppointmentDate, formatTime12 } from '../../lib/date';
import { bookingWindowLabel } from '../../lib/arrivalWindows';

/**
 * Online payments waiting for a cashier to look at the screenshot. [1.48.0]
 *
 * ── The two numbers ─────────────────────────────────────────────────────────────────────────
 *
 * Approving bills the visit's REAL total, never what the screenshot shows. [1.175.0] The cashier
 * states the amount each screenshot shows, and that decides the outcome: less than the bill is
 * SHORT (the patient is told the rest, to the same account, and the booking is kept), the bill is a
 * receipt, more is a receipt for the bill and the difference handed back at the counter.
 *
 * Below the queue: visits that owe a balance after a short payment (Balance owed), and receipts that
 * took more than the bill, still to hand back (To return).
 */

/** When the booking behind a payment starts, as the cashier reads it. [1.146.0] */
const appointmentLabel = (s) => (s.scheduled_date
  ? `${formatAppointmentDate(s.scheduled_date)}, ${bookingWindowLabel(s)}`
  : '');

/** "25 min" / "1 h 10 min": how long until the appointment. */
const minutesLabel = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** [1.175.0] What the transfers on a queue row claim in all, against the bill, with no one's figure yet confirmed. */
const claimedTotal = (s) => {
  const { confirmed, undecided } = transfersToDecide(s);
  return [...confirmed, ...undecided].reduce((sum, t) => sum + Number(t.amount_claimed || 0), 0);
};

export default function OnlinePaymentsPanel({ review }) {
  // The whole submission, not just its id. [1.63.0] The review dialog shows the claim BESIDE the
  // evidence — reference, both amounts, the duplicate warning — so it needs the row, and passing
  // an id would mean re-finding it or fetching it again.
  const [reviewing, setReviewing] = useState(null);
  // [1.175.0] Which patients' dropdowns are open.
  const [openGroups, setOpenGroups] = useState(() => new Set());
  const toggleGroup = (key) => setOpenGroups((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  // [1.146.0] A booking's time to pay ends at its appointment, so these are checked first. The
  // server already lists them soonest first; this counts them and says why.
  const urgent = review.submissions.filter((s) => ['soon', 'passed'].includes(appointmentUrgency(s).state));
  const toReturnFor = (paymentId) => review.toReturn.find((r) => r.payment_id === paymentId)?.to_return || null;

  /** One waiting payment: its claim against the bill, its appointment, and the three decisions. */
  const renderRow = (s, { nested = false } = {}) => {
            const due = Number(s.amount_due) || 0;
            const claimed = claimedTotal(s);
            const several = (s.transfers || []).length > 1;
            const mismatch = decisionFor(s, prefillAmounts(s)).outcome !== 'exact';
            const busy = review.acting === s.id;
            const urgency = appointmentUrgency(s);

            return (
              <li key={s.id} data-testid="queue-row" data-nested={nested || undefined} className="p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="m-0 font-semibold text-slate-900">
                      {s.first_name} {s.last_name}
                    </p>
                    <p className="m-0 text-fine text-slate-500">
                      {s.method_label || s.method_kind || 'Online'} · ref{' '}
                      <DataBadge variant="reference" label="Payment reference">{s.reference_number}</DataBadge>
                      {/* Flagged on the ROW, not only inside the dialog: a cashier working a
                          queue should see which one needs a second look before choosing which
                          to open. */}
                      {Number(s.duplicate_count) > 0 && (
                        <span className="ml-1.5 inline-flex items-center gap-1 rounded-md bg-rose-50 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-rose-800 ring-1 ring-inset ring-rose-300">
                          <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                          Reference reused
                        </span>
                      )}
                      {/* [1.175.0] What is unusual about the amounts, on the row: a top-up (decided with
                          the transfer before it), or one proof under or over the bill. */}
                      {amountFlags(s).map((f) => (
                        <span
                          key={f.key}
                          data-testid={f.key === 'transfers' ? 'proof-transfers' : `proof-${f.key}`}
                          className={`ml-1.5 inline-flex items-center rounded-md px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide ring-1 ring-inset ${
                            f.tone === 'over' ? 'bg-amber-50 text-amber-800 ring-amber-300' : 'bg-azure-50 text-azure-800 ring-azure-200'
                          }`}
                        >
                          {f.label}
                        </span>
                      ))}
                      {s.appointment_reference ? ` · ${s.appointment_reference}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-shrink-0 items-center gap-4 text-right max-sm:min-w-0 max-sm:flex-shrink max-sm:flex-wrap">
                    <span>
                      <span className="block text-micro font-semibold uppercase tracking-[0.1em] text-slate-400">
                        {several ? 'Transfers say' : 'Patient says'}
                      </span>
                      <span className={`block font-bold tabular-nums ${mismatch ? 'text-rose-600' : 'text-slate-900'}`}>
                        {formatCurrency(claimed)}
                      </span>
                    </span>
                    <span>
                      <span className="block text-micro font-semibold uppercase tracking-[0.1em] text-slate-400">
                        Visit owes
                      </span>
                      <span className="block font-bold tabular-nums text-slate-900">
                        {formatCurrency(due)}
                      </span>
                    </span>
                  </div>
                </div>

                {/* When the appointment starts. [1.146.0] */}
                {urgency.state !== 'none' && (
                  <p
                    data-testid="proof-appointment"
                    data-urgency={urgency.state}
                    className={`m-0 mt-2 flex items-start gap-1.5 text-fine font-semibold ${
                      urgency.state === 'passed' ? 'text-rose-700' : urgency.state === 'soon' ? 'text-amber-800' : 'text-slate-500'
                    }`}
                  >
                    <Clock className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                    <span>
                      Appointment {appointmentLabel(s)}
                      {urgency.state === 'soon' && ` · ${minutesLabel(urgency.minutes)} left to confirm it`}
                      {urgency.state === 'passed' && ' · its time has passed: turning this down releases the booking'}
                    </span>
                  </p>
                )}

                {/* Said in words, not left as two numbers to compare. */}
                {mismatch && (
                  <p className="m-0 mt-2 flex items-start gap-1.5 rounded-lg bg-rose-50 px-2.5 py-1.5 text-fine font-semibold text-rose-800 ring-1 ring-inset ring-rose-200">
                    <AlertTriangle className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                    <span>
                      These do not match. Check the amount on the screenshot: less than {formatCurrency(due)} is marked
                      short; more is recorded as the bill and the rest handed back.
                    </span>
                  </p>
                )}

                <div className="mt-3 flex flex-wrap gap-2">
                  {/* Opens the evidence and the claim TOGETHER. Never disabled: without a
                      proof there is still a reference and two amounts to weigh. */}
                  <Button variant="outline" size="sm" onClick={() => setReviewing(s)}>
                    <Eye className="h-3.5 w-3.5" />
                    Review
                  </Button>
                  {/* Asks. This used to POST on the click — the one irreversible action on
                      the panel, in the middle of three identical buttons repeated down a
                      stacked list. The amounts typed there decide Verify or Short. */}
                  <Button size="sm" loading={busy} onClick={() => review.askVerify(s)}>
                    <Check className="h-3.5 w-3.5" />
                    Verify &amp; issue receipt
                  </Button>
                  <Button variant="outline" size="sm" disabled={busy} onClick={() => review.askReject(s)}>
                    <X className="h-3.5 w-3.5" />
                    Reject
                  </Button>
                </div>
              </li>
            );
  };

  /**
   * [1.175.0] A patient with more than one payment waiting: one row that opens to list them. Says
   * how many, when the earliest appointment is, and whether any is due within the hour, so a
   * closed dropdown hides nothing urgent.
   */
  const renderGroup = (group) => {
    const isOpen = openGroups.has(group.key);
    const first = group.rows[0];
    const urgentHere = group.rows.filter((r) => ['soon', 'passed'].includes(appointmentUrgency(r).state)).length;
    const flagged = group.rows.filter((r) => amountFlags(r).length > 0).length;
    const panelId = `queue-${group.key}`;
    return (
      <li key={group.key} data-testid="patient-group" data-patient={group.name}>
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={() => toggleGroup(group.key)}
          className="flex w-full cursor-pointer items-start gap-3 border-0 bg-transparent p-4 text-left hover:bg-sunken"
        >
          <ChevronDown className={`mt-0.5 h-4 w-4 flex-shrink-0 text-slate-500 transition-transform ${isOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold text-slate-900">{group.name}</span>
            <span className="block text-fine text-slate-500">
              {group.rows.length} payments to verify
              {first.scheduled_date ? ` · earliest appointment ${appointmentLabel(first)}` : ''}
            </span>
            {(urgentHere > 0 || flagged > 0) && (
              <span className="mt-1 flex flex-wrap gap-1.5">
                {urgentHere > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-amber-800 ring-1 ring-inset ring-amber-300">
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    {urgentHere} within the hour or past
                  </span>
                )}
                {flagged > 0 && (
                  <span className="inline-flex items-center rounded-md bg-azure-50 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-azure-800 ring-1 ring-inset ring-azure-200">
                    {flagged} with an amount to check
                  </span>
                )}
              </span>
            )}
          </span>
          <span className="flex-shrink-0 rounded-md bg-amber-100 px-2 py-1 text-fine font-semibold text-amber-800">{group.rows.length}</span>
        </button>
        {isOpen && (
          <ul id={panelId} className="m-0 list-none divide-y divide-line border-t border-line bg-sunken/40 p-0 pl-4">
            {group.rows.map((r) => renderRow(r, { nested: true }))}
          </ul>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-5">
      <Panel className="overflow-hidden">
        <PanelHeader
          title="Online Payments to Verify"
          description="Patients who paid into the clinic's account and are waiting for their booking pass"
          icon={Wallet}
          actions={
            review.submissions.length > 0 ? (
              <span className="rounded-md bg-amber-100 px-2 py-1 text-fine font-semibold text-amber-800">
                {review.submissions.length} waiting
              </span>
            ) : null
          }
        />
        <PanelBody flush>
          {review.error ? (
            <EmptyState
              tone="error"
              compact
              title="Could not load the payment queue"
              description={review.error}
              action={<Button variant="outline" size="sm" onClick={review.reload}>Try again</Button>}
            />
          ) : review.loading ? (
            <LoadingState label="Loading payments to check…" />
          ) : review.submissions.length === 0 ? (
            <EmptyState
              compact
              title="Nothing waiting"
              description="Payments patients make online appear here for checking. The list refreshes on its own."
            />
          ) : (
            <>
            {urgent.length > 0 && (
              <p role="alert" data-testid="proofs-urgent" className="m-0 flex items-start gap-1.5 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-fine font-semibold text-amber-900">
                <Clock className="mt-px h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                <span>
                  {urgent.length === 1 ? '1 payment is' : `${urgent.length} payments are`} for an appointment
                  within {URGENT_MINUTES} minutes or already past. Check {urgent.length === 1 ? 'it' : 'these'} first:
                  a booking's time to pay ends when its appointment starts.
                </span>
              </p>
            )}
            <ul className="m-0 list-none divide-y divide-line p-0">
              {/* [1.175.0] One patient's payments under one row, opened as a dropdown; the patient with
                  the earliest appointment first, and their payments earliest first inside. */}
              {groupByPatient(review.submissions).map((group) => (group.rows.length === 1
                ? renderRow(group.rows[0])
                : renderGroup(group)))}
            </ul>
            </>
          )}
        </PanelBody>
      </Panel>

      {/* [1.175.0] Part paid and confirmed, the rest owed: kept, never removed, until it is paid.
          A further transfer made at the counter is recorded here, then verified above. */}
      {review.balanceOwed.length > 0 && (
        <Panel className="overflow-hidden" data-testid="balance-owed">
          <PanelHeader
            title="Balance owed"
            description="Part paid online and confirmed. The rest goes to the same account; the receipt is issued once it is paid"
            icon={Scale}
          />
          <PanelBody flush>
            <ul className="m-0 list-none divide-y divide-line p-0">
              {review.balanceOwed.map((b) => (
                <li key={b.patient_visit_id} data-testid="balance-owed-row" className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <span className="min-w-0">
                    <span className="block text-note font-semibold text-slate-800">{b.first_name} {b.last_name}</span>
                    <span className="block text-fine text-slate-500">
                      {b.appointment_reference ? `${b.appointment_reference} · ${appointmentLabel(b)}` : 'Walk-in'}
                      {b.time_passed && <span className="font-semibold text-rose-700"> · time passed: moved once paid</span>}
                    </span>
                    <span className="block text-fine text-slate-600">
                      {formatCurrency(b.received)} received of {formatCurrency(b.amount_due)} ·{' '}
                      <strong className="text-ink">{formatCurrency(b.remaining)} owed</strong> · {b.transfers} transfer{b.transfers === 1 ? '' : 's'}
                      {b.topup_waiting && ' · a further transfer is waiting above'}
                    </span>
                  </span>
                  <span className="flex flex-wrap gap-2">
                    {!b.topup_waiting && (
                      <Button size="sm" variant="outline" onClick={() => review.askRecord(b)}>
                        <Banknote className="h-3.5 w-3.5" />
                        Record a transfer
                      </Button>
                    )}
                    {b.undoable_id && (
                      <Button size="sm" variant="ghost" onClick={() => review.askUndo(b)}>
                        <Undo2 className="h-3.5 w-3.5" />
                        Undo short
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>
      )}

      {/* [1.175.0] Paid more than the bill: the receipt records the bill, and the rest is handed back. */}
      {review.toReturn.length > 0 && (
        <Panel className="overflow-hidden" data-testid="to-return">
          <PanelHeader
            title="To return"
            description="Overpaid online. Hand the difference back in cash, then mark it returned"
            icon={Undo2}
          />
          <PanelBody flush>
            <ul className="m-0 list-none divide-y divide-line p-0">
              {review.toReturn.map((r) => (
                <li key={r.payment_id} data-testid="to-return-row" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0">
                    <span className="block text-note font-semibold text-slate-800">
                      {r.first_name} {r.last_name}
                      {r.appointment_today && (
                        <span className="ml-1.5 rounded-md bg-amber-100 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-amber-800">Today</span>
                      )}
                    </span>
                    <span className="block text-fine text-slate-500">
                      Receipt <span className="font-mono">{r.receipt_number}</span>
                      {r.scheduled_date ? ` · ${appointmentLabel(r)}` : ''}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2.5">
                    <strong className="tabular-nums text-ink">{formatCurrency(r.to_return)}</strong>
                    <Button size="sm" onClick={() => review.askReturn(r)}>
                      <Check className="h-3.5 w-3.5" />
                      Mark returned
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>
      )}

      {/* What was decided, and by whom. The receipt lives in Transaction History; the evidence for
          it lives here. */}
      {review.reviewed.length > 0 && (
        <Panel className="overflow-hidden">
          <PanelHeader
            title="Recently Reviewed"
            description="The last decisions made here, with the proof still attached"
            icon={History}
          />
          <PanelBody flush>
            <ul className="m-0 list-none divide-y divide-line p-0">
              {review.reviewed.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <span className="min-w-0">
                    <span className="block text-note font-semibold text-slate-800">
                      {s.first_name} {s.last_name}
                    </span>
                    <span className="block text-fine text-slate-500">
                      ref <span className="font-mono">{s.reference_number}</span>
                      {/* [1.175.0] Once reviewed, the amount is the one the cashier confirmed. */}
                      {s.status !== 'Rejected' && ` · ${formatCurrency(s.amount_claimed)}`}
                      {s.reviewed_by_first_name ? ` · by ${s.reviewed_by_first_name} ${s.reviewed_by_last_name}` : ''}
                    </span>
                    {s.review_note && (
                      <span className="mt-0.5 block text-fine italic leading-relaxed text-slate-500">
                        “{s.review_note}”
                      </span>
                    )}
                  </span>
                  <span className="flex flex-shrink-0 items-center gap-2.5 max-sm:min-w-0 max-sm:flex-shrink max-sm:flex-wrap">
                    {s.receipt_number && (
                      <span className="font-mono text-fine text-slate-500">{s.receipt_number}</span>
                    )}
                    <Badge variant={s.status === 'Verified' ? 'default' : 'secondary'}>
                      {s.status}
                    </Badge>
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!s.has_proof}
                      onClick={() => setReviewing(s)}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Proof
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>
      )}

      {/* Decisions only on a Pending row. "Recently Reviewed" opens the same dialog, and offering
          Verify or Reject on one already settled is a button whose only possible answer is the
          server's "already verified". */}
      {reviewing && (
        <ProofReviewDialog
          submission={reviewing}
          onClose={() => setReviewing(null)}
          onVerify={reviewing.status === 'Pending' ? (sub) => { setReviewing(null); review.askVerify(sub); } : undefined}
          onReject={reviewing.status === 'Pending' ? (sub) => { setReviewing(null); review.askReject(sub); } : undefined}
          busy={review.acting === reviewing.id}
          toReturn={reviewing.status === 'Verified' ? toReturnFor(reviewing.payment_id) : null}
        />
      )}

      {/* ── Asking before the money moves ──────────────────────────────────────────────────
          The cashier states what each screenshot shows; the figures then say which decision this
          is, and the confirmation restates what will ACTUALLY be recorded. [1.175.0] Less than the
          bill offers Short, never Verify; more needs the hand-back ticked. */}
      {review.verifying && (() => {
        const v = review.verifying;
        const { duplicates } = reviewConcerns(v);
        const { confirmed, undecided } = transfersToDecide(v);
        const decision = decisionFor(v, review.amounts);
        const short = decision.outcome === 'short';
        const over = decision.outcome === 'over';
        const name = `${v.first_name} ${v.last_name}`;
        const due = Number(v.amount_due) || 0;

        return (
          <ConfirmDialog
            open
            onOpenChange={(open) => { if (!open) review.dismissVerify(); }}
            title={short ? 'Mark this payment short?' : 'Record this payment?'}
            description={`${name} · reference ${v.reference_number}`}
            confirmLabel={short ? 'Mark short' : 'Record payment'}
            onConfirm={review.confirmVerify}
            loading={!!review.acting}
            confirmDisabled={
              decision.outcome === 'invalid'
              || (duplicates > 0 && !review.verifyAck)
              || (over && !review.overAck)
              || (!short && v.discount_declared && !review.discountChecked)
            }
          >
            {/* The amount on each screenshot, typed by the cashier. Pre-filled with what was claimed. */}
            <div data-testid="decide-amounts" className="space-y-2 rounded-lg border border-line p-2.5">
              {confirmed.map((t) => (
                <p key={t.id} className="m-0 flex items-center justify-between gap-3 text-fine text-ink-muted">
                  <span>Ref <span className="font-mono">{t.reference_number}</span>, confirmed earlier</span>
                  <strong className="tabular-nums text-ink">{formatCurrency(t.amount_claimed)}</strong>
                </p>
              ))}
              {undecided.map((t) => (
                <label key={t.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-fine text-ink">
                  <span>Amount on the screenshot for ref <span className="font-mono">{t.reference_number}</span></span>
                  <Input
                    type="number"
                    inputMode="decimal"
                    min="0.01"
                    step="0.01"
                    aria-label={`Amount for reference ${t.reference_number}`}
                    value={review.amounts[t.id] ?? ''}
                    onChange={(e) => review.setAmount(t.id, e.target.value)}
                    className="h-9 w-32 text-right tabular-nums"
                  />
                </label>
              ))}
              <p className="m-0 flex items-center justify-between gap-3 border-t border-line pt-2 text-fine">
                <span className="font-semibold text-ink">Total, against the bill</span>
                <span className="tabular-nums">
                  <strong className="text-ink">{decision.outcome === 'invalid' ? '—' : formatCurrency(toPesos(decision.totalCentavos))}</strong>
                  {' '}of {formatCurrency(due)}
                </span>
              </p>
            </div>

            {short ? (
              <div data-testid="decide-short" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-fine leading-relaxed text-amber-900">
                Less than the bill, so it cannot be verified. Marking it short records{' '}
                <strong>{formatCurrency(toPesos(decision.totalCentavos))}</strong> received and{' '}
                <strong>{formatCurrency(toPesos(decision.shortCentavos))}</strong> still owed. The patient is emailed what to
                send and where; the booking is kept, and nothing can be added or taken off its bill until it is paid.
              </div>
            ) : (
              <div className="rounded-lg border border-line bg-sunken p-3">
                <p className="m-0 text-fine leading-relaxed text-ink-muted">
                  This records{' '}
                  <strong className="font-bold tabular-nums text-ink">{formatCurrency(due)}</strong>{' '}
                  as received, issues a receipt and releases the visit. A receipt is final: only the
                  SuperAdmin can reverse one, and only if the clinic cannot do the test or it was a mistake.
                </p>
              </div>
            )}

            {over && (
              <label data-testid="decide-over" className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-fine leading-relaxed text-amber-900">
                <Checkbox className="mt-0.5" checked={review.overAck} onChange={(e) => review.setOverAck(e.target.checked)} />
                <span>
                  The patient sent more than the bill. <strong>{formatCurrency(due)}</strong> is recorded, and I will hand back{' '}
                  <strong>{formatCurrency(toPesos(decision.overCentavos))}</strong> in cash at the counter.
                </span>
              </label>
            )}

            {duplicates > 0 && (
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-2.5">
                <Checkbox className="mt-0.5" checked={review.verifyAck} onChange={(e) => review.setVerifyAck(e.target.checked)} />
                <span className="text-fine leading-relaxed text-rose-900">
                  This reference already appears on {duplicates} other {duplicates === 1 ? 'record' : 'records'}. I have
                  checked it is not the same transfer being counted twice.
                </span>
              </label>
            )}

            {/* [1.146.0] A Senior Citizen / PWD discount the patient declared with the booking. The
                bill above is already discounted; this is where the ID behind it is checked, and the
                cashier who ticks is recorded as the one who granted it. */}
            {!short && v.discount_declared && (
              <div data-testid="declared-discount" className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-fine text-amber-900">
                <p className="m-0">
                  <strong>{v.discount_name} discount declared</strong>, ID{' '}
                  <span className="font-mono">{v.discount_id_number}</span>. Check the photo against the
                  patient&apos;s name. If the ID is not valid, reject the payment and remove the discount instead.
                </p>
                <AttachedFile
                  url={`/visits/${v.patient_visit_id}/discount-id`}
                  hasFile
                  noun="ID photo"
                  imageAlt="The ID photo the patient sent with the booking"
                  frameTitle="The ID photo the patient sent with the booking"
                  missing=""
                />
                <label className="flex cursor-pointer items-start gap-2 font-medium">
                  <Checkbox
                    className="mt-0.5"
                    checked={review.discountChecked}
                    onChange={(e) => review.setDiscountChecked(e.target.checked)}
                  />
                  <span>I have checked the ID photo, and it matches the patient.</span>
                </label>
              </div>
            )}
          </ConfirmDialog>
        );
      })()}

      <ConfirmDialog
        open={!!review.rejecting}
        onOpenChange={(open) => { if (!open) review.dismissReject(); }}
        title="Reject this payment"
        description={review.rejecting && (() => {
          // [1.146.0] What turning it down will actually do, as the time to pay ends at the
          // appointment: it used to promise "can submit again" whatever the clock said.
          const r = review.rejecting;
          const name = `${r.first_name} ${r.last_name}`;
          const urgency = appointmentUrgency(r);
          // [1.175.0] Part already paid and confirmed: the booking is kept whatever the clock says.
          if (Number(r.amount_received) > 0) {
            return `${name} is shown your reason. ${formatCurrency(r.amount_received)} is already confirmed, so the booking is kept and they still owe ${formatCurrency(r.amount_remaining)}.`;
          }
          if (urgency.state === 'passed') {
            return `The appointment (${appointmentLabel(r)}) has passed, so turning this down releases ${name}'s booking. If the money did reach the clinic, take it at the till when they come, as a walk-in, with reference ${r.reference_number}.`;
          }
          if (urgency.state !== 'none') {
            return `${name} is emailed your reason and has until ${formatTime12(String(r.scheduled_time).slice(0, 5))}${urgency.state === 'later' ? ` on ${formatAppointmentDate(r.scheduled_date)}` : ''}, when their arrival window opens, to send a new proof or pay at the counter. If it isn't paid by then, the booking is released.`;
          }
          return `${name} is shown your reason and can submit again. Their visit stays unpaid.`;
        })()}
        confirmLabel="Reject payment"
        onConfirm={review.confirmReject}
        loading={!!review.acting}
      >
        {/* [1.175.0] A first transfer the patient sent with this one goes with it: they send both again. */}
        {review.rejecting && transfersToDecide(review.rejecting).undecided.length > 1 && (
          <p data-testid="reject-both" className="m-0 rounded-lg border border-line bg-sunken p-2.5 text-fine leading-relaxed text-ink">
            The patient sent two transfers together. Rejecting this one rejects both, and they send them again.
          </p>
        )}
        <Textarea
          rows={3}
          value={review.rejectReason}
          onChange={(e) => review.setRejectReason(e.target.value)}
          placeholder="e.g. The screenshot is not of a transfer to the clinic's account."
          aria-label="Reason for rejecting"
        />
        {/* [1.146.0] An ID that is not valid takes the declared discount off, so the patient's next
            payment is for the full amount the portal then states. */}
        {review.rejecting?.discount_declared && (
          <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line p-2.5 text-fine text-ink">
            <Checkbox
              className="mt-0.5"
              checked={review.removeDiscount}
              onChange={(e) => review.setRemoveDiscount(e.target.checked)}
            />
            <span>
              The {review.rejecting.discount_name} ID is not valid: remove the discount, so the patient pays the full amount.
            </span>
          </label>
        )}
      </ConfirmDialog>

      {/* [1.175.0] Undo short: the newest short decision taken back, while nothing has been sent after it. */}
      <ConfirmDialog
        open={!!review.undoing}
        onOpenChange={(open) => { if (!open) review.dismissUndo(); }}
        title="Undo this short payment?"
        description={review.undoing && `${review.undoing.first_name} ${review.undoing.last_name} · ${formatCurrency(review.undoing.received)} received`}
        confirmLabel="Undo short"
        onConfirm={review.confirmUndo}
        loading={!!review.acting}
      >
        <p className="m-0 text-fine leading-relaxed text-ink">
          The transfer goes back to the list above, waiting to be decided again, and the visit is no longer
          held as part paid. Recorded in the Activity Log.
        </p>
      </ConfirmDialog>

      {/* [1.175.0] A further transfer made at the counter, to the same account as the first. */}
      <ConfirmDialog
        open={!!review.recording}
        onOpenChange={(open) => { if (!open) review.dismissRecord(); }}
        title="Record a further transfer"
        description={review.recording && `${review.recording.first_name} ${review.recording.last_name} · ${formatCurrency(review.recording.remaining)} owed`}
        confirmLabel="Record transfer"
        onConfirm={review.confirmRecord}
        loading={!!review.acting}
        error={review.recordError}
      >
        <p className="m-0 text-fine leading-relaxed text-ink-muted">
          A transfer the patient made to the same account as the first, shown to you at the counter. A balance in
          cash cannot be taken: one receipt carries one payment method.
        </p>
        <label className="block text-fine font-semibold text-ink">
          Reference number
          <Input value={review.recordRef} onChange={(e) => review.setRecordRef(e.target.value)} className="mt-1" />
        </label>
        <label className="block text-fine font-semibold text-ink">
          Amount
          <Input type="number" inputMode="decimal" min="0.01" step="0.01" value={review.recordAmount} onChange={(e) => review.setRecordAmount(e.target.value)} className="mt-1" />
        </label>
        <label className="block text-fine font-semibold text-ink">
          Screenshot (optional)
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            onChange={(e) => review.setRecordFile(e.target.files?.[0] || null)}
            className="mt-1 block w-full text-fine text-slate-600"
          />
        </label>
      </ConfirmDialog>

      {/* [1.175.0] The overpayment handed back: once, recorded, and on today's cash count. */}
      <ConfirmDialog
        open={!!review.returning}
        onOpenChange={(open) => { if (!open) review.dismissReturn(); }}
        title="Mark this overpayment returned?"
        description={review.returning && `${review.returning.first_name} ${review.returning.last_name} · receipt ${review.returning.receipt_number}`}
        confirmLabel="Mark returned"
        onConfirm={review.confirmReturn}
        loading={!!review.acting}
      >
        <p className="m-0 text-fine leading-relaxed text-ink">
          You have handed <strong>{formatCurrency(review.returning?.to_return)}</strong> back to the patient in cash. It comes
          off what should be in your drawer on today&apos;s cash count. This is recorded once and cannot be changed.
        </p>
      </ConfirmDialog>
    </div>
  );
}

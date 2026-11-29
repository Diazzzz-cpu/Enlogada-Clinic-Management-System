import React, { useEffect, useRef } from 'react';
import { AlertCircle, ScanLine, Upload } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { formatCurrency } from '../../lib/currency';
import { CopyField, ProofPreview } from './payFields';

/**
 * Sending the rest of a payment, to the same account. [1.175.0]
 *
 * Two ways in, one form:
 * - `pair`: the reader saw less than the bill on the screenshot the patient just chose. They send
 *   the missing amount now and both transfers go to the clinic together (the server stores both or
 *   neither). The first transfer's reference is asked for here too, so nothing is left behind.
 * - `topup`: a cashier confirmed a payment short of the bill. The rest goes to the account the first
 *   transfer went to; the server ignores any other.
 *
 * Only the one account, never a chooser: two transfers counted together have to land in one place.
 * The amount to send is a figure with a copy button, never a box to type in.
 *
 * @param {object} props
 * @param {'pair'|'topup'} props.mode
 * @param {object} props.account   the payment method the first transfer went to
 * @param {number} props.paid      ₱ already sent (pair: what the screenshot shows; topup: confirmed)
 * @param {number} props.remaining ₱ still to pay
 * @param {number} props.bill      ₱ the bill
 * @param {object} props.pay       usePaymentSubmission
 */
export default function TopUpDialog({ open, onOpenChange, mode, account, paid, remaining, bill, pay, visitId }) {
  const errorRef = useRef(null);
  useEffect(() => {
    if (pay.topupError && errorRef.current) errorRef.current.scrollIntoView({ block: 'center' });
  }, [pay.topupError]);

  const remainingToCopy = Number.isInteger(remaining) ? String(remaining) : remaining.toFixed(2);
  const send = async (e) => {
    e?.preventDefault();
    const ok = mode === 'pair' ? await pay.submitPair(paid) : await pay.submitTopup();
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pay.topupSubmitting) onOpenChange(next); }}>
      <DialogContent className="max-w-md" data-testid="topup-dialog">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-slate-900">
            Send the remaining {formatCurrency(remaining)}
          </DialogTitle>
          <DialogDescription>
            {mode === 'pair'
              ? `Your screenshot shows ${formatCurrency(paid)}, and this booking is ${formatCurrency(bill)}.`
              : `The clinic received ${formatCurrency(paid)} of your ${formatCurrency(bill)} bill.`}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={send} className="space-y-3">
          <p data-testid="topup-same-account" className="m-0 rounded-lg border border-azure-200 bg-azure-50/60 p-2.5 text-fine leading-relaxed text-slate-800">
            Send <strong>{formatCurrency(remaining)}</strong> to the <strong>same account</strong> your
            first transfer went to, so the clinic counts the two together:{' '}
            <strong>{account?.label}</strong>.
          </p>

          {account && (
            <div className="space-y-1.5">
              <CopyField label={account.kind === 'Bank' ? 'Account number' : 'GCash number'} value={account.account_number} />
              {account.account_name && (
                <p className="m-0 text-fine text-slate-600">
                  Account name: <strong>{account.account_name}</strong>
                  {account.bank_name ? ` · ${account.bank_name}` : ''}
                </p>
              )}
              <CopyField label="Amount to send" value={remainingToCopy} display={formatCurrency(remaining)} />
            </div>
          )}

          {/* The running total, so the patient sees the two add up to the bill. */}
          <dl data-testid="topup-total" className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 rounded-lg bg-sunken px-3 py-2 text-fine tabular-nums">
            <dt className="text-slate-600">{mode === 'pair' ? 'First transfer' : 'Received'}</dt>
            <dd className="m-0 text-right font-semibold text-slate-900">{formatCurrency(paid)}</dd>
            <dt className="text-slate-600">This transfer</dt>
            <dd className="m-0 text-right font-semibold text-slate-900">{formatCurrency(remaining)}</dd>
            <dt className="border-t border-line pt-1 font-semibold text-ink">Total</dt>
            <dd className="m-0 border-t border-line pt-1 text-right font-bold text-ink">{formatCurrency(paid + remaining)}</dd>
          </dl>

          {mode === 'pair' && (
            <div>
              <label htmlFor={`topup-first-ref-${visitId}`} className="field-label">Reference of the first transfer</label>
              <Input
                id={`topup-first-ref-${visitId}`}
                value={pay.reference}
                onChange={(e) => pay.setReference(e.target.value)}
                placeholder="From the first confirmation"
                disabled={pay.topupSubmitting}
              />
            </div>
          )}

          <div>
            <label htmlFor={`topup-ref-${visitId}`} className="field-label">Reference of this transfer</label>
            <Input
              id={`topup-ref-${visitId}`}
              value={pay.topupReference}
              onChange={(e) => pay.setTopupReference(e.target.value)}
              placeholder="From the new confirmation"
              disabled={pay.topupSubmitting}
            />
          </div>

          <div>
            <label htmlFor={`topup-proof-${visitId}`} className="field-label">Screenshot of this transfer</label>
            <input
              id={`topup-proof-${visitId}`}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              onChange={(e) => pay.chooseTopupProof(e.target.files?.[0] || null)}
              disabled={pay.topupSubmitting}
              className="block w-full cursor-pointer rounded-lg border border-slate-200 bg-surface p-2 text-fine text-slate-600 file:mr-3 file:cursor-pointer file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1 file:text-fine file:font-semibold file:text-slate-700"
            />
            <ProofPreview file={pay.topupProof} onClear={() => pay.chooseTopupProof(null)} />
            {/* The second screenshot is read as the first is: its reference fills the field above when
                that is empty, and the patient is told where it came from. */}
            {pay.topupScanning && (
              <p className="m-0 mt-2 flex items-center gap-1.5 text-fine text-slate-500">
                <ScanLine className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
                Reading your screenshot…
              </p>
            )}
            {!pay.topupScanning && pay.topupScan?.reference_number && (
              <p data-testid="topup-scan-read" className="m-0 mt-2 flex items-start gap-1.5 text-fine leading-relaxed text-slate-500">
                <ScanLine className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-brand-600" aria-hidden="true" />
                <span>
                  Read from your screenshot — reference{' '}
                  <span className="font-mono font-semibold text-slate-700">{pay.topupScan.reference_number}</span>. Please
                  check it against your confirmation before sending.
                </span>
              </p>
            )}
          </div>

          {pay.topupError && (
            <div ref={errorRef} role="alert" data-testid="topup-error" className="alert alert-error">
              <AlertCircle />
              <span>{pay.topupError}</span>
            </div>
          )}

          <div className="flex flex-col-reverse gap-2 border-t border-line pt-3 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pay.topupSubmitting}>
              Not now
            </Button>
            <Button type="submit" loading={pay.topupSubmitting}>
              <Upload className="h-4 w-4" />
              {mode === 'pair' ? 'Send both for checking' : 'Send for checking'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

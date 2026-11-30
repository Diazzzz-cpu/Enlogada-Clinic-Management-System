import React, { useState } from 'react';
import { Zap } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { toastSuccess } from '../../lib/toast';
import api from '../../config/api';

/** The same minimum the server holds (utils/priority.js ASAP_REASON_MIN). */
export const ASAP_REASON_MIN = 10;

/**
 * ASAP: the fourth priority reason. [1.202.0] The clinic: "we prioritize patients with asap request". The
 * desk marks a waiting visit ASAP only with a typed reason of at least 10 characters (PUT /visits/:id/asap),
 * and takes it off with a reason (DELETE). Both are in the Activity Log with who did it. Offered on a visit
 * still in the queue, to whoever may start visits.
 */
export default function MarkAsap({ visit, onDone }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = visit.visit_status || visit.status;
  if (!['Pending', 'Processing'].includes(status)) return null;
  const marked = Boolean(visit.asap_reason);
  // Another reason already puts the visit first: ASAP would change nothing.
  if (!marked && visit.priority_reason) return null;
  const name = `${visit.first_name} ${visit.last_name}`;
  const why = reason.trim();
  const ready = marked ? why.length > 0 : why.length >= ASAP_REASON_MIN;

  const confirm = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      if (marked) await api.delete(`/visits/${visit.id}/asap`, { data: { reason: why } });
      else await api.put(`/visits/${visit.id}/asap`, { reason: why });
      setOpen(false);
      setReason('');
      toastSuccess(marked ? `ASAP taken off for ${name}.` : `${name} is marked ASAP, and seen ahead of regular patients.`);
      onDone?.();
    } catch (err) {
      setError(err.response?.data?.message || (marked ? `Couldn't take ASAP off for ${name}.` : `Couldn't mark ${name} ASAP.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-testid={marked ? 'remove-asap' : 'mark-asap'}
        aria-label={marked ? `Take ASAP off for ${name}` : `Mark ${name} ASAP`}
        onClick={() => { setError(''); setOpen(true); }}
      >
        <Zap className="h-3 w-3" />
        {marked ? 'Not ASAP' : 'ASAP'}
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={marked ? `Take ASAP off for ${name}?` : `Mark ${name} ASAP?`}
        description={marked
          ? 'They go back to their place in the order patients arrived, unless another reason makes them a priority.'
          : 'They are seen ahead of regular patients waiting. Say why: it goes in the Activity Log with your name.'}
        confirmLabel={marked ? 'Take ASAP off' : 'Mark ASAP'}
        confirmDisabled={!ready}
        onConfirm={confirm}
        loading={busy}
        error={error}
      >
        <label htmlFor={`asap-reason-${visit.id}`} className="field-label">Why</label>
        <Input
          id={`asap-reason-${visit.id}`}
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
          placeholder={marked ? 'Doctor no longer needs it urgently' : 'Doctor needs the result for surgery today'}
        />
        {!marked && (
          <p className="m-0 mt-1 text-fine text-slate-500" aria-live="polite">
            At least {ASAP_REASON_MIN} characters{why.length > 0 && why.length < ASAP_REASON_MIN ? ` (${ASAP_REASON_MIN - why.length} more)` : ''}.
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}

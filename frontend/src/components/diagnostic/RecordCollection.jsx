import React, { useState } from 'react';
import { HandHelping, PencilLine } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { toastSuccess } from '../../lib/toast';
import api from '../../config/api';

/** The entry as History holds it, in the shape the server compares. */
const entryOf = (test) => ({
  byPatient: Boolean(test.collected_by_patient),
  name: test.collected_by_patient ? '' : (test.collected_by_name || ''),
  receiptShown: Boolean(test.collected_receipt_shown),
});
const sameEntry = (a, b) => a.byPatient === b.byPatient && a.receiptShown === b.receiptShown
  && (a.byPatient || a.name.trim().toLowerCase() === b.name.trim().toLowerCase());

/**
 * Who collected a printed report. [1.202.0] The clinic: "we ask for the receipt... sign the log book". The
 * patient, or someone else by name, and whether the receipt was shown (POST /results/:id/collected). Once,
 * on the version that went out; it is on the Activity Log and the Logbook.
 *
 * [1.204.0] Once recorded, the same people may CORRECT it (PUT, same path): the dialog opens on the entry as
 * it stands, a reason is required, and the server keeps the entry it replaces in the Activity Log. It sends
 * the entry this dialog opened on, so a correction made meanwhile by someone else is refused, not overwritten.
 */
export default function RecordCollection({ test, onDone }) {
  const correcting = Boolean(test.collected_at);
  const [open, setOpen] = useState(false);
  const [byPatient, setByPatient] = useState(true);
  const [name, setName] = useState('');
  const [receiptShown, setReceiptShown] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const patient = `${test.first_name} ${test.last_name}`;
  const next = { byPatient, name: byPatient ? '' : name.trim(), receiptShown };
  const named = byPatient || name.trim().length >= 2;
  const changed = !correcting || !sameEntry(next, entryOf(test));
  const ready = named && changed && (!correcting || reason.trim().length > 0);

  const start = () => {
    const from = correcting ? entryOf(test) : { byPatient: true, name: '', receiptShown: false };
    setError('');
    setByPatient(from.byPatient);
    setName(from.name);
    setReceiptShown(from.receiptShown);
    setReason('');
    setOpen(true);
  };

  const confirm = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    const body = { byPatient, name: byPatient ? null : name.trim(), receiptShown };
    try {
      const res = correcting
        ? await api.put(`/results/${test.visit_test_id}/collected`, { ...body, reason: reason.trim(), was: entryOf(test) })
        : await api.post(`/results/${test.visit_test_id}/collected`, body);
      setOpen(false);
      toastSuccess(`${test.test_name} for ${patient}: ${res.data.message.replace(/^(Recorded|Corrected): /, '')}`);
      onDone?.();
    } catch (err) {
      if (!err.response) {
        // No answer: it may have been saved before the connection dropped. History is read again to show what the clinic holds.
        setError('No answer from the clinic, so it may have been saved. History has been read again: look at the entry before trying again.');
        onDone?.();
      } else {
        setError(err.response.data?.message || (correcting ? "Couldn't correct the entry." : "Couldn't record who collected the report."));
        // A refusal usually means this page is out of date (someone else recorded or corrected it).
        if (err.response.status === 409) onDone?.();
      }
    } finally {
      setBusy(false);
    }
  };

  const group = `collected-by-${test.visit_test_id}`;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="xs"
        data-testid={correcting ? 'correct-collection' : 'record-collection'}
        onClick={start}
      >
        {correcting ? <PencilLine className="h-3 w-3" /> : <HandHelping className="h-3 w-3" />}
        <span>{correcting ? 'Correct collection' : 'Collected'}</span>
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={correcting ? 'Correct who collected this report?' : 'Who collected this report?'}
        description={correcting
          ? `${test.test_name} for ${patient}. The entry it replaces stays in the Activity Log with your reason and your name.`
          : `${test.test_name} for ${patient}, printed and handed over at the clinic. Recorded once, with your name.`}
        confirmLabel={correcting ? 'Correct entry' : 'Record collection'}
        confirmDisabled={!ready}
        onConfirm={confirm}
        loading={busy}
        error={error}
      >
        <fieldset className="m-0 space-y-2 border-0 p-0">
          <legend className="field-label mb-1">Collected by</legend>
          <label className="flex cursor-pointer items-center gap-2 text-note">
            <input type="radio" name={group} checked={byPatient} onChange={() => setByPatient(true)} />
            The patient
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-note">
            <input type="radio" name={group} checked={!byPatient} onChange={() => setByPatient(false)} />
            Someone else
          </label>
          {!byPatient && (
            <Input
              aria-label="Name of the person who collected it"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="Their full name, as on the log book"
              autoFocus={!correcting}
            />
          )}
          <label className="flex cursor-pointer items-center gap-2 pt-1 text-note">
            <input type="checkbox" checked={receiptShown} onChange={(e) => setReceiptShown(e.target.checked)} />
            The receipt was shown
          </label>
        </fieldset>
        {correcting && (
          <div className="mt-3 flex flex-col gap-1">
            <label htmlFor={`collection-reason-${test.visit_test_id}`} className="field-label">Why</label>
            <Input
              id={`collection-reason-${test.visit_test_id}`}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Recorded the wrong name"
            />
            {!changed && <p className="m-0 text-fine text-slate-500">Change who collected it or whether the receipt was shown.</p>}
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}

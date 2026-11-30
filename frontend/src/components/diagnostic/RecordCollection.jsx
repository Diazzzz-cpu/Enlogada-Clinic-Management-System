import React, { useState } from 'react';
import { HandHelping } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { toastSuccess } from '../../lib/toast';
import api from '../../config/api';

/**
 * Who collected a printed report. [1.202.0] The clinic: "we ask for the receipt... sign the log book". The
 * patient, or someone else by name, and whether the receipt was shown (POST /results/:id/collected). Once,
 * on the version that went out; it is on the Activity Log and the Logbook.
 */
export default function RecordCollection({ test, onDone }) {
  const [open, setOpen] = useState(false);
  const [byPatient, setByPatient] = useState(true);
  const [name, setName] = useState('');
  const [receiptShown, setReceiptShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const patient = `${test.first_name} ${test.last_name}`;
  const ready = byPatient || name.trim().length >= 2;

  const confirm = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.post(`/results/${test.visit_test_id}/collected`, {
        byPatient, name: byPatient ? null : name.trim(), receiptShown,
      });
      setOpen(false);
      toastSuccess(`${test.test_name} for ${patient}: ${res.data.message.replace(/^Recorded: /, '')}`);
      onDone?.();
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't record who collected the report.");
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
        data-testid="record-collection"
        onClick={() => { setError(''); setByPatient(true); setName(''); setReceiptShown(false); setOpen(true); }}
      >
        <HandHelping className="h-3 w-3" />
        <span>Collected</span>
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title="Who collected this report?"
        description={`${test.test_name} for ${patient}, printed and handed over at the clinic. Recorded once, with your name.`}
        confirmLabel="Record collection"
        confirmDisabled={!ready}
        onConfirm={confirm}
        loading={busy}
        error={error}
      >
        <fieldset className="m-0 space-y-2 border-0 p-0">
          <legend className="field-label mb-1">Collected by</legend>
          <label className="flex cursor-pointer items-center gap-2 text-note">
            <input type="radio" name={`collected-by-${test.visit_test_id}`} checked={byPatient} onChange={() => setByPatient(true)} />
            The patient
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-note">
            <input type="radio" name={`collected-by-${test.visit_test_id}`} checked={!byPatient} onChange={() => setByPatient(false)} />
            Someone else
          </label>
          {!byPatient && (
            <Input
              aria-label="Name of the person who collected it"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="Their full name, as on the log book"
              autoFocus
            />
          )}
          <label className="flex cursor-pointer items-center gap-2 pt-1 text-note">
            <input type="checkbox" checked={receiptShown} onChange={(e) => setReceiptShown(e.target.checked)} />
            The receipt was shown
          </label>
        </fieldset>
      </ConfirmDialog>
    </>
  );
}

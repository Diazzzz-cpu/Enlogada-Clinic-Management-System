import React, { useState } from 'react';
import { Button } from '../ui/button';
import { toastSuccess, toastError } from '../../lib/toast';
import api from '../../config/api';

/**
 * The desk records a female patient's visit as pregnant: a priority in the queue. [1.194.0] No
 * document; logged with who set it (PUT /visits/:id/pregnant). Shown only for a female patient's
 * visit that is waiting and is not already a priority, to whoever may start visits.
 */
export default function MarkPregnant({ visit, onDone }) {
  const [saving, setSaving] = useState(false);
  if (visit.patient_sex !== 'Female' || (visit.visit_status || visit.status) !== 'Pending' || visit.priority_reason) return null;
  const name = `${visit.first_name} ${visit.last_name}`;
  const mark = async () => {
    setSaving(true);
    try {
      await api.put(`/visits/${visit.id}/pregnant`, { pregnant: true });
      toastSuccess(`${name} is recorded as pregnant (prenatal book seen), and seen ahead of regular patients.`);
      onDone?.();
    } catch (err) {
      toastError(err.response?.data?.message || `Couldn't record ${name} as pregnant.`);
    } finally {
      setSaving(false);
    }
  };
  return (
    // [1.203.0] Wraps to two lines: the Desk's Actions column is narrow at 1280 px, and the words stay whole.
    <Button type="button" variant="outline" size="xs" loading={saving} onClick={mark} data-testid="mark-pregnant" aria-label={`Record ${name} as pregnant`} className="h-auto max-w-[8.5rem] whitespace-normal py-1 text-left leading-tight">
      {/* [1.202.0] The clinic: "we ask for the prenatal book". */}
      Pregnant (prenatal book seen)
    </Button>
  );
}

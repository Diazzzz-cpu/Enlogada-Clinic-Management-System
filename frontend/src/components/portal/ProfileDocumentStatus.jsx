import React, { useState } from 'react';
import { BadgeCheck, Clock } from 'lucide-react';
import { Button } from '../ui/button';
import api from '../../config/api';
import { calendarDate, formatDate } from '../../lib/date';
import { DOCUMENT_LABEL } from '../../lib/profileDocument';
import { toastError, toastSuccess } from '../../lib/toast';
import ProfileDocumentField from './ProfileDocumentField';

/**
 * The profile's valid ID or guardian consent form, on the Profile tab. [1.208.0]
 *
 * On file: what it is and whether the clinic has checked it. Missing (a profile made before this was asked):
 * the same field the add dialog has, and Save. Never blocks anything: the clinic checks at the visit.
 */
export default function ProfileDocumentStatus({ patient, onSaved }) {
  const [file, setFile] = useState(null);
  const [saving, setSaving] = useState(false);

  if (patient.identity_doc_kind) {
    return (
      <div data-testid="profile-document-status" data-state={patient.identity_verified_at ? 'checked' : 'waiting'} className="flex items-center justify-between gap-3 px-5 py-3">
        <dt className="text-fine text-ink-muted">{DOCUMENT_LABEL[patient.identity_doc_kind]}</dt>
        <dd className="m-0 flex items-center gap-1.5 text-note font-semibold text-ink">
          {patient.identity_verified_at ? (
            <><BadgeCheck className="h-4 w-4 text-emerald-700" aria-hidden="true" />Checked by the clinic</>
          ) : (
            <><Clock className="h-4 w-4 text-amber-700" aria-hidden="true" />On file, checked at the visit</>
          )}
        </dd>
      </div>
    );
  }

  const save = async () => {
    if (!file) return;
    setSaving(true);
    try {
      const body = new FormData();
      body.append('identityDoc', file);
      await api.post(`/patients/${patient.id}/identity-document`, body, { headers: { 'Content-Type': 'multipart/form-data' } });
      toastSuccess('Saved. The clinic checks it at the visit.');
      setFile(null);
      await onSaved?.();
    } catch (err) {
      toastError(err.response?.data?.message || 'The document could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const birthdate = calendarDate(patient.birthdate);
  return (
    <div data-testid="profile-document-status" data-state="missing" className="space-y-2 px-5 py-3">
      <p className="m-0 text-fine text-ink-soft">
        This profile has no ID or consent form yet{patient.created_at ? ` (added ${formatDate(patient.created_at)})` : ''}. Add it
        so the clinic knows the profile is really theirs.
      </p>
      <ProfileDocumentField
        id={`profile-document-${patient.id}`}
        birthdate={birthdate}
        child={{ firstName: patient.first_name, lastName: patient.last_name, birthdate, sex: patient.sex }}
        file={file}
        onChange={setFile}
        disabled={saving}
      />
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={save} loading={saving} disabled={!file} data-testid="profile-document-save">
          Save document
        </Button>
      </div>
    </div>
  );
}

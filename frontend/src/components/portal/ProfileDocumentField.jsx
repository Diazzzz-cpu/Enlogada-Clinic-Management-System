import React, { useRef, useState } from 'react';
import { Download, FileCheck2, IdCard, X } from 'lucide-react';
import { Button } from '../ui/button';
import api from '../../config/api';
import { todayStr } from '../../lib/date';
import { ACCEPT, DOCUMENT_LABEL, documentKindFor } from '../../lib/profileDocument';
import { toastError } from '../../lib/toast';

/**
 * Who a profile is, on paper. [1.208.0]
 *
 * 18 and over: a photo of a valid ID. Under 18: the parent or guardian's signed consent form, which the patient
 * downloads from the clinic with their own name already printed under the signature line and the child's details
 * filled in, prints, signs and photographs; a handwritten copy with the same details is accepted too. Which one is
 * asked follows the birthdate typed above, so it changes the moment the birthdate does.
 *
 * Controlled: `file` and `onChange(file|null)`. `child` is { firstName, lastName, birthdate, sex } for the form.
 */
export default function ProfileDocumentField({ id, birthdate, child, file, onChange, disabled = false }) {
  const inputRef = useRef(null);
  const [downloading, setDownloading] = useState(false);
  const kind = documentKindFor(birthdate, todayStr());

  const downloadForm = async () => {
    setDownloading(true);
    try {
      const res = await api.get('/patients/consent-form', {
        params: {
          childFirstName: child?.firstName || undefined,
          childLastName: child?.lastName || undefined,
          childBirthdate: child?.birthdate || undefined,
          childSex: child?.sex || undefined,
        },
        responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'guardian-consent-form.pdf';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch {
      toastError('The consent form could not be downloaded. Try again, or write the same details by hand.');
    } finally {
      setDownloading(false);
    }
  };

  if (!kind) {
    return (
      <p data-testid="profile-document-wait" className="m-0 rounded-lg border border-line bg-sunken p-2.5 text-fine leading-relaxed text-ink-soft">
        Enter the birthdate first. We ask for a valid ID for anyone 18 or over, or a parent or guardian&apos;s signed
        consent form for a child, so the clinic knows the profile is really theirs.
      </p>
    );
  }

  return (
    // A flex gap, not space-y: the m-0 paragraphs inside cancel space-y's margin.
    <div data-testid="profile-document" data-kind={kind} className="flex flex-col items-start gap-3 rounded-lg border border-line bg-sunken p-3.5">
      <label htmlFor={id} className="field-label flex items-center gap-1.5">
        <IdCard className="h-3.5 w-3.5" aria-hidden="true" />
        {kind === 'valid_id' ? 'Photo of a valid ID (front)' : 'Signed parent or guardian consent form'}
        <span className="text-rose-600">*</span>
      </label>
      <p className="m-0 text-fine leading-relaxed text-ink-soft">
        {kind === 'valid_id'
          ? 'A government ID, or a school ID with a photo, for the person this profile is for. The clinic checks it against the person at their visit.'
          : 'Download the form with your name already printed, sign above your name, and upload a clear photo of the whole page. A handwritten form with the same details and your signature is accepted. Bring the original and your own valid ID when the child visits.'}
      </p>
      {kind === 'guardian_consent' && (
        <Button type="button" variant="outline" size="sm" onClick={downloadForm} loading={downloading} disabled={disabled} data-testid="consent-form-download">
          <Download className="h-3.5 w-3.5" />
          Download the consent form
        </Button>
      )}
      <input
        ref={inputRef}
        id={id}
        type="file"
        accept={ACCEPT}
        data-testid="profile-document-input"
        className="block w-full text-fine text-ink-soft file:mr-3 file:cursor-pointer file:rounded-md file:border file:border-line file:bg-surface file:px-3 file:py-1.5 file:text-fine file:font-semibold"
        disabled={disabled}
        onChange={(e) => onChange(e.target.files?.[0] || null)}
      />
      {file && (
        <p data-testid="profile-document-chosen" className="m-0 flex w-full items-center gap-1.5 text-fine text-slate-700">
          <FileCheck2 className="h-3.5 w-3.5 flex-shrink-0 text-emerald-700" aria-hidden="true" />
          <span className="min-w-0 truncate">{DOCUMENT_LABEL[kind]}: {file.name}</span>
          <button
            type="button"
            aria-label="Remove the file"
            className="ml-auto cursor-pointer border-0 bg-transparent p-0.5 text-slate-500"
            onClick={() => { onChange(null); if (inputRef.current) inputRef.current.value = ''; }}
            disabled={disabled}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </p>
      )}
    </div>
  );
}

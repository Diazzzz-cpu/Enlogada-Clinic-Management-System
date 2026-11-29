import { useId, useState } from 'react';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';

/** Mirrors backend/src/utils/sexLimit.js MIN_REASON_LENGTH. */
const MIN_REASON = 10;

/**
 * A test for the other sex, at the desk: go ahead only with a reason. [1.183.0]
 *
 * The server's own sentence names the test and what the record says. The reason goes on the Activity
 * Log under the person who typed it. Packages never come here: a package is taken whole or not at
 * all, so its refusal is said as an error with nothing to override.
 *
 * @param {{ message: string, loading?: boolean, onConfirm: (reason: string) => void, onBack: () => void }} props
 */
const SexLimitPrompt = ({ message, loading = false, onConfirm, onBack }) => {
  const id = useId();
  const [reason, setReason] = useState('');
  const ready = reason.trim().length >= MIN_REASON;
  return (
    <div data-testid="sex-limit-prompt" role="alert" className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5">
      <p className="m-0 text-note font-semibold leading-relaxed text-amber-900">{message}</p>
      <label htmlFor={`${id}-reason`} className="field-label m-0">Reason</label>
      <Textarea
        id={`${id}-reason`}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={300}
        rows={2}
        placeholder="e.g. Requested by Dr. Santos; the record's sex is being corrected"
        disabled={loading}
      />
      <p className="m-0 text-fine text-amber-800">At least {MIN_REASON} characters. It goes on the Activity Log under your name.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" loading={loading} disabled={!ready} onClick={() => onConfirm(reason.trim())}>
          Add with this reason
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={onBack}>
          Go back
        </Button>
      </div>
    </div>
  );
};

export default SexLimitPrompt;

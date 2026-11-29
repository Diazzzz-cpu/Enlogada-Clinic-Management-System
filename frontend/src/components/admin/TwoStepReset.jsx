import React, { useState } from 'react';
import { Smartphone } from 'lucide-react';
import { Button } from '../ui/button';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { toastSuccess } from '../../lib/toast';
import api from '../../config/api';

/**
 * "Reset two-step" for a staff member who lost their phone. [1.198.0]
 *
 * Staff Accounts calls `/admin/staff/:id/two-step` (an Admin, for a front-line account); Elevated
 * Accounts calls `/superadmin/accounts/:id/two-step` (a Super Admin, for an Admin or another Super
 * Admin). Nobody resets their own; the server says so too. The account sets the second step up again
 * at its next sign-in, and every session it holds ends. Logged.
 *
 * Test contract: the button "Reset Two-Step", and `two-step-state` with `data-enrolled`.
 */
export function TwoStepState({ account }) {
  const enrolled = Boolean(account.two_step_enabled_at);
  return (
    <span data-testid="two-step-state" data-enrolled={String(enrolled)} className={enrolled ? 'font-semibold text-brand-700' : 'text-slate-500'}>
      {enrolled ? 'Set up' : account.two_step_required ? 'Not set up yet' : 'Not required'}
    </span>
  );
}

export default function TwoStepReset({ account, path, onDone, disabled = false }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!account.two_step_enabled_at) return null;
  const name = `${account.first_name} ${account.last_name}`;

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await api.delete(path);
      toastSuccess(`Two-step sign-in reset for ${name}`, 'They set it up again at their next sign-in.');
      setOpen(false);
      onDone?.();
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't reset two-step sign-in. Please try again.");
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
        disabled={disabled}
        title={disabled ? 'Someone else must reset your two-step sign-in' : `Reset two-step sign-in for ${name}`}
        onClick={() => { setError(''); setOpen(true); }}
      >
        <Smartphone className="h-3 w-3" />
        Reset Two-Step
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => { if (!next && !busy) setOpen(false); }}
        title="Reset two-step sign-in"
        description={`For a lost or replaced phone. ${name} is signed out everywhere, and sets up an authenticator app again at their next sign-in; their old recovery codes stop working. The reset is recorded in the Activity Log.`}
        confirmLabel="Reset Two-Step"
        onConfirm={confirm}
        loading={busy}
        error={error}
      />
    </>
  );
}

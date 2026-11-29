import React, { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import { Button } from '../ui/button';
import EmptyState from '../ui/empty-state';
import LoadingState from '../ui/loading-state';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { toastSuccess } from '../../lib/toast';
import api from '../../config/api';

/**
 * Super Admin → Who sees what → Two-step sign-in. [1.198.0]
 *
 * One switch per staff role: whether its accounts need a code from an authenticator app at every
 * sign-in. Turning one on makes each of its accounts set it up at their next sign-in; turning one
 * off stops asking. Every change is in the Activity Log. Super Admin by role on the server.
 *
 * Test contract: `two-step-roles`, each row `two-step-role` with `data-role` and `data-required`.
 */
export default function TwoStepRolesPanel() {
  const [roles, setRoles] = useState(null);
  const [error, setError] = useState('');
  const [target, setTarget] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      setRoles((await api.get('/superadmin/two-step/roles')).data.data.roles);
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't load the two-step sign-in settings.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const confirm = async () => {
    setSaving(true);
    setSaveError('');
    try {
      const next = !target.required;
      const res = await api.put(`/superadmin/two-step/roles/${encodeURIComponent(target.role)}`, { required: next });
      setRoles(res.data.data.roles);
      toastSuccess(`Two-step sign-in is ${next ? 'on' : 'off'} for ${target.role}`);
      setTarget(null);
    } catch (err) {
      setSaveError(err.response?.data?.message || "Couldn't change it. Please try again.");
      load();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Panel data-testid="two-step-roles">
      <PanelHeader
        title="Two-step sign-in"
        description="Which staff roles need a code from an authenticator app at every sign-in, as well as the password. An account set up once keeps working; a role switched on asks each of its accounts to set it up at their next sign-in."
      />
      <PanelBody flush>
        {error ? (
          <EmptyState tone="error" title="Could not load two-step sign-in" description={error} action={<Button variant="outline" size="sm" onClick={load}>Try again</Button>} />
        ) : !roles ? (
          <LoadingState label="Loading…" />
        ) : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Role</TableHead>
                <TableHead>Two-step sign-in</TableHead>
                <TableHead>Set up</TableHead>
                <TableHead className="text-right"><span className="sr-only">Change</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {roles.map((r) => (
                <TableRow key={r.role} data-testid="two-step-role" data-role={r.role} data-required={String(r.required)}>
                  <TableCell label="Role" className="font-semibold text-slate-900">{r.role}</TableCell>
                  <TableCell label="Two-step sign-in">
                    {r.required ? (
                      <span className="inline-flex items-center gap-1.5 font-semibold text-brand-700">
                        <ShieldCheck className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                        Required
                      </span>
                    ) : (
                      <span className="text-slate-500">Not required</span>
                    )}
                  </TableCell>
                  <TableCell label="Set up" className="tabular-nums text-slate-600">
                    {r.accounts === 0 ? 'No accounts' : `${r.enrolled} of ${r.accounts} account${r.accounts === 1 ? '' : 's'}`}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button type="button" variant="outline" size="xs" onClick={() => { setSaveError(''); setTarget(r); }}>
                      {r.required ? 'Turn off' : 'Turn on'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PanelBody>
      <ConfirmDialog
        open={Boolean(target)}
        onOpenChange={(open) => { if (!open && !saving) setTarget(null); }}
        title={target?.required ? 'Turn off two-step sign-in' : 'Turn on two-step sign-in'}
        description={target && (target.required
          ? `${target.role} accounts will sign in with their password alone. Their phones stay set up, in case it is turned on again. The change is recorded in the Activity Log.`
          : `Each ${target.role} account will set up an authenticator app at its next sign-in, and give a code at every sign-in after that. The change is recorded in the Activity Log.`)}
        confirmLabel={target?.required ? 'Turn off' : 'Turn on'}
        onConfirm={confirm}
        loading={saving}
        error={saveError}
      />
    </Panel>
  );
}

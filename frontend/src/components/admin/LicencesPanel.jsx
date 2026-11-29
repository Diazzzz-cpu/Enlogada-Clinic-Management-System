import React from 'react';
import { AlertCircle, AlertTriangle, BadgeCheck, CheckCircle2, Clock, Pencil, Plus, Trash2, XCircle } from 'lucide-react';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { DateField } from '../ui/date-field';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import EmptyState from '../ui/empty-state';
import { SkeletonList } from '../ui/skeleton';
import { categoryLabel } from '../../lib/categories';
import { cn } from '../../lib/utils';

/** Each state is an icon and words as well as a colour, as StatusBadge does. */
const STATE = {
  expired: { icon: XCircle, label: 'Expired', className: 'bg-rose-50 text-rose-800 ring-rose-200' },
  within_30: { icon: AlertTriangle, label: 'Expires within 30 days', className: 'bg-amber-50 text-amber-900 ring-amber-300' },
  within_90: { icon: Clock, label: 'Expires within 90 days', className: 'bg-amber-50 text-amber-800 ring-amber-200' },
  ok: { icon: CheckCircle2, label: 'Valid', className: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
};

export function LicenceState({ state, daysLeft }) {
  const s = STATE[state] || STATE.ok;
  const Icon = s.icon;
  const days = state === 'expired' ? `${-daysLeft}d ago` : state === 'ok' ? null : daysLeft === 0 ? 'today' : `${daysLeft}d`;
  return (
    <span data-testid="licence-state" data-state={state} className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-fine font-semibold ring-1 ring-inset', s.className)}>
      <Icon className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
      {s.label}{days ? ` (${days})` : ''}
    </span>
  );
}

/**
 * PRC licences, on Staff Accounts. [1.184.0] The signatories of each department's reports (who may
 * have no account here) and the Laboratory, X-ray and Ultrasound staff, who are asked for one. The
 * expiry date is typed from the card. Admin's Today warns at 90 and 30 days and once expired.
 * `lic` is useStaffLicences(), held by the page so its one Refresh reloads this too.
 */
export default function LicencesPanel({ lic }) {
  const unlicensed = lic.accounts.filter((a) => !a.hasLicense);

  return (
    <Panel data-testid="licences">
      <PanelHeader
        title="PRC licences"
        description="The licence each department's reports rest on. Type the expiry date from the card."
        icon={BadgeCheck}
        actions={(
          <Button type="button" size="sm" onClick={() => lic.openNew()} data-testid="licence-add">
            <Plus className="h-4 w-4" /> Add licence
          </Button>
        )}
      />
      <PanelBody flush>
        {/* Department staff are asked for one; said once, each with its own Add. */}
        {!lic.loading && !lic.error && unlicensed.length > 0 && (
          <div data-testid="licence-asked" className="flex flex-col gap-2 border-b border-line bg-amber-50/60 px-4 py-3">
            <p className="m-0 text-fine font-semibold text-amber-900">No licence on file for these department staff:</p>
            <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
              {unlicensed.map((a) => (
                <li key={a.id}>
                  <Button type="button" size="xs" variant="outline" onClick={() => lic.openNew(a)} aria-label={`Add a licence for ${a.name}`}>
                    <Plus className="h-3.5 w-3.5" /> {a.name}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {lic.loading ? (
          <div className="p-4"><SkeletonList rows={3} /></div>
        ) : lic.error ? (
          <EmptyState tone="error" title="Licences could not be loaded" description={lic.error}
            action={<Button type="button" size="sm" variant="outline" onClick={lic.reload}>Try again</Button>} />
        ) : lic.licences.length === 0 ? (
          <EmptyState title="No licences recorded" description="Add each signatory's PRC licence, and each department staff member's, from the card." />
        ) : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Name on licence</TableHead>
                <TableHead>PRC licence</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Signs reports for</TableHead>
                <TableHead><span className="sr-only">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lic.licences.map((l) => (
                <TableRow key={l.id} data-testid="licence-row" data-state={l.state}>
                  <TableCell label="Name">
                    <span className="flex flex-col">
                      <span className="font-semibold text-slate-900">{l.holderName}</span>
                      <span className="text-fine text-slate-500">{l.profession}</span>
                      <span className="text-fine text-slate-500">{l.accountName ? `Account: ${l.accountName}` : 'No account here'}</span>
                    </span>
                  </TableCell>
                  <TableCell label="Licence" className="tabular-nums">{l.licenseNumber}</TableCell>
                  <TableCell label="Expires">
                    <span className="flex flex-col items-start gap-1">
                      <span className="tabular-nums">{l.expiresOn}</span>
                      <LicenceState state={l.state} daysLeft={l.daysLeft} />
                    </span>
                  </TableCell>
                  <TableCell label="Signs for">
                    {l.signsFor.length ? l.signsFor.map(categoryLabel).join(', ') : <span className="text-slate-400">Not a signatory</span>}
                  </TableCell>
                  <TableCell>
                    <span className="flex flex-wrap justify-end gap-1.5">
                      <Button type="button" size="xs" variant="outline" onClick={() => lic.openEdit(l)} aria-label={`Edit ${l.holderName}'s licence`}>
                        <Pencil className="h-3.5 w-3.5" /> Edit
                      </Button>
                      <Button type="button" size="xs" variant="ghost" onClick={() => lic.setRemoveTarget(l)} aria-label={`Remove ${l.holderName}'s licence`}
                        className="text-rose-700 hover:bg-rose-50">
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </PanelBody>

      <LicenceFormDialog lic={lic} />
      <ConfirmDialog
        open={Boolean(lic.removeTarget)}
        onOpenChange={(open) => { if (!open) lic.setRemoveTarget(null); }}
        title="Remove licence"
        description={lic.removeTarget ? `Remove ${lic.removeTarget.holderName}'s PRC licence ${lic.removeTarget.licenseNumber}? It goes on the Activity Log.` : ''}
        confirmLabel="Remove licence"
        onConfirm={lic.remove}
        loading={lic.removing}
      />
    </Panel>
  );
}

function LicenceFormDialog({ lic }) {
  const { form, setForm } = lic;
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const toggleDept = (d) => setForm({
    ...form, signsFor: form.signsFor.includes(d) ? form.signsFor.filter((x) => x !== d) : [...form.signsFor, d],
  });
  return (
    <Dialog open={Boolean(lic.editing)} onOpenChange={(open) => { if (!open) lic.close(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{lic.editing === 'new' ? 'Add licence' : 'Edit licence'}</DialogTitle>
          <DialogDescription>From the PRC card: the name, profession, number and expiry date as printed.</DialogDescription>
        </DialogHeader>
        <form onSubmit={lic.save} className="flex flex-col gap-4 pt-1" data-testid="licence-form">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="licence-holder" className="field-label">Name on licence</label>
            <Input id="licence-holder" value={form.holderName} onChange={set('holderName')} maxLength={150} required />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="licence-profession" className="field-label">Profession</label>
            <Input id="licence-profession" value={form.profession} onChange={set('profession')} maxLength={100}
              placeholder="e.g. Medical Technologist" required />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="licence-number" className="field-label">Licence number</label>
              <Input id="licence-number" value={form.licenseNumber} onChange={set('licenseNumber')} maxLength={30} inputMode="numeric" required />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="licence-expires" className="field-label">Expires on</label>
              <DateField id="licence-expires" value={form.expiresOn} onChange={set('expiresOn')} required />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="licence-account" className="field-label">Account here</label>
            <Select value={form.userId || 'none'} onValueChange={(v) => setForm({ ...form, userId: v === 'none' ? '' : v })}>
              <SelectTrigger id="licence-account"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No account (a signatory)</SelectItem>
                {lic.accounts.map((a) => <SelectItem key={a.id} value={String(a.id)}>{a.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="field-label p-0">Signs reports for</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {lic.departments.map((d) => (
                <label key={d} className="flex cursor-pointer items-center gap-2 text-note text-slate-700">
                  <input type="checkbox" checked={form.signsFor.includes(d)} onChange={() => toggleDept(d)} />
                  {categoryLabel(d)}
                </label>
              ))}
            </div>
            <p className="m-0 text-fine text-slate-500">A signatory's licence is checked whenever that department releases a report.</p>
          </fieldset>

          {lic.formError && (
            <div role="alert" className="alert alert-error">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span>{lic.formError}</span>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
            <Button type="button" variant="outline" onClick={lic.close} disabled={lic.saving}>Cancel</Button>
            <Button type="submit" loading={lic.saving}>Save licence</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

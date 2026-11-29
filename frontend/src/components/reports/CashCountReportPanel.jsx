import React from 'react';
import { AlertTriangle, Banknote, CheckCircle2 } from 'lucide-react';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { formatCurrency } from '../../lib/currency';
import { formatDateTime, formatDate } from '../../lib/date';
import { DAY_OUTCOME_WORDS as OUTCOME_WORDS } from '../../lib/cashCount';

/**
 * The drawer over the report's period. [1.177.0] The Departments report is a run-through of how the
 * clinic's operations went, so it states the cash count's regular days and every irregular one: short
 * or over (with the cashier's note), not counted, recounted (with each count the recount replaced),
 * and cash taken after the count. The server decides which is which (utils/cashCountReport.js).
 */

const signed = (n) => `${Number(n) > 0 ? '+' : ''}${formatCurrency(n)}`;

const Figure = ({ label, value, hint, tone }) => (
  <div className="min-w-0">
    <span className="block text-micro font-semibold uppercase tracking-[0.1em] text-slate-500">{label}</span>
    <span className={`block text-lg font-extrabold leading-tight tabular-nums ${tone === 'warn' ? 'text-amber-700' : tone === 'good' ? 'text-emerald-700' : 'text-slate-900'}`}>
      {value}
    </span>
    {hint && <span className="block text-fine text-slate-500">{hint}</span>}
  </div>
);

export default function CashCountReportPanel({ cash }) {
  if (!cash) return null;
  const s = cash.summary;
  const perDrawer = cash.drawerMode === 'per_cashier';

  return (
    <Panel data-testid="report-cash-count">
      <PanelHeader
        icon={Banknote}
        title="Cash count"
        description="The drawer, day by day: what should have been in it, what was counted, and anything irregular."
      />
      <PanelBody className="space-y-5">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Figure label="Days with cash" value={s.days} hint={`${s.counted} counted`} />
          <Figure label="Balanced" value={s.balanced} tone={s.balanced === s.days ? 'good' : undefined} />
          <Figure label="Short" value={s.shortDays} hint={formatCurrency(s.shortAmount)} tone={s.shortDays ? 'warn' : undefined} />
          <Figure label="Over" value={s.overDays} hint={formatCurrency(s.overAmount)} tone={s.overDays ? 'warn' : undefined} />
          <Figure label="Not counted" value={s.notCounted} tone={s.notCounted ? 'warn' : undefined} />
          <Figure label="Recounted" value={s.recountedDays} tone={s.recountedDays ? 'warn' : undefined} />
          <Figure label="Net difference" value={signed(s.netDifference)} hint="Over less short" tone={s.netDifference ? 'warn' : undefined} />
          <Figure label="Overpayments handed back" value={formatCurrency(s.overpaymentsHandedBack)} hint={`${s.overpaymentsHandedBackCount} patient${s.overpaymentsHandedBackCount === 1 ? '' : 's'}`} />
        </div>

        {/* The irregular days first, each with why, the note and the counts a recount replaced. */}
        {cash.irregular.length === 0 ? (
          <p data-testid="report-cash-regular" className="m-0 flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-fine font-semibold text-emerald-900">
            <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
            No irregularities: every day that took cash was counted, and every count balanced.
          </p>
        ) : (
          <div className="space-y-2.5">
            <p className="m-0 flex items-center gap-1.5 text-note font-semibold text-amber-900">
              <AlertTriangle className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
              {cash.irregular.length} irregular day{cash.irregular.length === 1 ? '' : 's'}
            </p>
            <ul className="m-0 list-none space-y-2 p-0">
              {cash.irregular.map((d) => (
                <li key={`${d.date}-${d.drawerKey}`} data-testid="report-cash-irregular" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-fine text-amber-950">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="font-semibold">
                      {formatDate(d.date)}{perDrawer && d.drawerName ? ` · ${d.drawerName}` : ''}
                    </span>
                    {d.count && <span className="font-bold tabular-nums">{signed(d.count.difference)}</span>}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {d.reasons.map((r) => (
                      <span key={r} className="rounded-md bg-surface px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-amber-900 ring-1 ring-inset ring-amber-300">{r}</span>
                    ))}
                  </div>
                  {d.count ? (
                    <p className="m-0 mt-1.5 leading-relaxed">
                      Should be in drawer {formatCurrency(d.count.expectedInDrawer)}, counted {formatCurrency(d.count.counted)}
                      {' '}by {d.count.countedBy}, {formatDateTime(d.count.countedAt)}.
                      {d.count.note && <> Note: &ldquo;{d.count.note}&rdquo;</>}
                      {d.takenAfter ? <> {formatCurrency(d.takenAfter)} taken after this count.</> : null}
                    </p>
                  ) : (
                    <p className="m-0 mt-1.5">{formatCurrency(d.cash)} cash taken; the drawer was never counted.</p>
                  )}
                  {d.replacedCounts.length > 0 && (
                    <ul className="m-0 mt-1.5 list-disc space-y-0.5 pl-5 text-amber-900">
                      {d.replacedCounts.map((r) => (
                        <li key={String(r.countedAt)}>
                          Replaced count: {formatCurrency(r.counted)} ({signed(r.difference)}) by {r.countedBy}, {formatDateTime(r.countedAt)}
                          {r.note ? `: "${r.note}"` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Every day, regular or not. */}
        <Table stack>
          <TableHeader>
            <TableRow>
              <TableHead>Day</TableHead>
              {perDrawer && <TableHead>Drawer</TableHead>}
              <TableHead className="text-right">Cash taken</TableHead>
              <TableHead className="text-right">Should be in drawer</TableHead>
              <TableHead className="text-right">Counted</TableHead>
              <TableHead className="text-right">Difference</TableHead>
              <TableHead>Result</TableHead>
              <TableHead>Counted by</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cash.days.length === 0 ? (
              <TableRow><TableCell colSpan={8} className="text-slate-500">No cash was taken in this period.</TableCell></TableRow>
            ) : cash.days.map((d) => (
              <TableRow key={`${d.date}-${d.drawerKey}`} data-testid="report-cash-day" data-outcome={d.outcome}>
                <TableCell label="Day" className="whitespace-nowrap font-semibold text-slate-900">{formatDate(d.date)}</TableCell>
                {perDrawer && <TableCell label="Drawer">{d.drawerName || 'Shared drawer'}</TableCell>}
                <TableCell label="Cash taken" className="text-right tabular-nums">{formatCurrency(d.cash)}</TableCell>
                <TableCell label="Should be in drawer" className="text-right tabular-nums">{d.count ? formatCurrency(d.count.expectedInDrawer) : '—'}</TableCell>
                <TableCell label="Counted" className="text-right tabular-nums">{d.count ? formatCurrency(d.count.counted) : '—'}</TableCell>
                <TableCell label="Difference" className="text-right tabular-nums">{d.count ? signed(d.count.difference) : '—'}</TableCell>
                <TableCell label="Result" className={d.irregular ? 'font-semibold text-amber-800' : 'text-slate-700'}>
                  {OUTCOME_WORDS[d.outcome] || d.outcome}{d.recounts > 0 ? ` · counted ${d.recounts + 1} times` : ''}
                </TableCell>
                <TableCell label="Counted by" className="text-slate-600">{d.count?.countedBy || '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </PanelBody>
    </Panel>
  );
}

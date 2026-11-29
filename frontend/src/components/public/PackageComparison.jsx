import React, { useMemo, useState } from 'react';
import { Check, Minus } from 'lucide-react';
import { Table, TableBody, TableHead, TableHeader, TableRow, TableCell } from '../ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { formatCurrency } from '../../lib/currency';
import { categoryLabel } from '../../lib/categories';
import { packageMatrix } from '../../lib/packageMatrix';
import { sexLimitLabel } from '../../lib/sexLimit';
import { cn } from '../../lib/utils';

/**
 * The clinic's packages side by side. [1.182.0] A row per test, a column per package, a tick where
 * the package has it, and each package's price and saving at the head of its column.
 *
 * On a phone it is one package at a time, picked from a Select, as "Who sees what" shows one staff
 * column [1.181.0]: the other columns are `max-sm:hidden`, so the table stays one table and the
 * reader compares by switching rather than by swiping a grid six columns wide.
 */
export default function PackageComparison({ packages }) {
  const { columns, rows } = useMemo(() => packageMatrix(packages), [packages]);
  const [picked, setPicked] = useState(null);
  const shownId = columns.some((c) => c.id === picked) ? picked : columns[0]?.id;
  const shown = columns.find((c) => c.id === shownId);
  const described = columns.filter((c) => c.description);
  const offPhone = (id) => id !== shownId && 'max-sm:hidden';

  if (columns.length === 0) return null;

  return (
    <div className="flex flex-col gap-4" data-testid="package-comparison">
      <div className="flex flex-col gap-2 sm:hidden">
        <Select value={String(shownId)} onValueChange={(v) => setPicked(Number(v))}>
          <SelectTrigger className="h-11 w-full" aria-label="Package to show">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {columns.map((c) => (
              <SelectItem key={c.id} value={String(c.id)}>{c.name}, {formatCurrency(c.price)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        {shown?.description && (
          <p className="m-0 text-fine leading-relaxed text-ink-soft" data-testid="package-description">{shown.description}</p>
        )}
      </div>

      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <Table>
          <caption className="sr-only">The tests in each package, with its price</caption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="align-bottom">Test</TableHead>
              {columns.map((c) => (
                <TableHead
                  key={c.id}
                  scope="col"
                  data-package={c.id}
                  className={cn('h-auto px-2 py-3 text-center align-bottom normal-case tracking-normal', offPhone(c.id))}
                >
                  <span className="block text-note font-bold text-ink">{c.name}</span>
                  <span className="block whitespace-nowrap text-lead font-extrabold tabular-nums text-azure-700">
                    {formatCurrency(c.price)}
                  </span>
                  {c.saving && (
                    <span className="mt-1 inline-block rounded-md bg-brand-50 px-1.5 py-0.5 text-meta font-semibold leading-tight text-brand-700 max-sm:whitespace-nowrap">
                      Save {formatCurrency(c.saving)}
                    </span>
                  )}
                  {c.sexLimit && (
                    <span data-testid="package-comparison-sex-limit" className="mt-1 block text-meta font-medium text-ink-soft">
                      {sexLimitLabel(c.sexLimit)}
                    </span>
                  )}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} data-testid="package-comparison-row">
                <th scope="row" className="px-4 py-2.5 text-left align-middle font-normal">
                  <span className="block text-note font-semibold leading-snug text-ink">{r.name}</span>
                  {r.categoryName && (
                    <span className="block text-meta text-ink-soft">{categoryLabel(r.categoryName)}</span>
                  )}
                </th>
                {columns.map((c) => {
                  const has = r.included.has(c.id);
                  return (
                    <TableCell
                      key={c.id}
                      data-included={has ? 'true' : 'false'}
                      className={cn('px-2 py-2.5 text-center', offPhone(c.id))}
                    >
                      {has
                        ? <Check className="mx-auto h-4 w-4 text-brand-700" aria-hidden="true" />
                        : <Minus className="mx-auto h-4 w-4 text-slate-300" aria-hidden="true" />}
                      <span className="sr-only">{has ? 'Included' : 'Not included'}</span>
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      {described.length > 0 && (
        <dl className="m-0 hidden flex-col gap-2 sm:flex">
          {described.map((c) => (
            <div key={c.id} className="flex flex-col gap-0.5">
              <dt className="text-note font-semibold text-ink">{c.name}</dt>
              <dd className="m-0 text-fine leading-relaxed text-ink-soft">{c.description}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

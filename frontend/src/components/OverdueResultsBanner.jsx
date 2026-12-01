import React, { useCallback, useId, useState } from 'react';
import { AlertTriangle, ChevronDown, ArrowRight } from 'lucide-react';
import api from '../config/api';
import { useAuth } from '../contexts/AuthContext';
import { usePolling } from '../hooks/usePolling';
import { Button } from './ui/button';
import { formatDuration } from '../lib/duration';
import { cn } from '../lib/utils';

const WORKLIST = { Laboratory: 'lab-ops', Ultrasound: 'ultrasound-ops', Xray: 'xray-ops' };
const SHORT = { Laboratory: 'Lab', Ultrasound: 'US', Xray: 'X-ray' };

const count = (n) => `${n} ${n === 1 ? 'test' : 'tests'}`;

/**
 * Tests past their result time with no report uploaded, on every screen of whoever answers for them.
 * [1.163.0] Steven's "hard notification": above the scrolling screen, with no dismiss; it goes when the
 * result is uploaded, not when someone has read it. A failed read shows nothing, because the worklist and
 * its red badges are still there, and this must never claim something it could not check.
 *
 * [1.203.0] One slim line for the whole clinic, not a block per department: how many tests are past their
 * result time (each test's own, [1.202.0]) and how many in each department. "Show" opens the list under it:
 * ticket, patient, test, how long past, and the button to that worklist. Its height does not move as the
 * numbers do: one line from `sm`, two on a phone, always. In the last 15 minutes before closing every test
 * with no result is on it, whatever its own time says, and the line says when the clinic closes.
 */
export default function OverdueResultsBanner({ activeNav, onSelectNav }) {
  const { hasPermission } = useAuth();
  const allowed = hasPermission('results:read');
  const [departments, setDepartments] = useState([]);
  const [open, setOpen] = useState(false);
  const listId = useId();

  const load = useCallback(async () => {
    if (!allowed) return;
    try {
      const res = await api.get('/results/overdue');
      setDepartments(res.data.data.overdue || []);
    } catch {
      /* the worklist still shows it */
    }
  }, [allowed]);

  // On opening, then every minute, and straight away on coming back to the tab.
  React.useEffect(() => { load(); }, [load, activeNav]);
  usePolling(load, 60000, { enabled: allowed });

  if (!allowed || departments.length === 0) return null;

  const total = departments.reduce((n, d) => n + d.patients.length, 0);
  const closesAt = departments.find((d) => d.closesAt)?.closesAt || null;
  const rows = departments.flatMap((d) => d.patients.map((p) => ({ ...p, department: d.department, label: d.label })));

  return (
    <div
      role="region"
      aria-label="Tests past their result time"
      data-testid="overdue-results"
      className="border-b border-rose-200 bg-rose-50 text-rose-900"
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 px-4 py-1.5 sm:flex sm:h-10 sm:px-6 sm:py-0 lg:px-7">
        <AlertTriangle className="h-4 w-4 flex-shrink-0 text-rose-700" aria-hidden="true" />
        <p className="m-0 min-w-0 text-fine font-bold sm:flex-shrink-0" data-testid="overdue-total">
          {count(total)} past their result time{closesAt ? `, and the clinic closes at ${closesAt}` : ''}
        </p>
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          className="flex-shrink-0 border-rose-300 bg-surface text-rose-900 sm:order-last sm:ml-auto"
        >
          {open ? 'Hide' : 'Show'}
          <ChevronDown className={cn('h-3 w-3 transition-transform', open && 'rotate-180')} aria-hidden="true" />
        </Button>
        {/* How many in each department: the second line on a phone, the rest of the line from sm. */}
        <ul className="col-span-3 m-0 flex list-none gap-1.5 overflow-hidden p-0 pl-[1.625rem] sm:pl-1">
          {departments.map((d) => (
            <li
              key={d.department}
              data-testid="overdue-department"
              data-department={d.department}
              className="whitespace-nowrap rounded-md bg-rose-100 px-1.5 py-0.5 text-micro font-semibold tabular-nums"
            >
              <span className="sm:hidden">{SHORT[d.department] || d.label}</span>
              <span className="max-sm:hidden">{d.label}</span> {d.patients.length}
            </li>
          ))}
        </ul>
      </div>
      <div id={listId} hidden={!open} className="max-h-72 overflow-y-auto border-t border-rose-200 bg-surface">
        <ul className="m-0 list-none divide-y divide-line-soft p-0" data-testid="overdue-list">
          {rows.map((p) => (
            <li key={p.visitTestId} data-testid="overdue-test" className="flex items-center gap-2 px-4 py-1.5 text-fine text-ink sm:px-6 lg:px-7">
              <span className="w-14 flex-shrink-0 font-bold tabular-nums">{p.ticket || '—'}</span>
              <span className="min-w-0 flex-1">
                <span className="font-semibold">{p.name}</span>
                <span className="text-ink-soft"> · {p.test}</span>
                <span className="text-rose-700"> · {p.past !== null && p.past !== undefined ? `${formatDuration(p.past)} past` : `waiting ${formatDuration(p.waited)}`}</span>
              </span>
              {activeNav !== WORKLIST[p.department] && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  aria-label={`Go to the ${p.label} worklist`}
                  onClick={() => onSelectNav?.(WORKLIST[p.department])}
                  className="flex-shrink-0"
                >
                  <span className="max-sm:hidden">{p.label}</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

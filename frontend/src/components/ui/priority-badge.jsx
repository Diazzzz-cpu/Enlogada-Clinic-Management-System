import React from 'react';
import { cn } from '../../lib/utils';

// [1.202.0] ASAP: the fourth reason ("we prioritize patients with asap request"), set by the desk with a reason.
// [1.204.0] The words live in lib/priority.js, held by a unit test to the server's list of reasons.
import { PRIORITY_LABEL as REASON } from '../../lib/priority';

/**
 * A visit that is a priority in the queue, and why. [1.194.0] RA 9994 (senior citizens), RA 10754
 * (PWDs) and pregnant patients: next as soon as the department is free, ahead of every regular patient
 * waiting. The reason is stamped by the server when the visit joins the queue; nothing here decides it.
 */
export default function PriorityBadge({ reason, note = null, className }) {
  if (!reason || !REASON[reason]) return null;
  return (
    <span
      data-testid="priority-badge"
      data-reason={reason}
      // [1.202.0] Why ASAP, typed by the desk, on hover; the badge itself says that it is ASAP.
      title={note || undefined}
      // [1.203.0] May wrap: kept on one line, "Priority · Senior citizen" widened the Desk's ticket column past 1280 px.
      className={cn('inline-flex max-w-full items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-micro font-bold uppercase leading-tight tracking-wide text-amber-900', className)}
    >
      Priority · {REASON[reason]}
    </span>
  );
}

/**
 * CHANGE 4: where else this visit is due, waiting or done, so two rooms do not call one patient at
 * once. The system does not decide which department goes first.
 */
const DEPT = { Xray: 'X-Ray' };
export function OtherDepartments({ list, department = null }) {
  if (!Array.isArray(list) || list.length === 0) return null;
  // [1.202.0] "Laboratory first... second ultrasound": on the Ultrasound worklist, while the laboratory is
  // still to do. Advice only: nothing is refused.
  const labFirst = department === 'Ultrasound' && list.some((d) => d.department === 'Laboratory' && d.state !== 'done');
  return (
    <span data-testid="other-departments" className="flex flex-wrap items-center gap-1 text-micro text-slate-600">
      {labFirst && (
        <span data-testid="lab-first" className="whitespace-nowrap rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-bold text-amber-900">
          Laboratory first
        </span>
      )}
      <span className="font-semibold">Also:</span>
      {list.map((d) => (
        <span
          key={d.department}
          data-testid="other-department"
          data-state={d.state}
          className={cn('whitespace-nowrap rounded-md border px-1.5 py-0.5 font-semibold',
            d.state === 'done' ? 'border-line bg-slate-50 text-slate-500' : 'border-azure-200 bg-azure-50 text-azure-800')}
        >
          {DEPT[d.department] || d.department} · {d.state === 'done' ? 'done' : 'waiting'}
        </span>
      ))}
    </span>
  );
}

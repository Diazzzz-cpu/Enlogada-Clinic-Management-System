import React from 'react';
import { Clock, Users } from 'lucide-react';
import { cn } from '../../lib/utils';
import { windowLabel, minuteOf, clock } from '../../lib/arrivalWindows';

/**
 * When a patient comes, said the one way the clinic means it. [1.193.0]
 *
 * A booking is for an arrival window (two hours), not a time: patients are served in order of
 * arrival and the queue number is given at the front desk. So this shows the window and that
 * sentence, and never a service time or "arrive 15 minutes before", which promised what the clinic
 * cannot keep. `windowEnd` is the window's end as the API sends it (`window_end`); without it only
 * the start is said ("From 8:00 AM"), never a made-up end. The test hook stays
 * `appointment-scheduled-time`.
 *
 * `stacked` for a card with room; `inline` for a dense list row.
 */
const AppointmentTime = ({
  scheduledTime,
  windowEnd = null,
  variant = 'stacked',
  className,
}) => {
  const start = minuteOf(scheduledTime);
  if (!Number.isFinite(start)) return null;
  const end = minuteOf(windowEnd);
  const label = Number.isFinite(end) ? windowLabel({ start, end }) : `From ${clock(start)}`;
  const sentence = 'Patients are served in order of arrival. Your queue number is given at the front desk.';

  if (variant === 'inline') {
    return (
      <span className={cn('flex flex-wrap items-baseline gap-x-2 gap-y-0.5', className)}>
        <span data-testid="appointment-scheduled-time" className="text-fine font-semibold text-ink">{label}</span>
        <span className="basis-full text-fine text-ink-soft" data-testid="appointment-arrival-note">{sentence}</span>
      </span>
    );
  }

  return (
    <span className={cn('grid grid-cols-1 gap-1 sm:grid-cols-2 sm:gap-4', className)}>
      <span className="flex items-baseline gap-1.5 text-left sm:justify-self-start">
        <Clock className="h-3.5 w-3.5 flex-shrink-0 translate-y-0.5 text-ink-muted" aria-hidden="true" />
        <span>
          <span className="block text-micro font-semibold uppercase tracking-wide text-ink-muted">
            Arrival window
          </span>
          <span data-testid="appointment-scheduled-time" className="block text-note font-bold text-ink">{label}</span>
        </span>
      </span>
      <span className="flex items-baseline gap-1.5 text-left sm:justify-self-end">
        <Users className="h-3.5 w-3.5 flex-shrink-0 translate-y-0.5 text-ink-muted" aria-hidden="true" />
        <span className="block text-fine text-ink-soft" data-testid="appointment-arrival-note">{sentence}</span>
      </span>
    </span>
  );
};

export default AppointmentTime;

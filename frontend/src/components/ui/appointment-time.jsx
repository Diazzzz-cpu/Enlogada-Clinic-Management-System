import React from 'react';
import { Clock, Users, MapPin } from 'lucide-react';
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
 *
 * [1.202.0] A booking holds no place in line, so the time to BE THERE leads, and cannot be missed:
 * `beThereBy` ("HH:MM", the row's `be_there_by`) is drawn large above the window (`be-there-by`), and
 * `arrivalSentence` (the row's `arrival_sentence`, the server's words) explains it.
 */
const AppointmentTime = ({
  scheduledTime,
  windowEnd = null,
  beThereBy = null,
  arrivalSentence = null,
  variant = 'stacked',
  className,
}) => {
  const start = minuteOf(scheduledTime);
  if (!Number.isFinite(start)) return null;
  const end = minuteOf(windowEnd);
  const label = Number.isFinite(end) ? windowLabel({ start, end }) : `From ${clock(start)}`;
  const by = minuteOf(beThereBy);
  const sentence = arrivalSentence
    || 'Booking does not hold a place in line: patients are served in the order they arrive. Your queue number is given at the front desk.';
  const beThere = Number.isFinite(by) ? (
    <span
      data-testid="be-there-by"
      className="flex items-center gap-1.5 rounded-lg border-2 border-brand-500 bg-brand-50 px-2.5 py-1.5 text-left text-brand-800"
    >
      <MapPin className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
      <span className="text-note font-bold">
        Be at the clinic by <span className="text-base font-extrabold tabular-nums">{clock(by)}</span>
      </span>
    </span>
  ) : null;

  if (variant === 'inline') {
    return (
      <span className={cn('flex flex-wrap items-baseline gap-x-2 gap-y-1', className)}>
        {beThere && <span className="basis-full">{beThere}</span>}
        <span data-testid="appointment-scheduled-time" className="text-fine font-semibold text-ink">{label}</span>
        <span className="basis-full text-fine text-ink-soft" data-testid="appointment-arrival-note">{sentence}</span>
      </span>
    );
  }

  return (
    <span className={cn('grid grid-cols-1 gap-1 sm:grid-cols-2 sm:gap-4', className)}>
      {beThere && <span className="sm:col-span-2">{beThere}</span>}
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

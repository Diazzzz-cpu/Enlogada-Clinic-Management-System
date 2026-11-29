import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Megaphone, Pause, Play } from 'lucide-react';
import { formatDateTime } from '../../lib/date';
import { cn } from '../../lib/utils';

/** How long each announcement stays before the next, when there is more than one. */
const ROTATE_MS = 7000;

const prefersReducedMotion = () => typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The clinic's announcements, at the top of the home page's hero. [1.176.0]
 *
 * Explicit, because it is an announcement: a solid card with a megaphone and the word, above the
 * headline where the eye lands first, never a strip of small text. The whole message is shown and
 * wraps (a clinic closure cut short is a wrong closure); when it ends is said under it.
 *
 * More than one is a text carousel: each for seven seconds, pausing while the pointer or keyboard is
 * on it, with a pause button (WCAG 2.2.2), previous and next, and "1 of 2". Someone who asked for
 * less motion is not moved on at all. While it moves by itself it is not announced to a screen
 * reader at every turn; moved by hand, the new one is.
 *
 * @param {{items: Array, className?: string}} props  `items` from useShowingAnnouncements, or one
 *   draft on the management screen's preview
 */
export default function AnnouncementBanner({ items = [], className, preview = false }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(prefersReducedMotion);
  const [held, setHeld] = useState(false);
  const [byHand, setByHand] = useState(false);
  const count = items.length;
  const current = items[Math.min(index, Math.max(0, count - 1))];

  useEffect(() => { if (index >= count) setIndex(0); }, [count, index]);
  useEffect(() => {
    if (count < 2 || paused || held) return undefined;
    const timer = setTimeout(() => { setByHand(false); setIndex((i) => (i + 1) % count); }, ROTATE_MS);
    return () => clearTimeout(timer);
  }, [count, paused, held, index]);

  if (!current) return null;
  const go = (step) => { setByHand(true); setIndex((i) => (i + step + count) % count); };

  return (
    <section
      aria-roledescription={count > 1 ? 'carousel' : undefined}
      aria-label="Clinic announcements"
      data-testid={preview ? 'announcement-preview' : 'announcement-banner'}
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setHeld(false); }}
      className={cn(
        'w-full rounded-2xl border-2 border-amber-600 bg-surface px-4 py-3.5 text-left shadow-float sm:px-5 sm:py-4',
        className
      )}
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-800 sm:h-10 sm:w-10">
          <Megaphone className="h-4 w-4 sm:h-5 sm:w-5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="m-0 text-micro font-bold uppercase tracking-[0.14em] text-amber-800">
            Announcement{count > 1 ? ` · ${index + 1} of ${count}` : ''}
          </p>
          <div aria-live={count > 1 && !byHand ? 'off' : 'polite'} aria-atomic="true">
            <p
              key={current.id ?? index}
              data-testid="announcement-message"
              className="animate-fade-in m-0 mt-1 whitespace-pre-line text-note font-semibold leading-relaxed text-ink [overflow-wrap:anywhere] sm:text-base"
            >
              {current.message}
            </p>
            {current.ends_at && (
              <p className="m-0 mt-1 text-fine text-ink-muted">Until {formatDateTime(current.ends_at)}</p>
            )}
          </div>
        </div>
      </div>
      {count > 1 && (
        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 sm:mt-2">
          <button type="button" onClick={() => go(-1)} aria-label="Previous announcement" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink-soft hover:bg-sunken">
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            aria-label={paused ? 'Play the announcements' : 'Pause the announcements'}
            aria-pressed={paused}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink-soft hover:bg-sunken"
          >
            {paused ? <Play className="h-3.5 w-3.5" aria-hidden="true" /> : <Pause className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <button type="button" onClick={() => go(1)} aria-label="Next announcement" className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-line bg-surface text-ink-soft hover:bg-sunken">
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}

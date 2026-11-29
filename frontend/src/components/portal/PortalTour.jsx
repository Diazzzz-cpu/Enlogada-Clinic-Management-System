import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '../ui/button';
import { stepsOnPage, cardPosition } from '../../lib/portalTour';

const find = (target) => document.querySelector(`[data-tour="${target}"]`);
const visible = (el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
const stillScreen = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The patient portal's guided tour. [1.189.0] Starts by itself on a patient's first sign-in and from
 * "Show me around" in the account menu; `onEnd` runs when it is finished or dismissed (any step).
 *
 * A dimmed screen with the part being described left clear, and a card beside it saying what it is.
 * The card is a modal dialog: focus moves into it and stays there, Escape closes the tour, and each
 * step is announced by its heading. It sits below the part when it fits and above it otherwise, so a
 * tab in the phone's bottom bar is never covered. Reduced motion: nothing slides or scrolls smoothly.
 * No dependency: lib/portalTour.js holds the steps and the placement.
 */
export default function PortalTour({ open, onEnd }) {
  const [steps, setSteps] = useState([]);
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState(null);
  const [pos, setPos] = useState(null);
  const cardRef = useRef(null);
  const nextRef = useRef(null);
  const titleId = useId();
  const textId = useId();

  // The steps whose part is on the page now (the Book button needs a profile, for one).
  useEffect(() => {
    if (!open) return;
    setSteps(stepsOnPage((target) => visible(find(target))));
    setIndex(0);
  }, [open]);

  const step = steps[index];

  const measure = useCallback(() => {
    if (!step) return;
    const el = find(step.target);
    if (!visible(el)) return;
    const r = el.getBoundingClientRect();
    const box = { top: r.top - 6, left: r.left - 6, width: r.width + 12, height: r.height + 12 };
    setRect(box);
    const card = cardRef.current?.getBoundingClientRect() || { width: 352, height: 200 };
    setPos(cardPosition(box, { width: window.innerWidth, height: window.innerHeight }, { width: Math.max(card.width, 280), height: card.height }));
  }, [step]);

  // Bring the part into view, then place the card; again whenever the screen changes.
  useLayoutEffect(() => {
    if (!open || !step) return undefined;
    const el = find(step.target);
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: stillScreen() ? 'auto' : 'smooth' });
    measure();
    const again = () => measure();
    const settle = setTimeout(again, stillScreen() ? 0 : 350);
    window.addEventListener('resize', again);
    window.addEventListener('scroll', again, true);
    return () => {
      clearTimeout(settle);
      window.removeEventListener('resize', again);
      window.removeEventListener('scroll', again, true);
    };
  }, [open, step, measure]);

  // Focus into the card at each step, so a screen reader reads it and the keyboard starts there.
  useEffect(() => {
    if (!open || !step) return undefined;
    nextRef.current?.focus();
    // Once more after the page has settled: a portal still loading can take focus a moment later.
    const again = setTimeout(() => {
      if (!cardRef.current?.contains(document.activeElement)) nextRef.current?.focus();
    }, 300);
    return () => clearTimeout(again);
  }, [open, step]);

  const end = useCallback(() => onEnd?.(), [onEnd]);

  // Escape ends it anywhere; Tab stays inside the card.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); end(); return; }
      if (e.key !== 'Tab' || !cardRef.current) return;
      const items = [...cardRef.current.querySelectorAll('button:not([disabled])')];
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    // A modal keeps focus: anything taking it while the tour is open (the page settling after sign-in)
    // gives it back to the card.
    const onFocusIn = (e) => {
      if (cardRef.current && !cardRef.current.contains(e.target)) nextRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [open, end]);

  if (!open || steps.length === 0 || !step) return null;
  const last = index === steps.length - 1;

  return createPortal(
    <div data-testid="portal-tour" className="fixed inset-0 z-[60]">
      {/* The dim, with the part left clear. Clicking the dim does nothing: the card says how to leave. */}
      <div className="absolute inset-0" aria-hidden="true" />
      {rect && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-xl ring-2 ring-brand-400 motion-safe:transition-all motion-safe:duration-200"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height, boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.55)' }}
        />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={textId}
        data-testid="portal-tour-card"
        data-step={step.target}
        className="absolute flex w-[22rem] max-w-[calc(100vw-1.5rem)] flex-col gap-3 rounded-2xl border border-line bg-surface p-4 shadow-overlay"
        style={pos ? { top: pos.top, left: pos.left } : { top: 12, left: 12, visibility: 'hidden' }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 text-micro font-semibold uppercase tracking-[0.08em] text-slate-500">
              {index + 1} of {steps.length}
            </p>
            <h2 id={titleId} className="m-0 text-lead font-bold text-ink">{step.title}</h2>
          </div>
          <button
            type="button"
            onClick={end}
            aria-label="Skip the tour"
            className="flex h-8 w-8 flex-shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-slate-500 hover:bg-slate-100"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <p id={textId} className="m-0 text-note leading-relaxed text-ink-soft">{step.text}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={end}>Skip the tour</Button>
          <span className="flex gap-2">
            {index > 0 && (
              <Button type="button" variant="outline" size="sm" onClick={() => setIndex((i) => i - 1)}>Back</Button>
            )}
            <Button ref={nextRef} type="button" size="sm" onClick={() => (last ? end() : setIndex((i) => i + 1))}>
              {last ? 'Done' : 'Next'}
            </Button>
          </span>
        </div>
      </div>
    </div>,
    document.body
  );
}

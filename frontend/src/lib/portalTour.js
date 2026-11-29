/**
 * The patient portal's guided tour. [1.189.0] Pure: the steps, and where the card goes.
 *
 * Each step points at a part of the portal marked `data-tour="<target>"`. The tabs are one list that
 * sits in the header on a wide screen and in a bar at the bottom otherwise (PortalLayout), never
 * both, so a tab's mark is on the page once either way. A step whose mark is not on the page is
 * left out rather than pointing at nothing.
 */
export const TOUR_STEPS = [
  { target: 'tab-home', title: 'Home', text: 'Home shows what needs you now: a payment to send, how to prepare for a visit, and your latest results.' },
  { target: 'tab-appointments', title: 'Visits', text: 'Visits lists your bookings and walk-in visits, with the pass you show at the front desk.' },
  { target: 'book', title: 'Booking', text: 'Book a visit to choose a day and the tests you need. It asks who is paying before anything is sent.' },
  { target: 'tab-payments', title: 'Paying', text: 'Pay for a booking from its card on Visits. Your receipts and the payments you sent are kept here.' },
  { target: 'tab-results', title: 'Results', text: 'A released report opens here. A few results are given at the clinic, in person, and are never shown online.' },
  { target: 'tab-profile', title: 'Profile', text: 'Your own details, and the children under 18 you book for. Someone 18 or over has their own account.' },
  { target: 'account', title: 'Your account', text: 'Your account menu has My Account, the text size and the theme. "Show me around" here plays this again.' },
];

/** The steps whose part is on the page, in order. `present(target)` says whether it is. */
export const stepsOnPage = (present) => TOUR_STEPS.filter((s) => present(s.target));

/**
 * Where the card goes, given the highlighted part and the screen, in CSS pixels. Below the part when
 * it fits there, otherwise above it (a tab in the bottom bar), otherwise pinned to the top; centred on
 * the part and kept `margin` inside the screen on both sides.
 *
 * @param {{ top:number, left:number, width:number, height:number }} rect
 * @param {{ width:number, height:number }} viewport
 * @param {{ width:number, height:number }} card
 * @returns {{ top:number, left:number, placement:'below'|'above'|'top' }}
 */
export function cardPosition(rect, viewport, card, { gap = 12, margin = 12 } = {}) {
  const width = Math.min(card.width, viewport.width - margin * 2);
  const centred = rect.left + rect.width / 2 - width / 2;
  const left = Math.max(margin, Math.min(centred, viewport.width - margin - width));
  const below = rect.top + rect.height + gap;
  if (below + card.height <= viewport.height - margin) return { top: below, left, placement: 'below' };
  const above = rect.top - gap - card.height;
  if (above >= margin) return { top: above, left, placement: 'above' };
  return { top: margin, left, placement: 'top' };
}

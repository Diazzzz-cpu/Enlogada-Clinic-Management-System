import { describe, it, expect } from 'vitest';
import { TOUR_STEPS, stepsOnPage, cardPosition } from '../../src/lib/portalTour';

describe('the portal tour', () => {
  it('covers Home, Visits, booking, paying, Results and Profile, in that order, then where to replay it', () => {
    expect(TOUR_STEPS.map((s) => s.title)).toEqual(['Home', 'Visits', 'Booking', 'Paying', 'Results', 'Profile', 'Your account']);
    for (const s of TOUR_STEPS) expect(s.text.length, s.title).toBeLessThan(160);
  });

  it('leaves out a step whose part is not on the page', () => {
    const shown = stepsOnPage((target) => target !== 'book');
    expect(shown.map((s) => s.target)).not.toContain('book');
    expect(shown).toHaveLength(TOUR_STEPS.length - 1);
  });
});

describe('cardPosition', () => {
  const phone = { width: 320, height: 640 };
  const card = { width: 352, height: 180 };

  it('goes below the part when it fits, inside the screen on a 320 px phone', () => {
    const p = cardPosition({ top: 60, left: 250, width: 40, height: 40 }, phone, card);
    expect(p.placement).toBe('below');
    expect(p.left).toBe(12);
    expect(p.left + Math.min(card.width, phone.width - 24)).toBeLessThanOrEqual(phone.width - 12);
  });

  it('goes above a tab in the bottom bar, never under it', () => {
    const p = cardPosition({ top: 590, left: 0, width: 64, height: 50 }, phone, card);
    expect(p.placement).toBe('above');
    expect(p.top + card.height).toBeLessThanOrEqual(590);
  });

  it('pins to the top when neither side has room (a tall card at large text)', () => {
    const p = cardPosition({ top: 200, left: 100, width: 50, height: 40 }, { width: 320, height: 420 }, { width: 300, height: 260 });
    expect(p).toMatchObject({ placement: 'top', top: 12 });
  });

  it('centres on the part on a wide screen', () => {
    const p = cardPosition({ top: 20, left: 600, width: 80, height: 36 }, { width: 1280, height: 800 }, card);
    expect(p.left).toBe(600 + 40 - card.width / 2);
  });
});

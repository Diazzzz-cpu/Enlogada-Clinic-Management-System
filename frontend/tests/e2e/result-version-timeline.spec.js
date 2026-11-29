// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInApi } from './helpers/twoStep.js';

// The amendment chain, made visible. [1.63.0]
//
// [1.15.0] made results versioned — an amendment supersedes rather than overwrites — and shipped
// `GET /results/:visitTestId/versions` returning the whole chain with its reasons and clinicians.
// Nothing on the frontend ever called it. The history was recorded, queryable and invisible, so
// "this says something different from the copy I have" could only be answered from the database.
//
// What these guard is the pair of properties that make a superseded clinical value safe to show
// at all: it is unmistakably marked as withdrawn, and it never reaches the printed copy.

const BACKEND_URL = process.env.E2E_API_URL || 'http://localhost:5000';
const API = `${BACKEND_URL}/api`;
const PASSWORD = 'Password123!';

test.describe('Result version history', () => {
  let ctx;
  let token;

  const auth = () => ({ Authorization: `Bearer ${token}` });

  test.beforeAll(async () => {
    ctx = await request.newContext();
    const res = await signInApi(ctx, `${API}/auth/login`, {
      data: { email: 'lab@enlogada.com', password: PASSWORD },
    });
    expect(res.ok()).toBeTruthy();
    token = (await res.json()).data.token;
  });

  test.afterAll(async () => { await ctx.dispose(); });

  /**
   * A released Laboratory result carrying more than one version, or null. [1.173.0] Preferring one
   * whose replaced version has findings to strike through (the seeded amendment): a report is a
   * file since [1.94.0], so another spec's amended fixture has none, and when it was the newest the
   * timeline had nothing to mark.
   */
  const findAmended = async () => {
    const res = await ctx.get(`${API}/results/released/Laboratory`, { headers: auth() });
    const rows = ((await res.json()).data.released || []).filter((r) => Number(r.version || 1) > 1);
    for (const r of rows) {
      const chain = (await (await ctx.get(`${API}/results/${r.visit_test_id}/versions`, { headers: auth() })).json()).data?.versions || [];
      if (chain.some((v) => !v.is_current && v.findings)) return r;
    }
    return rows[0] || null;
  };

  test('the chain comes back newest-first with exactly one current version', async () => {
    const amended = await findAmended();
    test.skip(!amended, 'Need an amended result — seedDemoScenario creates one.');

    const res = await ctx.get(`${API}/results/${amended.visit_test_id}/versions`, { headers: auth() });
    expect(res.status()).toBe(200);

    const { versions } = (await res.json()).data;
    expect(versions.length).toBeGreaterThan(1);

    // Newest first, so the live report leads. The UI trusts this order for its rail.
    const numbers = versions.map((v) => Number(v.version));
    expect(numbers).toEqual([...numbers].sort((a, b) => b - a));

    // Exactly one current. Two would mean a `WHERE ... is_current` read could return either, which
    // is the invariant the whole versioning design rests on.
    expect(versions.filter((v) => v.is_current)).toHaveLength(1);
    expect(versions[0].is_current, 'the newest version is the current one').toBeTruthy();

    // The superseded rows keep what they said, findings or the report file: that is the point of
    // keeping them.
    expect(versions.some((v) => !v.is_current && (v.findings || v.has_file))).toBeTruthy();
  });

  test('the versions endpoint surfaces the reason, and never puts one on the original', async () => {
    // Looks for a chain that HAS a reason rather than asserting that whichever chain it finds
    // first must have one. [1.94.0]
    //
    // The old form took the first released Laboratory result with more than one version and
    // demanded a reason from it. That is not a property of the system: the database carries
    // chains amended through the API before the rule existed, and chains built by other specs
    // that supersede without one. It passed on luck — which is the same luck [1.70.0] removed
    // from this file's sibling — and started failing the moment the data grew past it.
    //
    // Enforcement is already proven at the API in result-versioning.spec.js: a released result is
    // refused without a reason and accepted with one. What is left for THIS endpoint to prove is
    // that the reason it stored comes back out, and comes back on the right version.
    const released = (await (await ctx.get(`${API}/results/released/Laboratory`, { headers: auth() })).json())
      .data.released || [];
    const chains = released.filter((r) => Number(r.version || 1) > 1);

    let versions = null;
    for (const chain of chains) {
      const res = await ctx.get(`${API}/results/${chain.visit_test_id}/versions`, { headers: auth() });
      const rows = (await res.json()).data.versions || [];
      if (rows.some((v) => (v.amendment_reason || '').trim())) { versions = rows; break; }
    }
    test.skip(!versions, 'Need an amended result carrying a reason — seedDemoScenario creates one.');

    // The reason sits on the version that INTRODUCED the change, not on the one replaced.
    const original = versions.find((v) => Number(v.version) === 1);
    if (original) {
      expect(
        (original.amendment_reason || '').trim(),
        'the original was not an amendment, so it explains nothing'
      ).toBe('');
    }

    const later = versions.filter((v) => Number(v.version) > 1);
    expect(
      later.some((v) => (v.amendment_reason || '').trim()),
      'the version that replaced it must say why'
    ).toBeTruthy();
  });

  test('the history requires results:read — a patient cannot walk the chain', async () => {
    const amended = await findAmended();
    test.skip(!amended, 'Need an amended result.');

    const clientLogin = await signInApi(ctx, `${API}/auth/login`, {
      data: { email: 'client@enlogada.com', password: PASSWORD },
    });
    const clientToken = (await clientLogin.json()).data.token;

    // authorizeStaff — a superseded finding is exactly the thing a patient must not be handed
    // unsupervised, and no permission tick crosses that line.
    const res = await ctx.get(`${API}/results/${amended.visit_test_id}/versions`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    expect(res.status()).toBe(403);
  });

  test('the timeline renders, marks the withdrawn value, and stays off the printed copy', async ({ page }) => {
    const amended = await findAmended();
    test.skip(!amended, 'Need an amended result.');

    await page.goto('/');
    await page.evaluate((t) => localStorage.setItem('token', t), token);
    await page.goto('/');

    await page.getByText('Laboratory History').first().click();

    // Search for the amended test by name rather than hoping it is on page one. [1.70.0]
    // ResultHistoryPanel pages at 10 and the laboratory history is comfortably longer than that,
    // so `locator('tr', { hasText: 'Amended' })` found nothing whenever the amendment was not among
    // the ten most recent — which is how this test failed. It passes today only because the
    // fixture happens to sort first, which is luck rather than a property worth relying on.
    //
    // [1.157.0] Once the screen is really there, and for this patient: the screen arrives after the
    // click, so an unawaited count found no box, and a bare 'tr' then matched the AMENDED column of
    // Today's department table, which vanished a moment later.
    await expect(page.getByRole('heading', { name: 'Laboratory History', level: 1 })).toBeVisible({ timeout: 20000 });
    await page.getByPlaceholder(/search/i).first().fill(amended.last_name);

    const row = page.locator('tbody tr', { hasText: 'Amended' }).filter({ hasText: amended.test_name }).first();
    await expect(
      row,
      `no amended row for ${amended.test_name} — the fixture may have paged out of the history`
    ).toBeVisible({ timeout: 20000 });
    await row.getByRole('button').first().click();

    const timeline = page.getByRole('heading', { name: /Amendment history/i });
    await expect(timeline).toBeVisible({ timeout: 15000 });

    // The live version is labelled, and the older ones are labelled as withdrawn.
    await expect(page.getByText('Current', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Superseded', { exact: true }).first()).toBeVisible();

    // A superseded value is behind one click, and carries its own warning when opened — a reader
    // who scrolled straight to it must know what they are looking at.
    await page.getByRole('button', { name: /Show what it said/i }).last().click();
    await expect(page.getByText(/Superseded — do not act on this/i)).toBeVisible();

    // ── The property that matters most ──────────────────────────────────────────────────────
    // The handed-over copy is the CURRENT report. Printing a withdrawn value beside it is how
    // somebody acts on a figure that was retracted, so the whole timeline is `no-print`.
    const printsTimeline = await page.evaluate(() => {
      const section = [...document.querySelectorAll('section')]
        .find((el) => /Amendment history/i.test(el.textContent || ''));
      return section ? section.classList.contains('no-print') : null;
    });
    expect(printsTimeline, 'the amendment history must never reach the printer').toBe(true);
  });
});

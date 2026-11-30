import React, { useEffect, useMemo, useRef, useState } from 'react';
import { SearchInput } from '../ui/search-input';
import { formatCurrency } from '../../lib/currency';
import { blockedPackages, claimedByPackages } from '../../lib/packageOverlap';
import { blocks, packageSexLimit, sexLimitLabel } from '../../lib/sexLimit';
import { AlertTriangle, ChevronRight, Package } from 'lucide-react';
import { resultReadyWords } from '../../lib/duration';

/**
 * Choosing which tests a visit is for. [1.26.0]
 *
 * Extracted so the front desk and the queue use the same control, and so registering a walk-in
 * can attach tests in the same breath. Reception used to register the patient on one screen, then
 * find that patient again in the queue to attach anything — two screens for one interaction, at
 * the busiest moment of the clinic's day, with a real chance of the second half never happening.
 * A visit with no tests reaches the cashier as a zero bill.
 *
 * ── Three things it does that a bare checkbox list does not ───────────────────────────────────
 * It shows a running total, so reception can answer "how much will this be?" at the desk instead
 * of the patient finding out at the till. It groups by department, because a catalogue of fifteen
 * tests in arbitrary order is a scan every single time. And it surfaces the preparation note for
 * anything selected, so the person handing over the queue ticket is the one who says "come back
 * fasting" — which is far more likely to land than an email.
 *
 * ── Packages [1.45.0] ─────────────────────────────────────────────────────────────────────────
 *
 * The clinic sells five fixed-price bundles, and they sit ABOVE the individual tests here for the
 * same reason they lead the printed sheet: a bundle is the cheaper way to buy the same work, and
 * reception should see it before pricing the components one at a time.
 *
 * A package contributes its own fixed price to the running total, not the sum of its parts — that
 * is the whole point of it, and the total at this desk has to be the number the cashier will ask
 * for. Its components' preparation notes still surface below, because a patient booking Package A
 * needs the full-bladder instruction exactly as much as one booking the ultrasound alone.
 */
const TestPicker = ({
  tests = [],
  selectedIds = [],
  onToggle,
  packages = [],
  selectedPackageIds = [],
  onTogglePackage,
  disabled = false,
  maxHeight = 'max-h-72',
  // [1.167.0] The button that moves the patient on (the booking dialog's Next). On a phone it rides
  // in the running-total bar pinned to the bottom of the screen; from `sm` the dialog shows its own.
  footerAction = null,
  /**
   * Who is reading the preparation notes. [1.80.0] At the desk the receptionist tells the
   * patient before they leave; in the portal the patient is reading them. The same notes,
   * addressed to whoever is holding the screen.
   */
  audience = 'staff',
  /**
   * What the visit already carries, when adding to one. [1.157.0] Those tests and packages are shown
   * as on it rather than offered again, and the total says what the bill would actually gain.
   */
  onVisit = [],
  /**
   * The patient's recorded sex, when known. [1.183.0] A package with a test for the other sex is
   * offered to nobody (it is taken whole or not at all). A single such test is shut for a patient,
   * and at the desk stays open, marked, because the desk may go ahead with a reason the server asks for.
   */
  patientSex = null,
  /**
   * [1.188.0] The patient is under 18. In the patient's own picker a result given at the clinic only
   * (HIV Screening) is shut, and so is every package holding one: for a child it is booked at the desk.
   */
  patientMinor = false,
}) => {
  const [query, setQuery] = useState('');

  /**
   * Which departments are open. [1.54.0]
   *
   * All 65 services used to render expanded inside one 224px scroll box, so booking an X-ray
   * meant scrolling past every blood test in the catalogue. Collapsed by default, a department is
   * one click and the list is four lines instead of sixty-five.
   *
   * A Set of the OPEN ones rather than a boolean per category: categories come from the database
   * and this must not need editing when the clinic adds one.
   */
  const [openCategories, setOpenCategories] = useState(() => new Set());

  /**
   * The first department opens itself, once.
   *
   * Collapsed-everything is right for browsing and wrong for working: reception attaches tests at
   * the counter dozens of times a day, and making them click a header before they can see a single
   * checkbox adds a step to the busiest workflow in the clinic. One department open is a usable
   * list that is still four lines rather than sixty-five.
   *
   * Guarded by a ref rather than by `openCategories.size === 0`, because the two are different
   * questions: the second would re-open the department the moment someone deliberately closed the
   * last open one, which is a control fighting the person using it.
   */
  const autoOpened = useRef(false);
  const [openPackages, setOpenPackages] = useState(() => new Set());
  const togglePackageDetail = (id) =>
    setOpenPackages((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  const toggleCategory = (name) =>
    setOpenCategories((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name); else next.add(name);
      return next;
    });

  const grouped = useMemo(() => {
    const term = query.trim().toLowerCase();
    const matching = term
      ? tests.filter((t) => `${t.name} ${t.category_name}`.toLowerCase().includes(term))
      : tests;

    const byCategory = new Map();
    for (const t of matching) {
      const key = t.category_name || 'Other';
      if (!byCategory.has(key)) byCategory.set(key, []);
      byCategory.get(key).push(t);
    }
    return [...byCategory.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [tests, query]);

  const searching = query.trim().length > 0;

  useEffect(() => {
    if (autoOpened.current || grouped.length === 0) return;
    autoOpened.current = true;
    setOpenCategories(new Set([grouped[0][0]]));
  }, [grouped]);

  const selected = tests.filter((t) => selectedIds.includes(t.id.toString()));
  const selectedPackages = packages.filter((p) => selectedPackageIds.includes(p.id.toString()));

  // Which tests a chosen bundle already contains, and which bundle to name. Booking writes the
  // package's allocated share and SKIPS the loose row for the same test (packages attach first,
  // ON CONFLICT DO NOTHING), so a component offered as a live tick quotes a price the till will
  // never charge: Pelvic Ultrasound + Package A read 1,950 while the visit billed 1,450.
  const coveredBy = new Map();
  for (const p of selectedPackages) {
    for (const t of p.tests || []) {
      const key = t.id.toString();
      // First bundle wins where two share a component. Arbitrary but stable, and the total is the
      // same either way — what it decides is only which name the chip prints.
      if (!coveredBy.has(key)) coveredBy.set(key, p.name);
    }
  }

  // [1.157.0] Two packages sharing a test cannot both be on a visit, and the picker says so at the
  // tick: all five of the clinic's share six tests, and ticking them quoted ₱9,490 for a ₱3,214.40 bill.
  const blocked = blockedPackages({ packages, selectedPackageIds, onVisit });
  const alreadyOnVisit = new Set((onVisit || []).map((line) => line.test_id?.toString()));

  // Ticked, not already inside a chosen bundle, and not already on the visit: the only tests the
  // total may add on top.
  const billable = selected.filter((t) => !coveredBy.has(t.id.toString()) && !alreadyOnVisit.has(t.id.toString()));

  // The package contributes its fixed price, never the sum of its components — and a component
  // already inside one contributes nothing further. A test the visit has on its own stops being
  // charged once a chosen package takes it over.
  const total =
    billable.reduce((sum, t) => sum + parseFloat(t.price || 0), 0) +
    selectedPackages.reduce((sum, p) => sum + parseFloat(p.price || 0), 0) -
    claimedByPackages({ packages, selectedPackageIds, onVisit });

  // Preparation from both, de-duplicated by test id: booking Package A and a Pelvic Ultrasound
  // separately must not print the same "do not empty your bladder" line twice.
  const preparation = useMemo(() => {
    const byId = new Map();
    for (const t of selected) if (t.preparation) byId.set(t.id, t);
    for (const p of selectedPackages) {
      for (const t of p.tests || []) if (t.preparation) byId.set(t.id, t);
    }
    return [...byId.values()];
  }, [selected, selectedPackages]);

  // [1.167.0] The patient's picker on a phone: one list, edge to edge, rows split by lines, and no
  // box scrolling inside the dialog's own scroll. Reception's picker (and every picker from `sm`)
  // is unchanged. Each piece below is `phone(...)`, which adds its classes only for the patient.
  const phone = (cls) => (audience === 'patient' ? cls : '');

  // [1.173.0] On a phone the total bar is pinned, and the preparation note came after it: scrolled to
  // the end, "Before your visit" sat below Next, the button a patient taps before reading on. There
  // the note is ordered above the bar; the desktop order is unchanged.
  const pinned = !!footerAction && audience === 'patient';
  return (
    <div className={pinned ? 'space-y-2 max-sm:flex max-sm:flex-col max-sm:gap-2 max-sm:space-y-0' : 'space-y-2'}>
      {/* Only once the catalogue is long enough that scanning it is work. */}
      {tests.length > 8 && (
        <SearchInput
          placeholder="Filter tests…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          disabled={disabled}
        />
      )}

      {/* Packages lead, as they do on the clinic's own sheet. Outside the scrolling list so a
          bundle is never scrolled past on the way to pricing its parts individually. */}
      {packages.length > 0 && (
        <div className="space-y-1.5">
          <p className="m-0 px-1 text-micro font-semibold uppercase tracking-[0.08em] text-slate-500">
            Prenatal packages
          </p>
          {/* [1.202.0] The clinic: the packages are "for pregnant patients only". */}
          <p data-testid="prenatal-package-note" className="m-0 px-1 text-fine leading-snug text-slate-600">
            For pregnant patients. Bring your prenatal book.
          </p>
          {/* The rule, once, however many packages it stops. */}
          {[...blocked.values()].some((b) => b.kind === 'shares') && (
            <p data-testid="package-rule" className="m-0 px-1 text-fine leading-snug text-slate-600">
              Packages that share tests cannot go together: each is one fixed price, and a test is sold under one of them only.
            </p>
          )}
          <div className={phone('space-y-1.5 max-sm:-mx-4 max-sm:space-y-0 max-sm:divide-y max-sm:divide-line-soft max-sm:border-y max-sm:border-line-soft') || 'space-y-1.5'}>
          {packages.map((p) => {
            const block = blocked.get(p.id.toString());
            const pkgLimit = p.sexLimit ?? packageSexLimit(p.tests, p.ownSexLimit).limit;
            const limitedTests = (p.tests || []).filter((t) => blocks(t.sexLimit, patientSex));
            const sexBlock = blocks(pkgLimit, patientSex);
            const ticked = selectedPackageIds.includes(p.id.toString());
            // Shut, but a tick made before the patient's sex was known can still be taken off.
            // [1.188.0] A clinic-only test inside, for a child, from the patient's own picker.
            const deskOnly = patientMinor && audience === 'patient' && (p.tests || []).some((t) => t.clinicOnly);
            const shut = Boolean(block) || ((sexBlock || deskOnly) && !ticked);
            return (
            <div
              key={p.id}
              data-testid="picker-package"
              data-package-code={p.code}
              data-sex-limit={pkgLimit || undefined}
              className={`overflow-hidden rounded-lg border border-azure-200 transition-colors ${block || sexBlock ? 'bg-slate-50' : 'bg-azure-50/50 hover:border-azure-300'} ${phone('max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent')}`}
            >
              {/* ONE row per bundle. [1.54.0] Spelling out every component inline, five packages
                  of six-to-nine tests each filled the picker before the individual list began —
                  which is the "scroll past everything to reach the tests" complaint. Name, size
                  and price on one row keeps every bundle visible, because a package is the cheaper
                  way to buy the same work and has to stay discoverable; the components are one
                  click away for the patient who wants to check what is covered.

                  The disclosure control is a SIBLING of the label, not a child: a <button> inside
                  a <label> also toggles that label's checkbox, so opening the details would have
                  silently added the package to the booking.

                  The name WRAPS rather than truncating. On a 360px phone `truncate` cut every
                  bundle to "Package…", and five identical rows cannot be told apart. The count
                  takes its own line under the name; `items-start` keeps the checkbox, price and
                  chevron level with the first line when the name runs to two. */}
              <div className={`flex items-start gap-2 pr-2 ${phone('max-sm:pr-3')}`}>
                <label className={`flex min-w-0 flex-1 items-start gap-2 p-2.5 sm:gap-3 ${phone('max-sm:gap-3 max-sm:px-4 max-sm:py-3')} ${shut ? 'cursor-default opacity-60' : 'cursor-pointer'}`}>
                  <input
                    type="checkbox"
                    checked={ticked || block?.kind === 'on-visit'}
                    onChange={() => onTogglePackage?.(p.id.toString())}
                    disabled={disabled || shut}
                    className="mt-0.5 rounded text-azure-600 focus:ring-azure-500"
                  />
                  <Package className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-azure-600" aria-hidden="true" />
                  {/* The name wraps between words, never inside one (break-normal). On a 320 px phone at
                      130% text the price beside it left the name narrower than "Package", and
                      break-words cut it to "Pack / age"; below sm the price goes under the name, beside
                      the test count, so the name has the row. */}
                  <span className="flex min-w-0 flex-1 flex-col max-sm:gap-0.5 sm:flex-row sm:items-start sm:gap-3">
                    <span data-testid="package-name" className={`min-w-0 flex-1 break-normal text-xs font-bold leading-snug text-slate-800 ${phone('max-sm:text-sm')}`}>
                      {p.name}
                      <span className="block text-meta font-medium text-slate-500">
                        {(p.tests || []).length} tests
                      </span>
                    </span>
                    <span className={`flex-shrink-0 text-xs font-extrabold tabular-nums text-azure-700 ${phone('max-sm:text-sm')}`}>
                      {formatCurrency(p.price)}
                    </span>
                  </span>
                </label>
                <button
                  type="button"
                  onClick={() => togglePackageDetail(p.id.toString())}
                  aria-expanded={openPackages.has(p.id.toString())}
                  aria-label={`What is included in ${p.name}`}
                  className="mt-1.5 flex h-6 w-6 flex-shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-azure-600 transition-colors hover:bg-azure-100"
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 transition-transform duration-200 ${openPackages.has(p.id.toString()) ? 'rotate-90' : ''}`}
                    aria-hidden="true"
                  />
                </button>
              </div>
              {/* Says why, as a covered test does below: a control merely dead reads as broken. Under
                  the row rather than beside the price, so on a phone it is a line and not a column. */}
              {block && (
                <p data-testid="package-blocked" className={`m-0 px-2.5 pb-2 text-meta font-medium leading-snug text-slate-600 ${phone('max-sm:px-4 max-sm:pl-[3.25rem]')}`}>
                  {block.kind === 'on-visit' ? 'Already on this visit' : `Shares tests with ${block.withName}`}
                </p>
              )}
              {!block && !sexBlock && deskOnly && (
                <p data-testid="package-desk-only" className={`m-0 px-2.5 pb-2 text-meta font-medium leading-snug text-slate-600 ${phone('max-sm:px-4 max-sm:pl-[3.25rem]')}`}>
                  Booked at the clinic for a patient under 18: it includes {(p.tests || []).filter((t) => t.clinicOnly).map((t) => t.name).join(', ')}, whose result is given in person. Book the package at the front desk, or choose its other tests here one at a time.
                </p>
              )}
              {!block && sexBlock && (
                <p data-testid="package-sex-limit" className={`m-0 px-2.5 pb-2 text-meta font-medium leading-snug text-slate-600 ${phone('max-sm:px-4 max-sm:pl-[3.25rem]')}`}>
                  {sexLimitLabel(pkgLimit)} only{limitedTests.length ? `: it includes ${limitedTests.map((t) => t.name).join(', ')}` : ''}. A package is taken whole, so choose its tests one at a time.
                </p>
              )}
              <div className="disclosure" data-open={openPackages.has(p.id.toString())}>
                <div>
                  <p
                    inert={!openPackages.has(p.id.toString())}
                    className={`m-0 border-t border-azure-200/70 px-2.5 py-1.5 text-fine leading-snug text-slate-600 ${phone('max-sm:border-0 max-sm:px-4 max-sm:pb-3 max-sm:pl-[3.25rem] max-sm:pt-0')}`}
                  >
                    {(p.tests || []).map((t) => t.name).join(', ')}
                  </p>
                </div>
              </div>
            </div>
            );
          })}
          </div>
        </div>
      )}

      <div className={`${maxHeight} space-y-3 overflow-y-auto rounded-xl border border-line bg-slate-50/70 p-3 ${phone('max-sm:-mx-4 max-sm:max-h-none max-sm:space-y-0 max-sm:overflow-visible max-sm:rounded-none max-sm:border-0 max-sm:bg-transparent max-sm:p-0')}`}>
        {grouped.length === 0 ? (
          <p className="m-0 py-3 text-center text-fine text-slate-400">No test matches that.</p>
        ) : (
          grouped.map(([category, items]) => {
            // Searching forces every department open. A filter that leaves its own matches hidden
            // behind a collapsed header reads as "no results" — the search would be lying.
            const open = searching || openCategories.has(category);
            const chosen = items.filter((t) => selectedIds.includes(t.id.toString())).length;
            const panelId = `testpicker-${category.replace(/\W+/g, '-').toLowerCase()}`;

            return (
              <div key={category} className={`overflow-hidden rounded-lg border border-line bg-surface ${phone('max-sm:overflow-visible max-sm:rounded-none max-sm:border-0')}`}>
                <button
                  type="button"
                  onClick={() => toggleCategory(category)}
                  aria-expanded={open}
                  aria-controls={panelId}
                  disabled={searching}
                  // [1.167.0] On the patient's phone a department's heading stays at the top while its tests scroll under it.
                  // [1.174.0] -top-5, not top-0: the scroll container is the booking dialog, whose max-sm:pt-5
                  // (BookingDialog) a sticky element stops at, so at top-0 it rested 20px down with rows
                  // showing through above it. The same compensation as the total bar's -bottom-4.
                  className={`flex w-full cursor-pointer items-center gap-2 border-0 bg-surface px-2.5 py-2 text-left transition-colors hover:bg-slate-50 disabled:cursor-default ${phone('max-sm:sticky max-sm:-top-5 max-sm:z-10 max-sm:border-y max-sm:border-solid max-sm:border-line-soft max-sm:bg-sunken max-sm:px-4 max-sm:py-2.5')}`}
                >
                  <ChevronRight
                    className={`h-3.5 w-3.5 flex-shrink-0 text-slate-400 transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
                    aria-hidden="true"
                  />
                  <span className="flex-1 text-micro font-semibold uppercase tracking-[0.08em] text-slate-600">
                    {category}
                  </span>
                  {/* How many are picked in here, so a COLLAPSED department still reports itself.
                      Without it, closing a section hides the fact that you chose something in it. */}
                  {chosen > 0 && (
                    <span className="rounded-md bg-brand-100 px-1.5 py-px text-micro font-bold tabular-nums text-brand-700">
                      {chosen} picked
                    </span>
                  )}
                  <span className="text-micro font-medium tabular-nums text-slate-400">{items.length}</span>
                </button>

                {/* Always rendered, height-animated. Unmounting on close is instant and jarring,
                    and it also throws away the checkbox DOM every time a department is collapsed. */}
                <div className="disclosure" data-open={open}>
                  <div>
                    {/* inert, not hidden. `hidden` is display:none, which removes the height the
                        animation needs to travel to — the section would jump rather than open.
                        `inert` leaves the layout intact and takes the checkboxes out of the tab
                        order and the accessibility tree, which is the part that actually matters
                        when a collapsed section is still in the DOM. */}
                    <div id={panelId} inert={!open} className={`space-y-1 border-t border-line p-2 ${phone('max-sm:space-y-0 max-sm:divide-y max-sm:divide-line-soft max-sm:border-t-0 max-sm:p-0')}`}>
                    {items.map((t) => {
                      // The bundle that already covers it, if any — the chip's text and the reason
                      // the control is inert.
                      const inPackage = coveredBy.get(t.id.toString());
                      const onThisVisit = alreadyOnVisit.has(t.id.toString());
                      // [1.183.0] For the other sex: shut for a patient (a tick already made can come
                      // off), marked at the desk, which may go ahead with a reason.
                      const sexBlock = !onThisVisit && blocks(t.sex_limit, patientSex);
                      const sexShut = sexBlock && audience === 'patient' && !selectedIds.includes(t.id.toString());
                      // [1.188.0] Given at the clinic only, for a child: booked at the desk.
                      const deskOnly = !onThisVisit && patientMinor && audience === 'patient' && Boolean(t.release_in_person_only);
                      const shut = !!inPackage || onThisVisit || sexShut || (deskOnly && !selectedIds.includes(t.id.toString()));
                      return (
                      <label
                        key={t.id}
                        data-sex-limit={t.sex_limit || undefined}
                        className={`flex items-center gap-3 rounded-lg border border-line bg-surface p-2 text-xs transition-colors ${phone('max-sm:rounded-none max-sm:border-0 max-sm:px-4 max-sm:py-3 max-sm:text-sm')} ${
                          shut
                            ? 'cursor-default opacity-60'
                            : 'cursor-pointer hover:border-brand-300 hover:bg-brand-50/40'
                        }`}
                      >
                        <input
                          type="checkbox"
                          // Shown ticked because the patient IS getting it. The tick is never
                          // cleared: a component covered by a bundle they later remove has to come
                          // back, rather than the bundle silently discarding an earlier choice.
                          checked={!!inPackage || onThisVisit || selectedIds.includes(t.id.toString())}
                          onChange={() => onToggle(t.id.toString())}
                          disabled={disabled || shut}
                          className="rounded text-brand-600 focus:ring-brand-500"
                        />
                        {/* [1.174.0] The name wraps; the chip and the price never shrink or break. A
                            chip that does not fit beside the name moves beneath it, whole: it read
                            "in / Package / A" on three lines beside a long name on a phone. */}
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="flex min-w-0 flex-col">
                              <span className="min-w-0 font-bold text-slate-800 [overflow-wrap:anywhere]">{t.name}</span>
                              {/* [1.202.0] How long until its result: "usually", "about", never a promise. */}
                              {t.result_minutes ? (
                                <span data-testid="picker-result-time" className="text-micro font-medium text-slate-500">
                                  Result {resultReadyWords(t.result_minutes).toLowerCase()}
                                </span>
                              ) : null}
                            </span>
                            {/* Naming the bundle is the point. A control that is merely dead reads
                                as broken; one that says which package covers it reads as handled,
                                and answers "why can I not tick this" without anyone asking. */}
                            {inPackage && (
                              <span data-testid="picker-chip" className="flex-shrink-0 whitespace-nowrap rounded-md bg-brand-100 px-1.5 py-px text-micro font-bold text-brand-700 sm:ml-auto">
                                in {inPackage}
                              </span>
                            )}
                            {onThisVisit && !inPackage && (
                              <span data-testid="picker-chip" className="flex-shrink-0 whitespace-nowrap rounded-md bg-brand-100 px-1.5 py-px text-micro font-bold text-brand-700 sm:ml-auto">
                                on this visit
                              </span>
                            )}
                            {deskOnly && !inPackage && (
                              <span data-testid="picker-desk-only" className="flex-shrink-0 whitespace-nowrap rounded-md bg-slate-100 px-1.5 py-px text-micro font-bold text-slate-700 sm:ml-auto">
                                Booked at the clinic
                              </span>
                            )}
                            {sexBlock && !inPackage && (
                              <span data-testid="picker-sex-limit" className="flex-shrink-0 whitespace-nowrap max-sm:max-w-full max-sm:whitespace-normal rounded-md bg-amber-100 px-1.5 py-px text-micro font-bold text-amber-900 sm:ml-auto">
                                {sexLimitLabel(t.sex_limit)}{audience === 'patient' ? '' : ': needs a reason'}
                              </span>
                            )}
                          </span>
                          <span data-testid="picker-price" className="flex-shrink-0 whitespace-nowrap font-extrabold tabular-nums text-slate-900">{formatCurrency(t.price)}</span>
                        </span>
                      </label>
                      );
                    })}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* The running total. Reception can quote it across the desk rather than the patient
          discovering the number at the till. */}
      {/* [1.167.0] On the patient's phone the total is pinned to the bottom of the screen, with
          the button that moves on beside it, so neither is under the whole catalogue. */}
      <div className={`flex items-center justify-between rounded-lg bg-sunken px-3 py-2 ${pinned ? 'max-sm:order-2' : ''} ${footerAction ? phone('max-sm:sticky max-sm:-bottom-4 max-sm:z-10 max-sm:-mx-4 max-sm:flex-wrap max-sm:gap-x-3 max-sm:gap-y-2.5 max-sm:rounded-none max-sm:border-t max-sm:border-line max-sm:bg-surface max-sm:px-4 max-sm:py-3') : ''}`}>
        <span className="text-fine font-medium text-slate-500">
          {billable.length === 0 && selectedPackages.length === 0
            ? 'Nothing selected'
            : [
                selectedPackages.length
                  ? `${selectedPackages.length} package${selectedPackages.length === 1 ? '' : 's'}`
                  : null,
                billable.length
                  ? `${billable.length} test${billable.length === 1 ? '' : 's'}`
                  : null,
              ].filter(Boolean).join(' + ') + ' selected'}
        </span>
        <span data-testid="picker-total" className="text-note font-extrabold tabular-nums text-slate-900">{formatCurrency(total)}</span>
        {footerAction && <div className="hidden basis-full max-sm:block [&>button]:w-full">{footerAction}</div>}
      </div>

      {/* Preparation. At the desk, the person handing over the queue ticket saying "come back
          fasting" lands far better than the same sentence in an email; in the portal the patient
          reads it themselves, so it is addressed to them. [1.80.0] */}
      {preparation.length > 0 && (
        <div className={`space-y-1 rounded-lg bg-amber-50 px-3 py-2 ring-1 ring-inset ring-amber-200 ${pinned ? 'max-sm:order-1' : ''}`}>
          <p className="m-0 flex items-center gap-1.5 text-fine font-semibold text-amber-900">
            <AlertTriangle className="h-3 w-3 flex-shrink-0" />
            {audience === 'patient' ? 'Before your visit' : 'Tell the patient before they leave'}
          </p>
          <ul className="m-0 list-disc space-y-0.5 pl-5 text-fine leading-relaxed text-amber-800">
            {preparation.map((t) => (
              <li key={t.id}><strong>{t.name}</strong> — {t.preparation}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export default TestPicker;

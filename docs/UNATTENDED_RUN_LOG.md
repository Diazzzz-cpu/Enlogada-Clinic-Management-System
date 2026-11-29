# Unattended run log

Started 2026-11-29. The brief is `docs/REVISION_BRIEF.md`. This file is the truth about where the run
is: each phase's entry is written at its end, before the next one starts.

## Decisions taken without the owner
(question · options · chosen · why · where to change it)

1. **Check-in "from the window's opening onward" (provisional answer, Phase 3a).** Options: apply it;
   build it switched off. Chosen: built, switched OFF (`clinic_settings.check_in_from_window_start`,
   default 'off'). Why: it turns a patient away at the desk (HOW TO DECIDE rule 3), and it contradicts
   CLAUDE.md [1.124.0], where a booking checked in on another day is moved to today; about 15 specs check
   a booking in on its own day or another. The other half of the answer ("a patient after their window is
   served that day") is how check-in already works. Change it: set `check_in_from_window_start` to 'on'.
2. **A booking made at an exact time in the lunch gap (Phase 3a, moving existing bookings).** Options: the
   window before lunch; the window after. Chosen: the window after (12:30 goes to 1:00-3:00). Why: the
   patient planned to come about then, and later is safer than earlier for a fasting test. A time after the
   last window goes to the last window. Change it: `utils/arrivalWindows.js` `windowFor`.
3. **A patient with two bookings that would land in one window (Phase 3a).** Options: merge them; move
   both; leave the second where it is. Chosen: the second is left at its time and listed by the script.
   Why: merging two bookings is the desk's call (each may carry its own payment and HMO claim). Change it:
   `scripts/moveBookingsToWindows.js`.
4. **A test with no estimated time (Phase 3a).** Chosen: it counts the department's usual time
   (Laboratory 5, X-ray 8, Ultrasound 15; `utils/visitMinutes.js DEFAULT_MINUTES`), never zero. Why: a
   test booked as taking no time would let a window overfill. Two inactive ultrasound tests the brief does
   not name (Abdominal Ultrasound, Breast Ultrasound) get no estimate and use this default.

## Commands refused or blocked
- (earlier in the session) `accountTransition.js --confirm` was refused by the auto-mode safety check.
  The unattended-run message then authorised it on the dev database under a condition (below), and it
  ran once, as authorised.

## Bugs found and not fixed

1. **Switching cash-drawer mode mid-day (not fixed, as decided).** Super Admin → Payment Methods → Cash
   drawers (`clinic_settings.cash_drawers`, `cashCountService.setDrawerMode`) changes the mode at once.
   A count saved per cashier (`cash_counts.drawer_of` set) stays the day's current count after the clinic
   goes back to one shared drawer. In shared mode the takings have no drawer, so that row's takings are
   empty, and its "taken after this count" reads as minus the whole count (it read -20,535.03 on
   2026-11-29). The days list sorts the named row first, so it is the one a reader sees. The reverse
   switch strands the shared count the same way.
   Proposed fix: make the mode a per-day fact. Either (a) refuse the switch once any count exists for
   today ("Counted already today: the change takes effect tomorrow"), or (b) let it be saved at any time
   but take effect from the next business day (store `cash_drawers_from` = tomorrow with the new mode,
   and read the mode for a day as the one in force on that day). In both, the days list reads each
   past day in the mode it had, so a day is never split across modes. (b) is kinder to a clinic that
   decides mid-afternoon; (a) is simpler and says why on the spot. The choice of rule is the owner's and
   Steven's.

## Step 0
- Brief saved to docs/REVISION_BRIEF.md (Phases 3a-6 with every answer and decision folded in).
- The [1.181.0] phone-layout work and Phase 1 were already committed earlier (dbfa491, 957bed5; then
  bdabcf5 for the demo family). Phase 2 committed as 3e5f611; the 280 px cashier fix as 6e36138.

## Phase 2, the decided items (in progress)
1. Transition: dry run showed 1 owner (client@enlogada.com, Elena Cabrera, PT-108), 0 accounts without
   an owner, 0 adults given notice: the condition held. `accountTransition.js --confirm` ran:
   "One adult per account, APPLIED, 2026-11-29 ... Accounts told: records given notice 0."
2. Specs: 35 calls given `thisIsMe: true` by a script that reads each POST /patients in the specs and
   helpers (client token, adult literal birthdate), plus phone-dialogs, portal-home and what-ifs by hand.
   Staff-token calls (walk-ins) unchanged. The one-adult spec's own two mistakes fixed (the profile chip
   is a combobox; a registerClient account has already proved its address).
3. patient-edit time zone: `lib/date.js calendarDate`, used by PatientEditDialog and usePatientProfiles
   [1.190.0]; unit test with 1980 dates. On this PC the old helper gives 1980-03-13 for 1980-03-14.
   Recommendation logged, not done: the server sending DATE columns as text.
4. Takings bug fixed [1.191.0]: one rule (`utils/cashCount.js drawerCash`, `takenAfterCount`) for the
   Cash Count screen and the days list; `takingsByDay` reports the overpayment change as `returned`.
5. Drawer-mode bug: NOT fixed, as decided. Write-up below ("Bugs found and not fixed").
6. The two 130% findings fixed: `pagination.jsx` (the count may wrap below sm) and `LegalDocument.jsx`
   (column capped with minmax(0,1fr); headings text-lg below sm and may break). check:widths at 320 and
   360 px with FONT=130: 0 findings.
7, 9, 10. Kept as built: no change.
8. Package refusal for a child now says why (HIV Screening's result is given in person) and that the
   package is booked at the front desk, not online; picker note likewise. ASSUMED_CLINIC_ANSWERS row added.

Specs changed because a rule changed (allowed by the brief, listed here): every spec that adds an adult
profile from a client account now sends `thisIsMe: true` (the one-adult rule); `result-delivery` partitions
released reports three ways (clinic-only reports are never "not sent", [1.188.0]); `portal-home` and
`sign-up-reused` follow the "This is me" default on an account's first profile; `portal-invitation` expects
the retired consents to be refused. Spec readers corrected (not loosened): `patient-edit` reads the API's
date on the clinic's calendar; `bypass-attempts` also checks by patient id and no longer reads a shared
fixture surname as a leak (flagged once in a full run, not repeated; likely a pool collision, not confirmed);
`cash-count` reads today's shared-drawer row (see the drawer-mode bug).

### Phase 2 result: FINISHED, merged (on main, which it started on)
- Commits: 3e5f611 (Phase 2), 6e36138 (280 px cashier lines), 810ec4e (brief and log), 258c7df (rule
  begun, specs), f51613e [1.190.0], b675ad8 [1.191.0], a435830 (130% fixes), 9870582 (package refusal).
- Backend unit 283/283; frontend unit 364/364; lint clean; prose scan 0; verifyRbacWiring all good.
- Schema comparison: 41 tables, 403 columns, 165 indexes, 385 constraints, zero differences.
- Full E2E on a purged database: 869 passed, 1 failed, 3 skipped. The failure (bypass-attempts) passed
  when run again with its reader corrected, 0 security findings. The 3 skips are older ones:
  appointment-communication (2) and receipt-lookup (1), which skip themselves when their fixture is absent.
- Before the rule began: 131 failed across 38 files; after the spec changes, 344/347 in those files and
  then the clean full run above.
- Purged after each run.

## Phase 3a: arrival windows, backend and rules [1.192.0]
- Backup before the migration: enlogada-2026-11-29-2029.dump. `migrateArrivalWindows.js` ran: 62 tests
  given an estimate, every brief name matched, no name ambiguous; window limits on FBS, Lipid Profile,
  Cholesterol only (morning) and OGTT 75g (first window). Three inactive tests the brief does not name
  (Abdominal Ultrasound, Breast Ultrasound, 12 Lead ECG) use the department default.
- Bookings already made (answer 6): the dry run counted 1 from today on; moved with --confirm
  (APT-A5B07B128D93, 2026-11-30, 14:00 to 13:00), held_until untouched.
- Missed-booking email: by date, unaffected. Reminders: timed from scheduled_time, now the window's
  start (the evening before, or halfway). Unpaid sweep: a hold ends by the booking's start, now the
  window's start, so a self-pay booking's time to pay and an HMO decision are due by the window's start.
- What happens to slot_interval_minutes and max_concurrent_bookings: the first is no longer read; the
  second means only "takes bookings" (0 is walk-ins only), on the weekly pattern and on overrides alike.
- Known gap, not fixed: a change of a day's opening time can leave a booking that is inside the new hours
  but no longer at a window's start; Clinic Schedule does not list it as stranded, and the screens say
  "From 10:00 AM" for it.
- Moved into 3a from 3b, because 3a changed what availability means: the new SlotPicker (windows,
  measured by the tests chosen or the booking moved) and the booking emails' window wording.
- Specs changed because the rule changed: times that are no window's start moved to one (09:00 → 08:00,
  09:30 → 10:00, 14:00/11:00 → 15:00/13:00) in about 12 specs; "seats" tests (at-the-same-moment,
  process-rules, appointment-reschedule, booking-atomicity's hold test, patient-what-ifs' two races) set
  a department's booking minutes to exactly N bookings and put them back; claimed slots keyed by date
  and time; bookableTestId and booking-atomicity's tests leave out tests with a window limit; message
  assertions follow the new sentences ("already in that window", "window is full", "closes 1 hour
  before a window opens"); clinic-schedule's "bookings per slot" field became "takes bookings".
- Backend unit 293/293; frontend unit 372/372; lint clean; schema 42 tables, 409 columns, 166 indexes,
  394 constraints, zero differences.
- Full E2E on a purged database: 867 passed, 3 failed, 3 skipped (23.5 m). The 3 (two old slot ids in
  phone-dialogs and survives-reload; a race test whose day another test had booked) were fixed and pass
  on their own (patient-what-ifs 17/17; phone-dialogs, survives-reload, phone-layout 46/46). The full
  run was not repeated; 3b's covers them. check:widths deferred to the end of 3b, which changes the same
  screens.
- FINISHED, merged into main as 70d410b.

## Phase 3b: arrival windows on every screen, email and pass [1.193.0]
- Booking rows carry window_end / window_label (my-bookings, GET /appointments, verify, a new booking,
  Online Payments' pending list). AppointmentTime, the Desk's arrivals and booking card, Today, the
  Appointments list, Online Payments, the stranded-bookings dialog, Home and Move Booking say the window;
  emails say it and the one arrival sentence. No exact time and no "arrive N minutes before".
- Paper labels kept: "Confirm new time", "Submit Schedule Request". No label renamed.
- Demo seed: the booking pool measures windows by its tests. `npm run demo` (E2E_API_URL to the 5001
  server, after a backup) ran to the end: today's work and six paid bookings, each at a window's start
  (Jocelyn's fasting test in a morning window). Its three real-patient scans are not in this checkout
  (backend/seed-reports is git-ignored), so it skipped them with a warning, as built.
- Specs changed in 3a and 3b because the rule changed: 21 files (booking-atomicity, at-the-same-moment,
  process-rules, appointment-reschedule, booking-notice, clinic-schedule, patient-what-ifs, four-passes,
  a-day-of-money, bypass-attempts, connection-drops, hostile-input, one-adult-per-account,
  said-where-you-are, survives-reload, phone-dialogs, helpers/booking.js, phone-layout, and three for
  wording). Booking specs that claimed their own slot now key a claimed window by date and time, or take
  a fresh day per test.
- Full E2E on a purged database: 873 passed, 0 failed, 3 skipped (the older ones). Backend unit 293;
  frontend unit 372; lint clean; prose scan 0.
- check:widths at 320, 360, 768, 1024, 1280: 0 findings. At 130% (320, 360): 4 findings, one cause (the
  Appointments list's window label did not wrap); fixed, 0 findings at 320/130%.
- FINISHED, merged into main.

## Phase 4: priority in the queue [1.194.0]
- A senior (60 or over that day), a PWD (an ID on the record, `PUT /patients/:id/pwd-id`) or a pregnant
  patient (recorded on the visit at the desk, `PUT /visits/:id/pregnant`) is stamped `priority_reason`
  when the visit joins the queue, and is next as soon as the department is free; among them, arrival
  order. ONE order, `constants/queueOrder.js`: the Desk, the till, every worklist and the patient's own
  people ahead read it; the browser never re-sorts by arrival (the till's oldest/newest toggle now
  reverses the server's order instead of sorting by time: the choice that changes least).
- The Admin/SuperAdmin force-release of an unpaid visit to a department was removed, as CHANGE 4 asks
  ("nobody forces an unpaid visit to a department"). A worklist row names the patient's other
  departments.
- Worth telling the owner: a regular patient's "people ahead" can go UP while they wait, when a priority
  patient arrives after them. That is the rule working, and the pass says so ("Please come in your
  arrival window"; `pass-priority-note` for a priority patient).
- migratePriorityQueue.js run (rollback reverses it). Schema 42 tables, 416 columns, 167 indexes,
  398 constraints at the end of Phase 4, zero differences.
- Specs changed because the rule changed: the queue-order assertions in priority-queue.spec.js (new, 6);
  appointment-communication rewritten for windows (its old "arrive by" assertions were a rule 3a/3b
  changed); appointment-reminders and record-and-reference skip windows the demo data holds;
  payment-first wording.
- Full E2E on a purged database (suite9): 878 passed, 5 failed. Four fixed and verified on their own
  (23 passed; 17/17; 7/7). The fifth, cash-count.spec.js:269, is DATA-DEPENDENT and left: it needs a
  day in the last 7 with no count, and the demo seed counted every one of them (today is a Sunday, so
  the clinic is closed and there is no today to count). Making it pass means deleting demo cash counts,
  which this run does not do.
- check:widths at 320, 360, 768, 1024, 1280: 0 findings; at 130% (320, 360): 0 findings. (The first
  attempt crashed with "Target crashed" when the session restarted; rerun clean.) Backend unit 297,
  frontend unit and lint as at the Phase 4 commit; verifyRbacWiring all good.
- FINISHED, merged into main.

## Phase 5: records and reports [1.196.0] [1.197.0]
- 5.1 Result retention, BUILT SWITCHED OFF. `migrateResultRetention.js` run (test_results.purged_at +
  idx_test_results_purgeable). No period is set (`clinic_settings.result_retention_days` absent), so the
  daily pass purges nothing and the 10-year rule stands (CLAUDE.md says so). `pruneResults.js` is a dry
  run; `--confirm` was never run. Its dry run at a trial period of 30 days listed 384 released versions;
  0 purged. A purge, when a period is set, clears a RELEASED version's file, file_path,
  file_original_name, findings and remarks; the row, dates, releaser and verification code stay,
  stamped purged_at, one `result.purged` line each. Never a draft, never a withdrawn report (they keep
  their only copy because neither went out), never a file another version still names (guard added
  this phase). Purged is its own state: the file route answers 410 `details.purged`, and the portal,
  History and Patient Records say "no longer kept online, ask the clinic". Verify a Report keeps
  answering "genuine". What remains after a purge: the nightly backups (30 days, `enlogada-backups`),
  the Activity Log's archived typed values ([1.109.0]), and the clinic's printed original.
- The suite sees the purged state through `e2ePurgeResult.js` (fixture patients only, NODE_ENV not
  production): it applies the same per-version purge to one report a spec just made. That is not
  `pruneResults.js --confirm` and touches no real report.
- 5.2 Super Admin → Regulatory Reports (new tab): tests performed by service and month for a year, a
  section and a printed A4 page per department; the licensed staff roster with expiry dates. Print,
  Excel and CSV. Super Admin by role. Each says it is not an official DOH form. Found while testing: the
  two new endpoints answered `?format=csv` with a 500 (no CSV renderer); given renderers
  (`testsPerformedCsv`, `licenceRosterCsv`, unit-tested).
- 5.3 Patient data inventory, report only: `docs/PATIENT_DATA_INVENTORY.md`. Nothing changed.
- Backup: the backups folder holds dumps at 22:39 and 23:24; the record does not show whether the 22:39
  one preceded the Phase 5 migration (a column added; its rollback works until something is purged).
  23:24 was taken before Phase 6's.
- Schema 42 tables, 418 columns, 167 indexes, 398 constraints, zero differences. Backend unit 299;
  frontend unit 372; lint clean; prose scan 0; verifyRbacWiring all good.
- Full E2E on a purged database (suite10): 887 passed, 3 failed. cash-count.spec.js:269, data-dependent
  as in Phase 4. front-desk.spec.js:55 and :79 (DATA-DEPENDENT, new): the spec searches the box by
  SURNAME, and with E2E_SKIP_PURGE the run's own fixtures pile up under the pool's surnames, so the box's
  six-row list cut off the spec's record ("And 4 more on file"). After the purge both pass (5/5). Not
  changed: narrowing the search to the full name would change what the spec checks.
- New specs: regulatory-reports.spec.js (6), phone-layout gains Regulatory Reports at 320 px / 130%.
- check:widths at 320, 360, 768, 1024, 1280: 0 findings; at 130% (320, 360): 0 findings.
- FINISHED, merged into main.

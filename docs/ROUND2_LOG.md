# Round 2 run log

Started 2026-12-01. The brief is `docs/ROUND2_BRIEF.md`. This file is the truth about where the run is:
each part's entry is written at its end, before the next one starts.

Starting point: main at 5250c09 [1.201.0], working tree clean apart from the untracked `Claude outputs/`
folder (not this run's; left alone).

## Decisions taken without the owner
(question · options · chosen · why · where to change it)

1. **`TURNAROUND_TARGETS=off` once tests have their own result time (A1).** Options: off judges nothing at
   all; off only removes the fallback. Chosen: off removes only the department fallback; a test with its own
   `result_minutes` is still judged. Why: the brief makes each test's own time the rule and the env value
   "the fallback". Change it: `overdueResultService` / `resultService.getPendingByCategory` (skip when the
   department target is off).
2. **"Be there by" for the afternoon window falls in the lunch gap (A3).** 1:00 PM less 20 minutes is
   12:40 PM. Options: never before the day's opening (literal); never before the stretch's own opening
   (1:00 PM after lunch). Chosen: literal, the day's opening. Why: the brief says "never earlier than opening
   time", and the lunch gap is itself an assumption. Change it: `arrivalWindowService.arrivalFor` passes
   `openMinutes`; pass `lunchEnd` for a window after lunch.
3. **The "short last piece joins the one before" rule also applies to an override's sliver (A2).** It used to
   drop a piece under 30 minutes (8:00-10:15 gave 8-10); now 8-10:15. One unit test changed with the rule.
   Change it: `windowsForDay` in `utils/arrivalWindows.js` and its mirror.
4. **Who collected a report (A5): [1.59.0] does not fit.** [1.59.0] records EMAIL delivery; nothing recorded
   an in-person hand-over. Built new: `test_results.collected_*`, recorded once per released version by
   whoever may release (`results:release`), refused a second time (no correction screen: a wrong entry needs
   the database). Change it: `resultService.recordCollection`.
5. **The prenatal-book question at walk-in registration (A4) is a prompt, not a required answer.** Options:
   block Register until answered; ask and let the desk go on. Chosen: ask ("Yes, prenatal book seen" ticks
   Pregnant). Why: least change to a staff flow; a booking's check-in has the same question as a tick. Change
   it: `WalkInRegistration.jsx` (`prenatal-book-question`).
6. **ASAP details (A4).** Taking it off needs any non-empty reason (setting needs 10 characters); it is not
   offered on a visit that is already a priority for another reason (it would change nothing); allowed on a
   visit Pending or Processing; same permission as Pregnant (`visits:create`). An Admin's Today row opens the
   Activity Log. Change it: `visitService.setAsap`, `MarkAsap.jsx`, `lib/today.js asapNeed`.
7. **Services Catalog's "Estimated time (minutes)" renamed "Time in the room (minutes)"** so it cannot be
   confused with "Result ready in (minutes)". Not a paper label. Change it: `ServiceFormDialog.jsx`.
8. **The senior ID decides nothing about priority** (age does) and pre-fills a discount only when the ID box
   is empty. Change it: `useCheckout.chooseDiscount`, `BookingDialog`.
9. **Every spec booking sends the tick** (`appointmentForm` adds it; staff bookings ignore it), rather than
   only the patient ones: one helper, no per-spec judgement. A spec checking the refusal passes
   `arrivalAcknowledged: false`.
10. **Frontend unit tests under Node 25.9.** `npm run test:unit` fails every file on this PC with vitest's
    default pool ("Cannot read properties of undefined (reading 'config')"), on a clean tree too; the project
    was built on Node 24. With `--pool=vmThreads` all pass. Left `package.json` alone (an environment issue,
    not the code's); every frontend unit run in this log used `npx vitest run tests/unit --pool=vmThreads`.
    Change it: add `--pool=vmThreads` to `test:unit`, or run Node 24.

## Commands refused or blocked

## Part A: the clinic's answers [1.202.0]

Branch `round2-part-a` off main 5250c09. One migration, `migrateClinicAnswers.js` (backup before it:
`enlogada-2026-12-01-0649.dump` in `C:\Users\User\VSC\enlogada-backups`).

- A0: `booking_share_percent` 40 -> 80. Nothing else in the minutes model touched.
- A1: `tests.result_minutes`, 62 tests seeded, every clinic name matched; no result time: the three inactive
  tests (Abdominal Ultrasound, Breast Ultrasound, 12 Lead ECG). Services Catalog "Result ready in (minutes)"
  beside "Time in the room (minutes)". Services page Result column, the picker's line, and on the confirmation
  and booking card "Results are usually ready about N hours after your tests". The alert, the worklist badge,
  Today's department table and the turnaround report judge each test by its own time.
- A2: `last_arrival_time` 15:30: weekdays 8-10, 10-12, 1-3:30; Saturday unchanged. `moveBookingsToWindows.js`
  dry run listed one booking (APT-92472DAEC272, 2026-12-08 15:00); `--confirm` moved it to 13:00. The Desk's
  walk-in sheet and "Start visit" say "The clinic accepts patients until 3:30 PM" after it. The check-in rule
  and its setting are gone. Morning windows for all blood chemistry. "Laboratory first, then Ultrasound" on the
  confirmation, booking card, ticket messages and the Ultrasound worklist row.
- A3: `arrival_lead_minutes` 20; the new sentence everywhere; the required tick in the booking dialog and the
  patient's Move dialog; 400 from the server without it; the "be there by" box on the confirmation, the booking
  card and the confirmation email; the reminder's subject; the portal's `arrive-<id>` row.
- A4: ASAP (set and taken off with a reason, logged, badge, Admin's Today count); "Pregnant (prenatal book
  seen)"; every package Female and called prenatal packages; the Desk asks about the prenatal book.
- A5: senior ID on the record pre-filling the till and the online declaration; retention stays off
  (documented); the Privacy page's Data Protection Officer section; who collected a printed report. [1.59.0]
  records EMAIL delivery only, so the hand-over is new (decision 4).

Bug found by Part A's own run and fixed: `GET /results/overdue` answered 500 because the new ORDER BY used an
output alias inside an expression, so the banner showed nothing (it shows nothing on a failed read).

Specs changed because the brief changed the rule they checked (none deleted, none skipped):
- the patient's tick: `helpers/booking.js appointmentForm` sends it on every booking; every reschedule body in
  12 specs; the four hand-built booking forms (booking-atomicity x2, hmo-card-review, hostile-input); two JSON
  bookings in package-overlap; `helpers/portal.js` gains `tickArrival` and `attachDoctorRequest` ticks it;
  package-overlap and patient-what-ifs tick before Submit; reschedule-ui ticks before Confirm (and now also
  asserts Confirm stays disabled until it is ticked).
- the arrival sentence: appointment-communication and phone-layout look for "served in the order they
  arrive"; appointment-communication's "no request to arrive at a time" check no longer forbids "minutes
  before" (the clinic's sentence says "20 minutes before your window").
- packages Female: clinic-only-results, hmo-package and test-picker-phone book a package for a female fixture;
  sex-limits accepts the first package refused being any of A-E; phone-layout reads the first of five "for
  female patients" notes; the booking dialog's first test box is the first ENABLED, VISIBLE one in six specs,
  since a package box is shut for a male profile.
- "Prenatal packages" (booking-picker); the wait badge's words and per-test target (automations); Today's
  detail line (today.test.js); a one-hour test for the overdue spec (second-walk).
- the booking share at 80%: long-tests-online pins Ultrasound to the 48 minutes it measures and puts it back;
  its "longer than any window" test uses 160 minutes (the afternoon window is 150 now).
- one unit test: an override's short sliver now joins the window before it (arrivalWindows.test.js).

### Part A result: FINISHED, merged into main
- Backend unit 315/315; frontend unit 379/379 (`--pool=vmThreads`, decision 10); lint, fill roles, contrast
  clean; prose scan 0; verifyRbacWiring all good (118 gated routes).
- Schema comparison: 43 tables, 442 columns, 169 indexes, 411 constraints, zero differences.
- check:widths at 320, 360, 768, 1024, 1280: 0 findings; at 320 and 360 with FONT=130: 2 findings, one cause
  (the Data Protection Officer's email did not wrap), fixed, then 0.
- Full E2E (servers 5001/5174, purged database): 878 passed, 35 failed, 40.9 min. All 35 were the rule changes
  listed above plus the overdue SQL bug; after the fixes every failing file was run again: 168/168 in those
  17 files, then the last 10 (one photo-size test failed once inside its file and passed alone and with its
  whole file, 6/6: not reproduced). The run's teardown purged what it created.

## Part B: four fixes [1.203.0]

Branch `round2-part-b`, started in a separate worktree while Part A's E2E ran, rebased onto main after Part A
merged (clean). One migration, `migrateRound2Fixes.js` (backup before it: `enlogada-2026-12-01-0840.dump`).

**B1, what already existed before building** (written first, as asked):
- Visit History (front desk, `visits:read`): one row per VISIT in a date range: queue ticket, patient, visit
  type, the tests as a list, status, date. No age or sex, no requesting doctor, no releaser, no collection, no
  department filter, no print, no export.
- The patient's file (`PatientFile`, for whoever cannot read results): one patient's finished visits and how
  each test ended (Released <date>, Done <date>), on screen only.
- Patient Records for results readers: one patient's released reports, each with View and Print (the report
  itself, not a log line).
- So nothing gave one line per test across patients, with the doctor, the releaser and the collection, or
  printed or exported it. Built: the Logbook tab and "Visit history" from a patient's name (migrations.md
  [1.203.0]).

**B2** Senior Citizen: radio buttons (a dropdown cannot show a disabled choice's reason without opening);
`SENIOR_AGE` in `lib/statutoryDiscount.js` and `utils/priority.js`, held together by a unit test. Tested in the
browser both ways (discounts.spec.js) and at 320 px / 130% (phone-layout.spec.js). That phone test found a real
bug: the dialog's step-2 footer did not wrap and "Submit Schedule Request" ran past the edge; fixed.

**B3** `patients.email_recorded_by` did not exist: the code could not tell who recorded an address, so it is
recorded from now on (registration at the desk, the correction dialog, an invitation read back at the desk;
a patient's own edit clears it) and NOT backfilled: an address on file before today never triggers an automatic
invitation (decision 11). The invitation is sent after the record leaves the account (an invitation needs a
record with no account), which is the birthday when nothing is open.

**B4** Redesigned with the enlogada-ui skill (C1): one line, counts per department, "Show" for the list.

Decisions (continued):
11. **Addresses recorded before today (B3).** Options: treat every address on file as staff-recorded; treat
    none. Chosen: none (not backfilled). Why: an automatic email to an address nobody vouched for is the risk
    the brief guards against. Change it: a one-off UPDATE setting `email_recorded_by` for records the clinic
    vouches for.
12. **Who may print one patient's Visit history (B1).** The brief gives print and export of the logbook to
    Admin and Super Admin; for one patient's history it says only "and prints". Chosen: whoever may read that
    patient's results may print it (logged); the whole logbook stays Admin and Super Admin. Change it:
    `logbookService.recordOutput` and `PatientVisitHistory.jsx`.
13. **The logbook's date is the visit's date** (the day the patient was here), not the release date; a test
    is a line once performed (first authorised report, or an X-ray marked done). Change it:
    `logbookRepository` LOGBOOK_FROM.
### Part B result: FINISHED, merged into main
- Backend unit 315/315; frontend unit 382/382; lint, fill roles, contrast clean; prose scan 0;
  verifyRbacWiring all good. Schema comparison: 43 tables, 446 columns, 170 indexes, 412 constraints, zero
  differences.
- check:widths at 320, 360, 768, 1024, 1280: first 6 findings, one cause found by the new data in the queue
  (the Desk's queue at 1280 px: a "Priority · Senior citizen" badge that never wrapped widened the ticket
  column, pre-existing since [1.194.0], plus the longer "Pregnant (prenatal book seen)" button); both now wrap:
  0 findings. FONT=130 at 320 and 360: 0 findings.
- Full E2E (purged database): 920 passed, 2 failed, 23.7 min. Both were booking-atomicity's HMO bookings,
  refused by the one-test-a-day guard because three UNPAID HMO-held bookings for the seeded patient Elena
  Cabrera, made by Part A's 08:24 rerun, had survived that run's teardown. Removed with `e2eRemoveUnpaid.js`;
  the spec then passed 15/15. The spec now prints the server's answer when a booking is refused (diagnostic
  only, the assertion is unchanged).
- Bug found and NOT fixed: an E2E rerun's teardown left three unpaid, HMO-held bookings on a seeded patient.
  Not investigated further (it is the suite's purge, not the app); worth a look at `purgeE2eData.js` for
  visits with an HMO claim.

14. **The skill's path.** Claude Code's documentation (code.claude.com/docs/en/skills): project skills load
    from `.claude/skills/<name>/SKILL.md` at the repository root. Written there and committed with Part B, so
    it is on main before the UI branch is cut.

## Part C: the UI (branch round2-ui, not merged)

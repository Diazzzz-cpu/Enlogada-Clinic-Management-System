# Revision brief: the panel's feedback, phases still to do

Saved 2026-11-29 at the start of the unattended run, so a long run cannot lose it. It is the original
brief's Phases 3a, 3b, 4 and 5, with every answer and change sent since folded in, and Phase 6 as sent
in the unattended-run message. The owner's wording is kept where possible. Where an answer replaced a
line of the brief, the line is given as answered, not as first written. Re-read this file and
`docs/ASSUMED_CLINIC_ANSWERS.md` at the start of every phase. Progress is in `docs/UNATTENDED_RUN_LOG.md`.

Phases 1 and 2 are done (see `database/migrations.md` [1.182.0]-[1.189.0]).

## Rules for every phase (from the brief and the unattended-run message)

- CLAUDE.md is binding: its layering (routes → controllers → services → repositories), its migration
  pattern, its test tiers and its UI conventions.
- Every schema change is an additive migration script in backend/src/scripts with --rollback, folded
  into database/schema.sql in the same change, with an entry in database/migrations.md. Never run
  migrateDb.js. Never read, print or edit .env files (.env.example is fine).
- A rule a screen enforces, the service enforces too. Any new door that changes a visit takes the
  visit's lock first.
- Every new column on tests follows testService.updateTest's rule: not sent means keep, sent empty
  means clear.
- Keep the paper's labels (tests/unit/paperLabels.test.js). Rename one only where the old words would
  now be untrue, change paperLabels.test.js with it, and log old → new.
- E2E on our own servers on 5001/5174 (docs/HANDOFF.md); never start two Playwright runs.
- At the very end, list which diagrams in docs/diagrams need regenerating. Do not regenerate them.
- Never add a dependency. Work only on the local development database.
- Never make a test pass by weakening it, except where a rule this brief changed requires it, and then
  the log says which.

### Responsiveness (every phase, patient side first)
- Every new or changed screen works at 320, 360, 768, 1024 and 1280 px, in both themes, and at 130%
  text (npm run check:widths with FONT=130).
- Nothing scrolls sideways on a phone. Add every new patient and staff screen, dialog and sheet to
  phone-layout.spec.js.
- Use the existing primitives: <Table stack>, Panel, Sheet, Dialog, PortalNote; max-sm: for phone-only
  changes so desktop stays as it is. No px font sizes.
- On a phone: a refusal appears beside the button pressed; a patient form with a photo survives a
  reload (lib/formDraft.js); icon buttons are at least 24 px.

### At the end of every phase
- Before its first migration: `node src/scripts/backupNow.js` (log it if it cannot run).
- Backend unit tests, frontend unit tests, lint, the prose scan, verifyRbacWiring, check:widths at 320,
  360, 768, 1024 and 1280 and at FONT=130, the fresh-build schema comparison, then the full E2E run on
  a purged database, then purge.
- Update schema.sql, migrations.md, CLAUDE.md and the statuses in ASSUMED_CLINIC_ANSWERS.md.
- Update the log, commit, merge if green, go on. Each phase on its own branch (phase-3a, phase-3b,
  phase-4, phase-5, phase-6) off the last green commit; merged into main when green.

### When something will not go green
- Three real attempts at one failure, then leave it failing, log what was tried, and continue if it is
  isolated.
- If a phase leaves sign-in, booking or payment broken, or more than 10 specs failing: commit on its
  branch, leave it unmerged, roll back its migrations with --rollback, start the next phase from the
  last green commit. 3b depends on 3a. Phases 4, 5 and 6 depend on nothing after Phase 2.

### How to decide without the owner (only for what this brief does not cover)
1. If the brief, CLAUDE.md or ASSUMED_CLINIC_ANSWERS.md answers it, follow that.
2. Otherwise choose the option that changes the least and can be undone.
3. If an option would block a patient, delete or hide data, change what anyone is charged, or widen who
   can see a record, build it switched off or leave it out.
4. Log every such choice: the question, the options, what was chosen, why, and the one place to change it.

## Phase 2, decided in the unattended-run message

1. Begin the one-adult rule on the dev database: `accountTransition.js --confirm`, only if its dry run
   still shows 1 owner marked (client@enlogada.com, Elena Cabrera) and 0 adults given notice. If it shows
   anything else, or the command is refused again, do not retry; log it and move on.
2. The ~50 specs that break once the rule begins: update each to say "This is me" when it adds an adult.
   No server rule that guesses the owner from a name.
3. patient-edit time zone: fix the app's date helpers (PatientEditDialog.jsx, usePatientProfiles.js) so a
   birthdate is read as text (a calendar date, never a moment). Unit test with a 1980 date. Log "the
   server sends dates as text" as a recommendation; not in this run.
4. Takings bug (the days list and the cash-count report overstate "taken after this count" by cash handed
   back): fix it in takingsByDay, as the Cash Count screen already does. Own commit, own migrations.md
   entry, a unit test; cash-count, report-cash-count and short-payments specs green.
5. Drawer-mode bug (switching modes mid-day leaves stale rows and a negative "taken after"): do NOT fix.
   Write it up with the proposed fix, including whether to refuse the switch once a count exists that day
   or make it take effect the next day. That rule is the owner's and Steven's to choose.
6. The two 130% findings at 320 px (lab worklist footer, Terms page): fix both, own commit.
7. An adult on someone else's account during the 30 days' notice: keep as built (access ends at once,
   only the removal waits).
8. No package can be booked online for a child: keep it blocked online. The refusal says why and that it
   can be booked at the clinic. In ASSUMED_CLINIC_ANSWERS.md as a consequence to confirm with the clinic.
9. Minimum owner age and notice days: no settings screen.
10. The guided tour: every existing patient sees it once. Keep.

## Phase 3a: arrival windows, backend and rules

Reason: the clinic serves first come, first served; a booking already gets its ticket at check-in, so an
exact time is a promise the clinic cannot keep.

Decided: TWO-HOUR ARRIVAL WINDOWS (CHANGE 2), window length and lunch gap as clinic settings. Do not wait
for anyone to confirm it.

1. Add tests.estimated_minutes, editable on Services Catalog. Seed:
   - Laboratory: 5 for every test except OGTT 75g 15, Clotting Time / Bleeding Time 10, Stool Exam 3,
     HIV Screening 10 (provisional answer; the brief said 20).
   - Ultrasound: Pelvic 15, Trans-vaginal 20, KUB / Prostate 20, HBT 15, Upper Abdomen 20, Lower Abdomen
     15, Whole Abdomen 30, Liver / Biliary Tree 15, Thyroid 15, BPS 30, Chest Ultrasound 15, Transrectal
     20, Scrotum 15, BPS w/ NST 50.
   - X-ray: 5 for Chest PA and Apico-Lordotic; 12 for Thoraco-Lumbar APL; 15 for Paranasal Sinuses; 10 for
     Skull APL, both Abdomen tests, Cervical, Thoracic Spine, Lumbo-Sacral, Lumbar Spine, Shoulder, Pelvis
     and Thigh; 8 for every other X-ray test.
   - Match by name against the live tests table and report any name that cannot be matched; do not guess.
2. A visit's minutes per department: Ultrasound and X-ray are the sum of their tests; Laboratory is its
   largest test plus 2 minutes for each further lab test, because blood tests share one draw. One pure,
   unit-tested util.
3. Windows (CHANGE 2): two-hour arrival windows, weekdays 8–10, 10–12, 1–3, 3–5; Saturday 8–10, 10–12.
   Window length and the lunch gap (12:00 to 1:00) are clinic settings. Derived from the clinic's hours
   and date overrides (resolveDay); an override that changes the hours clips the windows.
4. Each department has its own booking minutes per window. Provisional: 60% of each window held for
   walk-ins, 40% for bookings; one station per department, ultrasound in every window. Admin edits it on
   Clinic Schedule. Walk-ins are never refused for capacity. It replaces the per-slot count
   (max_concurrent_bookings); say what happens to slot_interval_minutes and max_concurrent_bookings on the
   weekly pattern and on overrides.
5. A patient books a date and a window. A window is full for a booking when any department it needs lacks
   the minutes. A package is one booking in one window and draws minutes from every department it
   touches; a window is offered only where all of them have room. Keep appointments.scheduled_time and
   store the window's start in it. Keep the availability response's slots array shape, one entry per
   window, so callers change as little as possible.
6. Booking closes an hour before the window opens; payment and any HMO decision are due by the window's
   start (every hold ends by the booking's start, slotHold.js).
7. A second booking by the same patient in the same window merges into the first, and is refused once
   that one is paid or its proof is waiting. The refusal names another window or a walk-in, not "another
   day".
8. Check-in: from the window's opening onward. A patient arriving after their window is still served that
   day, in order of arrival.
9. A per-test "morning windows only" switch, seeded on for Fasting Blood Sugar, Lipid Profile, Cholesterol
   only and OGTT 75g; OGTT is first window only. A package takes the strictest rule of any test in it:
   sex limit, morning-only, clinic-only result.
10. Do NOT use estimated_minutes in queueEstimateService (answer 10): keep the measured rate.
    estimated_minutes is for booking capacity and for telling a patient how long their tests take.
11. Report how the missed-booking email (date based, should be unaffected), the reminders and the unpaid
    sweep now behave.
12. Existing bookings (answer 6): move each to its window's start, leaving its held_until and deadlines
    untouched. Count them first and report the count.
13. The patient is told the window and how long their tests take, never a service time.

## Phase 3b: arrival windows, screens, emails, seed and specs

1. Replace the slot grid in SlotPicker with the day's windows as large choices showing "Available",
   "Almost full" or "Full". The reschedule dialog does the same; "Confirm new time" and "Submit Schedule
   Request" are paper labels: keep them, or rename only where untrue and log it.
2. Every confirmation, pass, email and reminder says the window and that the queue number is given at the
   desk in order of arrival; none shows an exact time or "arrive 15 minutes before". Wording:
   "Come any time from 8:00 AM to 10:00 AM. Patients are served in order of arrival." (times from the
   booking's window), one template used by confirmations, the pass, emails and reminders.
   appointmentEmailService prints the time in eight places.
3. Every staff screen that lists bookings by time (the Desk's arrivals, Today, Appointments, Online
   Payments) shows the window instead.
4. Update seedDemoScenario.js, which books by slot, so npm run demo still works.
5. Booking specs that claim their own slot must claim their own day (or window) instead. Report how many
   specs changed.

## Phase 4: priority in the queue

Reason: RA 9994 and RA 10754 give senior citizens and PWDs priority.

1. Queue order is the server-set arrival time and nothing reorders it; confirm and report that. Remove
   the Admin and SuperAdmin force-release of an unpaid, unchecked-in visit to Processing in
   visitService.updateStatus (provisional answer).
2. Priority reasons (CHANGE 3): senior citizen (60 or over on the day), PWD, and pregnant.
   - PWD: the ID is recorded once on the patient record at the desk, with the ID number, logged with who
     set it.
   - Pregnant: recorded by the desk on the visit, for female patients only, no document, logged with who
     set it.
   - Stamp the reason on patient_visits when it joins the queue (registration for a walk-in, check-in for
     a booking), logged with who set it.
3. Rule (CHANGE 3): a priority patient is next as soon as the department is free, ahead of every regular
   patient waiting. A test already under way is never interrupted. Among priority patients, arrival
   order. No ratio and no ratio setting.
4. One shared ranking, written once, that every queue reader uses (today the order is written separately
   in visitRepository twice, appointmentRepository and resultRepository), so the rule can be changed later
   in one place. Remove the browser re-sorting by created_at (useBillingQueue.js, lib/today.js). Pure,
   unit-tested.
5. Nobody can set a queue position, SuperAdmin included. No manual move. Arrival time stays server-set.
6. The Desk, the till, worklists and the patient's own "people ahead" show a Priority badge and agree on
   the order. The ticket number is no longer the position; say so where the ticket is shown.
7. Report what a regular patient's "people ahead" shows when priority patients arrive after them.
8. CHANGE 4: each department worklist row shows when the same visit is also due in another department and
   whether that is waiting or done, so two rooms do not call one patient at once. The system does not
   decide which department goes first.

## Phase 5: records and reports

1. Result retention: BUILD IT SWITCHED OFF. The mechanism, the dry-run script and the screens' "purged"
   state, with the period unset so nothing is purged. Never run a purge with --confirm in this run. Note
   in CLAUDE.md that the 10-year rule stands until a period is set. If a period is set, the daily retention
   pass purges a released report that many days after release: the file and file_path,
   file_original_name, findings and remarks are cleared; the row, its dates, who released it and the
   verification code stay as the log, with a stamp and one Activity Log line. A purged row is its own
   state, distinct from "no report here". The portal says the report is no longer online and to ask the
   clinic. Verification by code keeps working. Report what remains in backups (they keep removed files for
   the backup period) and in the Activity Log's archived result values. Never purge an unreleased or
   withdrawn report's only copy without saying how it is handled.
2. Super Admin → Regulatory reports, built only from data we hold: tests performed by service and month
   for a chosen year, split by department, one A4 page each (answer 9); and the licensed staff roster with
   expiry dates. Print and Excel like the other reports. Do not label either as an official DOH form.
3. Report only, change nothing: list every table and upload folder holding patient data, its purpose, and
   any that no DOH, billing or audit need justifies.

Decided: minors STAY on a parent's account. The HMO part-cover package rule [1.159.0] STAYS exactly as it
is; do not change it to match "packages are absolute".

## Phase 6: two-step sign-in for staff (after Phase 5)

Reason: these accounts open patient records and results. Start it only once the suite is as green as
Phase 5 left it, because it touches every sign-in.

1. A second step at sign-in using an authenticator app (TOTP, RFC 6238), built on Node's crypto and the QR
   library already in the project. No new dependency.
2. A per-role "requires two-step sign-in" switch, Super Admin only, every change logged. ON for
   SuperAdmin, Admin, Laboratory Staff, Xray Staff and Ultrasound Staff. OFF for Receptionist and Cashier;
   the switch is how they would be turned on later.
3. An account whose role requires it must enrol at its next sign-in and can do nothing else until it has:
   scan the QR, confirm one code, receive one-time recovery codes shown once and stored hashed.
4. Store the secret encrypted, never in plain text. Derive the key from the existing JWT_SECRET the way
   utils/authCodes.js keys its HMAC, unless a dedicated variable is set. Document that variable in
   .env.example and docs/DEPLOYMENT.md, and say there that changing the key means everyone enrols again.
5. The second step applies after every way of signing in, including Google sign-in
   (authService.googleLogin signs in any existing account by its email) and after a password reset.
6. A wrong code is 400, never 401, counts toward the existing lockout, and the answer never reveals
   whether an address has an account.
7. The code is asked AT EVERY SIGN-IN. Session length stays as it is. No "remember this device".
8. Lost phone: an Admin resets a staff member's second step; a Super Admin's reset needs a different Super
   Admin; a server script covers a clinic with only one. Each reset is logged and ends that account's
   sessions.
9. No bypass keyed on NODE_ENV. The suite gets a real path: a script limited to fixture addresses that
   sets a known secret, as e2eAuthCode.js does for emailed codes, and a sign-in helper that completes the
   second step.
10. `npm run demo` keeps an account's enrolment. It never enrols or un-enrols anyone.
11. The enrolment and code screens follow the responsiveness rules and go into phone-layout.spec.js.

## Final report (also the last section of the log), in this order
1. Needed the owner: every place the run would have stopped. The question, what was chosen, how to change it.
2. Commands that were refused or blocked.
3. Each phase: finished, partly finished or left unmerged, with test counts.
4. Tests still failing, and why.
5. Bugs found and not fixed, the drawer-mode one included.
6. For the paper: labels renamed (old → new), the table, column, index and constraint counts, the
   diagrams to regenerate, and which parts of the paper each phase changes.
7. What the owner has to do by hand.
Short; the detail in the log.

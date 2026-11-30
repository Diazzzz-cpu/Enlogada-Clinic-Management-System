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

## Part A: the clinic's answers

## Part B: four fixes

## Part C: the UI (branch round2-ui, not merged)

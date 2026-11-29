# Assumed clinic answers

These are **our assumptions, not the clinic's answers**. They were made so the panel's changes could be
built without waiting. Each is a setting or a seed, so correcting one needs no new code. When the clinic
answers, change the value where it lives and strike the line here.

The rule: an assumption that only tunes a number is **applied**. One that would block a patient or
delete data is **built but left off**.

**Status** says whether the place it lives exists yet:
- **In place:** built.
- **Phase N:** it will live there once that phase is built; until then nothing reads it.

## Applied now

| What we assumed | Value | Where it lives | Status |
|---|---|---|---|
| Which services are for one sex only | Female: Trans-vaginal (TVS), BPS, BPS w/ NST. Male: Scrotum. All others: anyone. | `tests.sex_limit`, seeded by `migrateTestSexLimit.js`; edited on Services Catalog ("Who it is for") | In place [1.183.0] |
| Package E is for female patients | Follows from TVS being in it; no setting of its own | Derived from its tests | In place [1.183.0] |
| Capacity per department | One station per department; ultrasound available in every window | `window_booking_minutes` (none set: each department's share of every window), edited on Clinic Schedule | In place [1.192.0] |
| Arrival windows | Two hours each: weekdays 8–10, 10–12, 1–3, 3–5; Saturday 8–10, 10–12 | `clinic_settings.arrival_window_minutes` (120), cut from the day's hours | In place [1.192.0] |
| Lunch gap | 12:00 to 1:00 PM | `clinic_settings.lunch_start`, `lunch_end` | In place [1.192.0] |
| Share of each window held for walk-ins | 60% walk-ins, 40% bookings, per department | `clinic_settings.booking_share_percent` (40); a department's own minutes per window on Clinic Schedule (`window_booking_minutes`) | In place [1.192.0] |
| HIV Screening's estimated time | 10 minutes (the brief said 20) | `tests.estimated_minutes`, seeded; edited on Services Catalog | In place [1.192.0] |
| All other estimated times | As in the brief's Phase 3a.1 list; every name matched. A test with none uses its department's usual time (Laboratory 5, X-ray 8, Ultrasound 15) | `tests.estimated_minutes`, seeded; `utils/visitMinutes.js` DEFAULT_MINUTES | In place [1.192.0] |
| Morning-only tests | Fasting Blood Sugar, Lipid Profile, Cholesterol only, OGTT 75g. OGTT in the first window only. | `tests.window_limit` ('morning', 'first'), seeded; "When it can be booked" on Services Catalog | In place [1.192.0] |
| Check-in | A patient who comes after their window is still served that day, in order of arrival (as before). "From the window's opening onward" is built and OFF (see below) | `clinic_settings.check_in_from_window_start` | After the window: in place. From the opening: built, off [1.192.0] |
| Arrival wording | "Come any time from 8:00 AM to 10:00 AM. Patients are served in order of arrival." (times from the booking's window) | One template: `arrivalSentence` in `utils/arrivalWindows.js` (mirrored in `lib/arrivalWindows.js`), used by confirmations, the pass, emails and reminders | In place [1.193.0] |
| Account owner's age | 18 or over | `clinic_settings.account_owner_min_age` (no screen yet) | In place [1.187.0], once the rule has begun (below) |
| "Responsible for a patient who cannot decide" | Kept, at the desk only; "the patient's own yes, in person or by phone" retired for a family member's address | `ADULT_FAMILY_CONSENT` / `RETIRED_CONSENTS` in `utils/portalInvitation.js` | In place [1.187.0] |
| Existing accounts holding other adults | 30 days' notice, then unlinked; the unlink waits on open work | `clinic_settings.adult_unlink_notice_days` (no screen yet) | Built [1.187.0]; begins with the transition (below) |
| Which results are given at the clinic only | HIV Screening (RA 11166) | `tests.release_in_person_only`, seeded by `migrateClinicOnlyResults.js`; "Given at the clinic only" on Services Catalog | In place [1.188.0] |
| Clinic-only test for a patient under 18 | Booked at the desk only. Every package holds HIV Screening, so no package can be booked online for a child. | `services/clinicOnlyGuard.js` | In place [1.188.0] |
| Consequence to confirm with the clinic: no package can be booked online for a child | Every package holds HIV Screening, so a parent books a child's package at the front desk; online, the refusal says why and that it can be booked at the clinic, and the child's other tests can still be booked one at a time | Follows from the two rows above; changes if HIV Screening leaves the packages or the under-18 rule changes | Kept blocked online (owner, 2026-11-29) |
| Admin/SuperAdmin force-release to Processing | Removed | Code (removed) | In place [1.194.0] |
| PWD ID | Recorded once on the patient record at the desk, with its number; logged with who set it | `patients.pwd_id_number`, the correction dialog | In place [1.194.0] |
| Pregnant (a priority reason) | Recorded by the desk on the visit, female patients only, no document | `patient_visits.pregnant_recorded_*`: walk-in registration and the queue row | In place [1.194.0] |

## Built but left off

| What we assumed | Built as | How it is off | Status |
|---|---|---|---|
| A package may carry a sex limit of its own, besides the one its tests give it | `test_packages.sex_limit` (`migratePackageSexLimit.js`), "Who it is for" on the package form | Unset on every package. Package E is already Female-only through TVS, so its own limit would change nothing. | In place [1.185.0] |
| One adult per account (it blocks patients: an adult on someone else's account cannot be booked, paid for or read from it) | Guards on every door that acts for a patient, the daily 18th-birthday job, `accountTransition.js` | Off until `node src/scripts/accountTransition.js --confirm` sets `clinic_settings.one_adult_rule_since`. Before then only "This is me" is checked. | Built [1.187.0]; begun 2026-11-29 by the owner's decision (`accountTransition.js --confirm`) |
| Check-in from the window's opening onward (it turns a patient away at the desk until their window opens, and would undo [1.124.0]'s check-in on another day) | `appointmentService.updateStatus`, a refusal naming when the window opens | `clinic_settings.check_in_from_window_start` = 'off'; set 'on' to apply | Built [1.192.0], off |
| Result retention | Daily purge of released report files after a period, a dry-run script, and a "no longer online" state on screen | No period set, so nothing is ever purged. The 10-year rule in CLAUDE.md stands until a period is set: `clinic_settings.result_retention_days`, in days. | Built [1.196.0], off |

## Still to ask the clinic

Everything above, plus whatever each phase raises that is not covered here.

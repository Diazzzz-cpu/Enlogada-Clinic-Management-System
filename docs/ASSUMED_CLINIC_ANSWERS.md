# Assumed clinic answers

These are **our assumptions, not the clinic's answers**. They were made so the panel's changes could be
built without waiting. Each is a setting or a seed, so correcting one needs no new code. When the clinic
answers, change the value where it lives and strike the line here.

The rule: an assumption that only tunes a number is **applied**. One that would block a patient or
delete data is **built but left off**.

**Status** says whether the place it lives exists yet:
- **In place:** built.
- **Phase N:** it will live there once that phase is built; until then nothing reads it.

## Answered by the clinic, 30 Nov 2026

The clinic's own words are quoted. Each row was settled in [1.202.0] (`docs/ROUND2_BRIEF.md`, Part A); the
values still live where they did, so a later answer needs no new code.

| What | The clinic's words | Value now | Where it lives |
|---|---|---|---|
| Share of each window held for walk-ins | "2 patients in 10 walk in" | 80% of each window for bookings, 20% for walk-ins, per department | `clinic_settings.booking_share_percent` (80); a department's own minutes on Clinic Schedule |
| Booking capacity (minutes per test, per department) | Being clarified by the clinic | Unchanged: the [1.192.0] and [1.199.0] model | `tests.estimated_minutes`, `window_booking_minutes`, `utils/visitMinutes.js` |
| Time until a test's result is ready | "1 to 3 hours" beside every test | Laboratory 60/120/180, Ultrasound 60/120, X-ray 120 (180 for Forearm APL and Hand / Wrist APL), by the clinic's list | `tests.result_minutes`, seeded by `migrateClinicAnswers.js`; "Result ready in" on Services Catalog |
| The last patient accepted | "Before 3:30pm" | Windows cut to 3:30 PM: weekdays 8-10, 10-12, 1-3:30; Saturday 8-10, 10-12. A walk-in after 3:30 PM: the Desk is told and may go on | `clinic_settings.last_arrival_time` ('15:30') |
| Turning a patient away at check-in for the time they came | (decided by the owner) Nobody is turned away | Removed: no setting, no refusal | Code (removed in [1.202.0]) |
| Morning-only tests | All blood chemistry in the morning | FBS, RBS, HbA1c, Creatinine, BUA, BUN, Lipid Profile, Cholesterol only, SGPT: morning windows; OGTT 75g: the first window only | `tests.window_limit`; "When it can be booked" on Services Catalog |
| Which department first | "Laboratory first... second ultrasound" | Said on the confirmation, booking card, ticket messages and the Ultrasound worklist. Advice only | `lib/visitAdvice.js` |
| When a booked patient comes | "20 mins arrival before the procedure" | "Be at the clinic by" the window's start less 20 minutes, never before opening; a booking holds no place in line (owner's decision); the patient ticks it before booking | `clinic_settings.arrival_lead_minutes` (20); `arrivalSentence` in `utils/arrivalWindows.js` |
| ASAP | "We prioritize patients with asap request" | A fourth priority reason, set by the desk with a reason of 10 characters or more, logged, removable with a reason | `patient_visits.asap_*`; `ASAP_REASON_MIN` in `utils/priority.js` |
| Pregnant (a priority reason) | "We ask for the prenatal book" | Recorded by the desk as "Pregnant (prenatal book seen)", female patients only; logged as seen | `patient_visits.pregnant_recorded_*` |
| Packages | "For pregnant patients only" | All five packages Female, called prenatal packages; the Desk asks whether the prenatal book was seen | `test_packages.sex_limit` ('Female') |
| Senior citizen ID | "We note the senior id num" | Recorded on the record at the desk, logged; pre-fills a Senior discount | `patients.senior_id_number` |
| Result retention | "All records must be kept in the system" | Stays built and OFF: nothing is purged | `clinic_settings.result_retention_days` (unset) |
| Data Protection Officer | The clinic's Administrator | Named on the Privacy page with the clinic's contact details | `PrivacyPolicy.jsx`, `useClinic()` |
| A result collected by someone else | "We ask for the receipt... sign the log book" | Staff record who collected a printed report (the patient, or a name) and whether the receipt was shown | `test_results.collected_*`; "Collected" on History |

## Applied now

| What we assumed | Value | Where it lives | Status |
|---|---|---|---|
| Which services are for one sex only | Female: Trans-vaginal (TVS), BPS, BPS w/ NST. Male: Scrotum. All others: anyone. | `tests.sex_limit`, seeded by `migrateTestSexLimit.js`; edited on Services Catalog ("Who it is for") | In place [1.183.0] |
| Package E is for female patients | Follows from TVS being in it; no setting of its own | Derived from its tests | In place [1.183.0] |
| Capacity per department | One station per department; ultrasound available in every window | `window_booking_minutes` (none set: each department's share of every window), edited on Clinic Schedule | In place [1.192.0] |
| Lunch gap | 12:00 to 1:00 PM | `clinic_settings.lunch_start`, `lunch_end` | In place [1.192.0] |
| HIV Screening's estimated time | 10 minutes (the brief said 20) | `tests.estimated_minutes`, seeded; edited on Services Catalog | In place [1.192.0] |
| All other estimated times | As in the brief's Phase 3a.1 list; every name matched. A test with none uses its department's usual time (Laboratory 5, X-ray 8, Ultrasound 15) | `tests.estimated_minutes`, seeded; `utils/visitMinutes.js` DEFAULT_MINUTES | In place [1.192.0] |
| Account owner's age | 18 or over | `clinic_settings.account_owner_min_age` (no screen yet) | In place [1.187.0], once the rule has begun (below) |
| "Responsible for a patient who cannot decide" | Kept, at the desk only; "the patient's own yes, in person or by phone" retired for a family member's address | `ADULT_FAMILY_CONSENT` / `RETIRED_CONSENTS` in `utils/portalInvitation.js` | In place [1.187.0] |
| Existing accounts holding other adults | 30 days' notice, then unlinked; the unlink waits on open work | `clinic_settings.adult_unlink_notice_days` (no screen yet) | Built [1.187.0]; begins with the transition (below) |
| Which results are given at the clinic only | HIV Screening (RA 11166) | `tests.release_in_person_only`, seeded by `migrateClinicOnlyResults.js`; "Given at the clinic only" on Services Catalog | In place [1.188.0] |
| Clinic-only test for a patient under 18 | Booked at the desk only. Every package holds HIV Screening, so no package can be booked online for a child. | `services/clinicOnlyGuard.js` | In place [1.188.0] |
| Consequence to confirm with the clinic: no package can be booked online for a child | Every package holds HIV Screening, so a parent books a child's package at the front desk; online, the refusal says why and that it can be booked at the clinic, and the child's other tests can still be booked one at a time | Follows from the two rows above; changes if HIV Screening leaves the packages or the under-18 rule changes | Kept blocked online (owner, 2026-11-29) |
| Admin/SuperAdmin force-release to Processing | Removed | Code (removed) | In place [1.194.0] |
| PWD ID | Recorded once on the patient record at the desk, with its number; logged with who set it | `patients.pwd_id_number`, the correction dialog | In place [1.194.0] |

## Built but left off

| What we assumed | Built as | How it is off | Status |
|---|---|---|---|
| One adult per account (it blocks patients: an adult on someone else's account cannot be booked, paid for or read from it) | Guards on every door that acts for a patient, the daily 18th-birthday job, `accountTransition.js` | Off until `node src/scripts/accountTransition.js --confirm` sets `clinic_settings.one_adult_rule_since`. Before then only "This is me" is checked. | Built [1.187.0]; begun 2026-11-29 by the owner's decision (`accountTransition.js --confirm`) |

## Still to ask the clinic

Everything above, plus whatever each phase raises that is not covered here.

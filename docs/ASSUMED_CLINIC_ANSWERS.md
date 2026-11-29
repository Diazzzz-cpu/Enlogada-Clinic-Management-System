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
| Capacity per department | One station per department; ultrasound available in every window | Clinic setting, edited on Clinic Schedule | Phase 3a |
| Arrival windows | Two hours each: weekdays 8–10, 10–12, 1–3, 3–5; Saturday 8–10, 10–12 | Clinic settings: window length, lunch gap | Phase 3a |
| Lunch gap | 12:00 to 1:00 PM | Clinic setting | Phase 3a |
| Share of each window held for walk-ins | 60% walk-ins, 40% bookings, per department | Per department and window, edited on Clinic Schedule | Phase 3a |
| HIV Screening's estimated time | 10 minutes (the brief said 20) | `tests.estimated_minutes`, seeded; edited on Services Catalog | Phase 3a |
| All other estimated times | As in the brief's Phase 3a.1 list | `tests.estimated_minutes`, seeded | Phase 3a |
| Morning-only tests | Fasting Blood Sugar, Lipid Profile, Cholesterol only, OGTT 75g. OGTT in the first window only. | Per-test switch, seeded; edited on Services Catalog | Phase 3a |
| Check-in | From the window's opening onward. A patient who comes after their window is still served that day, in order of arrival. | Clinic setting | Phase 3a |
| Arrival wording | "Come any time from 8:00 AM to 10:00 AM. Patients are served in order of arrival." (times from the booking's window) | One template used by confirmations, the pass, emails and reminders | Phase 3b |
| Account owner's age | 18 or over | Clinic setting | Phase 2 |
| "Responsible for a patient who cannot decide" | Kept, at the desk only | Invitation consent rules | Phase 2 |
| Existing accounts holding other adults | 30 days' notice, then unlinked; the unlink waits on open work | Notice period: clinic setting | Phase 2 |
| Clinic-only test for a patient under 18 | Given at the desk only | Rule on `tests.release_in_person_only` | Phase 2 |
| Admin/SuperAdmin force-release to Processing | Removed | Code (removed) | Phase 4 |
| PWD ID | Recorded once on the patient record at the desk, with its number; logged with who set it | Patient record | Phase 4 |
| Pregnant (a priority reason) | Recorded by the desk on the visit, female patients only, no document | Visit record | Phase 4 |

## Built but left off

| What we assumed | Built as | How it is off | Status |
|---|---|---|---|
| A package may carry a sex limit of its own, besides the one its tests give it | `test_packages.sex_limit` (`migratePackageSexLimit.js`), "Who it is for" on the package form | Unset on every package. Package E is already Female-only through TVS, so its own limit would change nothing. | In place [1.185.0] |
| Result retention | Daily purge of released report files after a period, a dry-run script, and a "no longer online" state on screen | No period set, so nothing is ever purged. The 10-year rule in CLAUDE.md stands until a period is set. | Phase 5.1 |

## Still to ask the clinic

Everything above, plus whatever each phase raises that is not covered here.

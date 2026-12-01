ROUND 2, UNATTENDED: the clinic's answers, four fixes and the UI work, start to finish

I'm away from the keyboard. Do not stop to ask me anything. Work through Parts A, B and C in order, decide what needs deciding by the run rules at the end, and give me ONE report when everything is done. Every decision in this message is mine and final for this run.

Before Part A: save this message to docs/ROUND2_BRIEF.md and start docs/ROUND2_LOG.md, updated at the end of each part before the next begins. Re-read CLAUDE.md, docs/ASSUMED_CLINIC_ANSWERS.md and the [1.192.0] to [1.201.0] entries in migrations.md, and re-read the brief at the start of each part. In ASSUMED_CLINIC_ANSWERS.md add a section "Answered by the clinic, 30 Nov 2026" and move each row there as you settle it, with the clinic's words as quoted here.

PART A: what the clinic's answers change

A0. NOT in this round: booking capacity. The clinic's capacity figures are being clarified. Leave the minutes model exactly as built: tests.estimated_minutes, window_booking_minutes, utils/visitMinutes.js, and the [1.199.0] rules. The one change is booking_share_percent, which becomes 80 (the clinic: 2 patients in 10 walk in).

A1. Each test gets the time to its RESULT.
The clinic wrote 1 to 3 hours beside every test. That is how long until the result is ready, not time in the room, so it goes in a new column and estimated_minutes is not touched.
- New: tests.result_minutes. Seed by name as migrateArrivalWindows.js matched them, and list anything unmatched:
  Laboratory 60: CBC, Blood Typing, CT BT, Urinalysis, Stool Exam, Hepatitis B Screening, VDRL / Syphilis.
  Laboratory 120: FBS, RBS, HbA1c, Creatinine, BUA, BUN, Cholesterol only, SGPT, T3, T4, FT3, FT4, HIV Screening.
  Laboratory 180: Lipid Profile, OGTT 75g, TSH.
  Ultrasound 60: Pelvic, Trans-vaginal, KUB / Prostate, HBT, Upper Abdomen, Lower Abdomen, Liver / Biliary Tree, Thyroid.
  Ultrasound 120: Whole Abdomen, BPS, Chest Ultrasound, Transrectal, Scrotum, BPS w/ NST.
  X-ray 120: every test, except 180 for Forearm APL and Hand / Wrist APL.
- Services Catalog: a field "Result ready in" beside the existing time field, each labelled so nobody confuses them. testService.updateTest keeps it when not sent.
- Show it to patients: the public Services page and the booking dialog ("Result in about 2 hours"), and one line on the confirmation and pass from the visit's LONGEST test ("Results are usually ready about 3 hours after your tests"). Always "usually" and "about", never a promise.
- The no-result alert and every "past target" judgement use each test's own result_minutes: overdueResultService and resultRepository.claimOverdue, the worklist's wait badge (lib/turnaroundTarget.js), Today's department table and the turnaround report. TURNAROUND_TARGETS stays as the fallback for a test with no result time. The closing notice is unchanged.

A2. Windows, arrival and morning tests.
- "Before 3:30pm" is the last patient accepted: new clinic setting last_arrival_time ('15:30'). Windows are cut from opening to that time, and a last piece shorter than half a window joins the one before it (weekdays 8 to 10, 10 to 12, 1 to 3:30). Saturday's hours do not change. Move bookings whose window no longer exists with moveBookingsToWindows.js, dry run first.
- A walk-in started after that time: the Desk says "The clinic accepts patients until 3:30 PM" and lets staff go on.
- Nobody is turned away for the time they came. Remove check_in_from_window_start and its refusal.
- Morning windows only for all blood chemistry: FBS, RBS, HbA1c, Creatinine, BUA, BUN, Lipid Profile, Cholesterol only, SGPT. OGTT 75g stays first window only.
- "Laboratory first... second ultrasound": for a visit with both, say "Laboratory first" on the pass, the queue ticket and the Ultrasound worklist row. Advice only; nothing is refused.

A3. A booking holds no place in line, and the patient is told to come early.
My decision: a booked patient's only advantage is having paid. A walk-in who arrived earlier is served first.
- New setting arrival_lead_minutes (20; the clinic: "20 mins arrival before the procedure"). "Be there by" is the window's start less the lead, never earlier than opening time.
- The one arrival sentence (arrivalSentence and its mirror) becomes: "Be at the clinic by 9:40 AM, 20 minutes before your window (10:00 AM to 12:00 PM) starts. Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait." For the first window: "Be at the clinic when it opens at 8:00 AM." and the same second sentence.
- It cannot be missed. In the booking dialog, before the booking is sent, a required tick: "I will be at the clinic by 9:40 AM. I understand patients who arrive before me are served first." The server refuses a patient's booking without it (400, in words); staff bookings are exempt. Moving a booking asks for it again.
- The same "be there by" time stands out on the confirmation, the pass, the confirmation email, the reminder email (in its subject line too) and the portal: the booking card, and a "Needs your attention" row on the day before and the day itself.
- A spec booking as a patient sends the tick through helpers/booking.js.

A4. Queue order: priority, then arrival. Still one rule.
- No level for booked patients. The order stays priority first, then arrival, in constants/queueOrder.js.
- ASAP is a fourth priority reason ("we prioritize patients with asap request"). The desk sets it on the visit, only with a typed reason of at least 10 characters, logged with who set it, shown wherever a priority badge shows, and removable by the desk with a logged reason. Today tells an Admin how many visits were marked ASAP today.
- Pregnant ("we ask for the prenatal book"): the desk's action reads "Pregnant (prenatal book seen)" and the log line says the book was seen.
- Packages ("for pregnant patients only"): set test_packages.sex_limit to Female on all five. Call them prenatal packages on the Services page, the picker and the booking dialog ("For pregnant patients. Bring your prenatal book."). When a visit with a package is registered or checked in, the Desk asks whether the prenatal book was seen, and yes marks the visit pregnant.
- Payment first stands. Nothing is done before payment, and the removed force-release stays removed.

A5. Records.
- Senior ID ("we note the senior id num"): patients.senior_id_number, set at the desk like the PWD ID and logged. A discount at the till or declared online is pre-filled with the number on record.
- "All records must be kept in the system": result retention stays built and off. Record the clinic's decision in CLAUDE.md and ASSUMED_CLINIC_ANSWERS.md; change no code.
- The Data Protection Officer is the clinic's Administrator: the Privacy page names the role with the clinic's contact details from useClinic().
- A result collected by someone else ("we ask for the receipt... sign the log book"): where a released report is recorded as handed over ([1.59.0]), staff can record who collected it (the patient, or a representative's name) and that the receipt was shown. If [1.59.0] does not fit, say in the log what you did instead.

PART B: four fixes

B1. A logbook from the records.
The clinic files no DOH report; what an inspector reads is a logbook. First write in the log what Visit History and the patient's file already cover, then build only what is missing.
- Patient Records gets a second tab, "Logbook": one line per test performed, for a date range and a department. Date and time, queue ticket, patient, age and sex, test, requesting doctor when on file, walk-in or booked, who released the report and when, who collected it (A5). No findings and no file.
- Server-paged. A department's staff see their own department; Admin and Super Admin see all.
- Print (ReportDocument, A4) and Excel and CSV for Admin and Super Admin, each logged as report.printed / report.exported. Each says it is from the clinic's own records and is not an official DOH form.
- From a patient's name, "Visit history" lists that patient's finished visits the same way, and prints.

B2. The Senior Citizen discount when booking.
BookingDialog offers Senior only to a profile 60 or over (canDeclareSenior) and hides it otherwise, which reads as broken.
- Always show the Senior Citizen option, whatever the profile's age.
- For a profile under 60 it cannot be chosen: it is visibly disabled, and a line right beside it says "The Senior Citizen discount is for patients 60 and over (RA 9994). This profile is 28." with the profile's real age. The reason must be readable without hovering, on a phone too, and announced to a screen reader.
- If the profile's age cannot be worked out, the option stays choosable, as now, and the server decides.
- The age is 60 in one place per side: a named constant the dialog and discountService.assertEligible each read, not a number typed in twice.
- The server's rule does not change: it still refuses a senior discount for a patient under 60.
- Test in the browser with an under-60 profile (shown, disabled, reason visible, cannot be submitted) and a 60-and-over profile (can declare, and is billed with the discount). Add both to the discount spec, and the disabled state to phone-layout.spec.js at 320 px.

B3. A record gets its own account at 18 automatically, where it can.
- 30 days before the 18th birthday the account is emailed that a patient on it turns 18 on that date and will need their own account, and that the clinic can record their own email address. No name in the email, as now.
- On the birthday, a record with its own address is sent the portal invitation by the system (own_address; every existing invitation rule holds: no secret in the email, date of birth to accept, the daily caps). "Its own address" means one a member of staff recorded that is not the account's and not a staff address. If the code cannot tell who recorded an address, add that going forward and auto-invite only where staff did.
- Without such an address nothing is sent to anyone new: the account is told the patient gives their email at the clinic, the Desk's Today lists "Now 18, no account yet", and Patient Records marks the row.
- Everything [1.187.0] already does at 18 stays as it is.

B4. The no-result alert bar.
With A1 it fires at each test's own result time. Redesign OverdueResultsBanner:
- One slim line for the whole clinic, not one block per department: how many tests are past their result time, and how many per department.
- "Show" opens the list under it: ticket, patient, test, how long past, and the button to that worklist. On a phone the list is one line per test.
- Still on every screen of whoever answers for it, still no dismiss, and its height does not jump as numbers change.
- Words: "past their result time", never "60 minutes". Keep the test ids overdue-results and overdue-department.

PART C: the UI, built in full on its own branch and NEVER merged by you

All of Part C is on a branch named round2-ui, cut from main after Parts A and B are merged. Do not merge it. My approval is the merge.

C1. A project skill. Create a skill for this repository's UI work where this extension loads project skills from (check its current documentation and tell me the path; normally .claude/skills/<name>/SKILL.md), named enlogada-ui. This one file is committed to main, before the branch is cut. It holds, briefly and pointing to CLAUDE.md for the reasons:
- when to use it;
- the tokens and rules from "UI conventions": one neutral ramp, brand ramp, shadow means floating, radius by size, no px font sizes, paired fill tokens, .paper, rail ink;
- the primitives to reach for before writing a div (PageHeader, Panel, Toolbar, Table stack, EmptyState, Sheet, Dialog, DataBadge, DateField);
- the phone rules ([1.181.0]) and "a refusal is said beside the button";
- wording: plain words, name the thing that changed, one name per thing (a screen is called what its sidebar calls it), sentence case, never "successfully", a failed read is never an empty state;
- a finishing checklist for any UI change: check:widths at 320, 360, 768, 1024, 1280 and FONT=130; phone-layout.spec.js; text-scale.spec.js; checkContrast.js and checkFillRoles.js; the prose scan; paperLabels.test.js; a look at light and dark.
Use it for B4 and all of Part C, and note in the log where it helped and where it was wrong.

C2. Audit. Open every screen of every staff role and the patient portal at 1280 and 360 px, light and dark. List what is hard to find, repeated, crowded or inconsistently worded, and rank the screens worst first. Write it to docs/round2-ui/AUDIT.md.

C3. Colour. Three directions that suit a clinic, are easy on the eyes and sit well with the clinic's logo, one of them today's green refined. Each is a token set in index.css and nothing else: no colour written into a component. Each passes checkContrast.js and checkFillRoles.js in light and dark and has a revalidated chart pair (chartTheme.js keeps its evidence). Ship the one you recommend as the branch's default, keep the other two switchable by changing one line, and say which line.

C4. Wording. One pass over every label, heading, button, empty state, error and toast against the skill's wording rules. A label paperLabels.test.js holds is renamed only where it is wrong, unclear, or says the same thing as another label; change the test with it and log old to new. Keep every data-testid, and keep accessible names that specs use unless the rename is in your log.

C5. Structure. The public Services page is the standard I liked. Restructure the five screens your audit ranks worst, and regroup the sidebar for a role only where the audit shows people cannot find a screen. For every other screen, write what you would change and why in docs/round2-ui/PROPOSALS.md and do not build it.

C6. Show me. For each changed screen, before and after screenshots at 1280 and 360 px in docs/round2-ui/, committed on the branch, with a one-page docs/round2-ui/README.md: what changed, the three colour directions side by side on Today, the Desk, the portal's Home and the booking dialog, and the renamed labels.

RUN RULES
- Parts A and B: one branch per part off the last green commit, merged into main when green. Part C: branch round2-ui, not merged. Local commits only: no push, no amend, no force.
- Additive migrations with --rollback, folded into schema.sql, an entry in migrations.md, CLAUDE.md updated without waiting for me. Never migrateDb.js. Never read, print or edit .env files. Local development database only; if a script reports production or a remote database, stop the run.
- Where this message and CLAUDE.md are silent: choose what changes least and can be undone. Anything that would block a patient, delete or hide data, change a charge or widen who sees a record is built switched off or left out. Log the question, the options, the choice and where to change it.
- Never retry or route around a command a safety check or permission prompt refused; log it and continue with what does not depend on it.
- Never weaken a test: no deleted assertion, no .skip, no loosened expectation, except where this message changed the rule it checked, and then the log says which. No new dependency; skip the item and log it.
- Three real attempts at a failure, then log it and go on if it is isolated. If a part leaves sign-in, booking or payment broken or more than 10 specs failing and you cannot fix it, leave its branch unmerged, roll back its migrations and go on to the next part from the last green commit.
- End of each part: a backup before its first migration; backend and frontend unit tests, lint, prose scan, verifyRbacWiring, the fresh-build schema comparison, check:widths at 320, 360, 768, 1024 and 1280 and at FONT=130, one full E2E run on a purged database (servers 5001 and 5174, never two runs at once), then purge. Part C's branch must pass the same checks.

FINAL REPORT (and the last section of docs/ROUND2_LOG.md), in this order
1. Needed me: every place you would have stopped. The question, what you chose, how to change it.
2. Commands refused or blocked.
3. Each part: finished, partly finished or unmerged, with test counts.
4. Tests still failing and why. Bugs found and not fixed.
5. For the paper: labels renamed (old to new), the table, column, index and constraint counts on main and on round2-ui, the diagrams to regenerate, and the parts of the paper each change touches.
6. The exact commands Steven runs after pulling main.
7. The UI branch: how to open it, which colour direction is the default and the line that switches it, and the one command that merges it if I approve.
Keep the report short and put the detail in the log.

# Patient data inventory

Phase 5.3 of the panel's feedback: a report, and nothing in it changes the system. Every table and upload
folder that holds information about a patient, what it is for, and how long it is kept today. Written
from the schema (`database/schema.sql`, 2026-11-29) and `backend/src/config/upload.js`. "Needed for"
names the reason the clinic holds it: DOH (a licensed diagnostic clinic's records), BIR / billing (the
money and the receipts), RA 10173 audit (who did what with personal data), or the clinic's own running
of the day. The last section lists what no such need justifies.

Retention today, for all of it unless the row says otherwise: a patient record is archived after 10
years with no activity and never deleted ([1.162.0]); the Activity Log keeps PHI reads 2 years and
everything else 10 ([1.162.0]); nightly backups keep 30 days of the database and the uploads ([1.148.0]).

## Tables

| Table | What it holds about a patient | Purpose | Needed for |
|---|---|---|---|
| `patients` | Name, birthdate, sex, address, contact number, email, emergency contact name and number, patient type, avatar path, the portal account it belongs to and how (relationship, consent basis), archive and unlink stamps | Who the patient is; the record every visit hangs on | DOH (identifying the patient on each report), billing |
| `users` | A patient's portal account: name, email, contact number, password hash, Google id, avatar, lockout and session stamps, terms accepted, tour seen | Signing in to the portal | The portal; RA 10173 (consent at sign-up) |
| `patient_visits` | Each visit: queue ticket, status, referring physician and clinical notes, doctor's request file, discount claimed (type, ID number, ID photo), feedback comment and channel, booked online or not, payment and message stamps | The visit itself, the bill's basis, the queue | DOH, billing (statutory discounts need the ID number) |
| `visit_tests` | Which tests each visit had, price at the time, status, who performed an exam and when, package share | What was done and charged | DOH, billing |
| `test_results` | Each report version: file path and original name, findings and remarks typed before files, who recorded, released and authorised it, verification code, emailed and delivery stamps | The result itself and its history | DOH (the result record), RA 10173 (who released it) |
| `appointments` | Bookings: date and window, status, reference, notes, reschedule reason, reminder and hold stamps | Booking | Running the clinic |
| `payments` | Amount, method, reference, receipt number, who took it, when | The receipt | BIR / billing |
| `payment_refunds`, `payment_refund_tests` | Why and how money went back, and for which tests | The two recorded refund cases | BIR / billing, audit |
| `payment_submissions` | A patient's proof of an online transfer: screenshot path, reference, amount claimed and confirmed, review | Online payment | Billing |
| `hmo_requests`, `hmo_request_tests` | HMO, member number, approval code, card photo path, decision, who decided and why | The HMO claim | Billing (a receivable), the HMO's own audit |
| `patient_invitations` | The address a walk-in's record was offered to, whose it is, who agreed, tries | Joining a record to a portal account | RA 10173 (the consent behind a link) |
| `auth_codes` | Pending sign-up details (name, email, contact number, password hash) until the emailed code is entered; reset and email-change codes | Proving an address before an account exists | Security |
| `visit_feedback_answers` | A patient's answers to the paper form's four questions | The feedback report | The clinic's own quality work |
| `notification_events`, `notification_reads` | Staff notices that name a patient and a booking or receipt | Telling staff | Running the clinic |
| `audit_log` | Every change and every PHI read, with a description that may name the patient; archived copies of dropped data (typed result values, critical flags, old booking times) | Who did what | RA 10173 audit; the archives are the only copy of what migrations removed |
| `cash_counts` | No patient data (amounts and who counted) | The drawer | Billing |

The other tables (catalogue, roles, permissions, schedule, settings, licences, announcements, counters,
payment methods, HMO providers, discount types, feedback questions) hold no patient data. `staff_licenses`
holds staff data (PRC numbers and expiry dates), not patient data.

## Upload folders (`backend/uploads/`)

| Folder | What it holds | Purpose | Needed for | Kept |
|---|---|---|---|---|
| `results/` | Report files (PDF, image, Word, spreadsheet), every version | The result | DOH | With the record; no deletion today. Phase 5.1 adds an optional purge, off. |
| `doctor-requests/` | The doctor's signed request a patient uploaded with a booking | Proof the test was requested (required for an HMO claim) | DOH, the HMO | With the visit |
| `discount-ids/` | Photo of a Senior Citizen / PWD ID declared when booking online | Proof for the statutory discount | BIR (the discount must be supported) | With the visit |
| `hmo-cards/` | HMO card photos | Evidence for the claim | The HMO | One year, then pruned (`pruneHmoCards.js`, daily retention pass) |
| `payments/` | Screenshots of online transfers | Proof of payment | Billing | With the submission |
| `avatars/` | A patient's or staff member's own profile picture | Recognising an account | Nothing the clinic must keep | Until replaced |

Backups (`BACKUP_DIR`, and `BACKUP_COPY_DIR` when set) hold encrypted copies of all of the above for 30 days.

## Held with no DOH, billing or audit need

- **`users.avatar_path` and `uploads/avatars/`**: a patient's photo of themselves. It identifies nobody to
  the clinic that the record does not already, and nothing requires it. It is the patient's choice to add.
- **`patient_visits` feedback columns and `visit_feedback_answers`**: kept for the clinic's quality report,
  with the patient's name hidden when they asked. No regulator asks for them; the clinic's own purpose
  justifies them, and they could carry a shorter retention than the clinical record.
- **`auth_codes` rows after they are spent or expired**: pending sign-up details (including a password
  hash) for an account that was never created. Nothing needs them once the code is spent or lapsed.
- **`notification_events` text naming a patient**: staff notices outlive their use; the daily pass prunes
  read ones at 30 days and unread at 90, which is the right shape.
- **`patients.emergency_contact_*`**: a third person's name and number. Useful on the day; no record-keeping
  need once the patient has left.
- **Typed findings and remarks on old `test_results` rows**: superseded by the attached report since
  [1.94.0]; they remain as history of what was released.

None of these is changed by this report.

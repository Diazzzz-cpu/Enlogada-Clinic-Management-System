# Capstone paper diagrams

The figures for *Design and Development of a Web-Based Clinic Management System for Enlogada
Ultrasound and Diagnostic Clinic*, drawn to match what the system actually does. The System
Architecture figure (Figure 2) keeps the layout and colours of the paper's first version.

Drawn in the style of a printed figure: draw.io, default shapes, black ink on white, the actor
icon for a flowchart header, a stick figure for a use case, nested flow corridors on the data flow
diagrams, and Workbench-style tables for the ERD. What changed is the content.

## Files

| File | Pages | Figures it replaces |
|---|---|---|
| `flowcharts.drawio` | 8 | the role flowcharts, plus a Super Admin chart the paper never had |
| `usecases.drawio` | 8 | the use case diagrams |
| `dfd-level0.drawio` | 9 | the per-actor Level 0 sheets, plus a context diagram showing all eight entities |
| `dfd-level1.drawio` | 8 | the per-actor Level 1 sheets |
| `erd.drawio` | 3 | the single ERD, split because 43 tables do not read on one page |
| `erd-overview.svg` | 1 | the ERD in the paper: every table on one page, key columns only (`node docs/diagrams/buildErdOverview.cjs`, also from the live database; it fails on a line through a table) |
| `png/erd-figure-35.png` | 1 | Figure 35, the ERD on the paper's landscape page: all 43 tables at 1.43 wide to 1 tall, in the MySQL Workbench look the paper's figure had (`node docs/diagrams/buildErdFigure35.cjs`, from the live database; it fails on a line through a table). The paper's first one was a picture pushed on a branch with nothing that made it |
| `../paper-figures/final/` | 66 | what goes in the paper: figure-2.png to figure-35.png in the paper's order, each 20 megapixels or less because Google Docs refuses over 25, plus the screenshots and code figures (`powershell -ExecutionPolicy Bypass -File buildPaperFinal.ps1`, after the exports) |
| `system-architecture.drawio` | 1 | Figure 2 (`node docs/diagrams/buildArchitecture.cjs`; fails if a table, route file or job is left off) |
| `png/` | 38 | exports at scale 3 for placing in the paper |

## Regenerating

    node docs/diagrams/buildDiagrams.cjs

The flowcharts, use cases and data flow diagrams come from the specs inside that script. The ERD is
read from the live database, so it cannot drift from the schema: tables, columns, PostgreSQL types,
nullability, primary keys and foreign keys are all queried, and the script fails loudly if a table
is missing from one of the three sheets.

Checking the diagrams for missing decision branches, dead ends, crossings, overlaps, long labels, and any flow on one DFD level and not the other:

    node docs/diagrams/checkDiagrams.cjs

Re-exporting the images (run from inside `docs/diagrams/`):

    powershell -ExecutionPolicy Bypass -File exportPng.ps1

It needs draw.io desktop, installed for all users or for one (`winget install JGraph.Draw --scope user`).

## Two things that will bite

**draw.io's `-p` page index is one-based.** Passing `0` exports the first page without an error, so
a whole run comes out shifted by one and the files look fine until you read them.

**draw.io 32 stops drawing past about 33 million pixels, and says nothing.** It writes the image
anyway, with the right-hand columns or the bottom third simply missing. `exportPng.ps1` therefore
exports at scale 3 unless the page would pass 30 million pixels or 8000 px on a side, and then at
the largest scale that fits (2.4 to 2.9 for eight pages). Look at the PNGs: a clipped one looks finished.

**Never edit the `.drawio` files by hand.** Change the specs in `buildDiagrams.cjs`, run
`checkDiagrams.cjs` until it prints `Clean.`, and re-export the PNGs so the next regeneration never
throws work away.

## What these diagrams assert about the system

Worth knowing before a panelist asks, because each one differs from the old figures:

- There is no veterinary branch anywhere. Pet patients were removed from the system.
- **Five roles sign in in two steps.** Super Admin, Admin, Laboratory, Ultrasound and X-Ray enter a 6-digit code from an authenticator app between Access Granted? and Today; Receptionist and Cashier do not, because their roles are off by default. Which roles ask is a switch the Super Admin sets on Who Sees What, and a lost phone is reset on Staff Accounts by someone else. The DFDs carry the authenticator code into Manage Login on both levels.
- A refused login asks **Forgot Password?** on all eight flowcharts: no tries again, yes resets by a code emailed to the address, and both return to Login. A patient logs in only on the way to booking, because the services are public, and a new account's emailed code finishes the sign-up already signed in.
- A patient's account holds **its owner and children under 18**, so the patient chooses their own profile or a child's. A test or package for one sex only is not offered to the other.
- A booking is for a **two-hour arrival window**, not a time, and the patient ticks that they will be at the clinic by the time shown (20 minutes before the window opens). A booking holds **no place in line**: patients are served in the order they arrive, after priority patients (senior, PWD, pregnant with the prenatal book seen, or ASAP with a reason), whom the desk marks when the visit joins the queue.
- A booking issues a reference and confirmation email first. A self-pay booking holds its place in the window for 60 minutes while the patient confirms final tests, pays via GCash or bank transfer, and uploads proof; an HMO booking holds its place until its own start time while an Admin decides the claim (refused, the patient has 60 minutes to pay it). Neither paid nor approved in time, the place in the window is released and the patient emailed. The **QR booking pass** is issued only once the booking is paid or HMO-approved.
- A patient **moves their own booking** with a reason, and it takes effect at once: no one approves it, and the desk is notified. They can do so until they check in. That is why the DFD flow reads "New date, arrival window and reason", not a request.
- The **queue ticket** is issued later, at check-in or walk-in registration at the Front Desk, once the visit's tests are chosen: a visit is never opened without them.
- A visit reaches its department only once it is **paid**. An HMO patient still goes to the cashier, whose receipt covers the patient's share (₱0 when the HMO approved everything).
- Before taking payment, the cashier confirms the final list of tests with the patient and issues the **receipt** (never the queue number). A pending HMO decision stops the till unless the claim is withdrawn and the bill charged in full.
- A paid receipt is final, with **two recorded refund cases**: the clinic cannot perform a test, or a payment was recorded by mistake. Only a Super Admin refunds, never on a receipt they took themselves, and the patient is emailed.
- The cashier **counts the drawer** at the end of the day. The server adds up the count, and a difference needs a note. Super Admin can switch from one shared drawer to one per cashier.
- A mistake can be taken back: the desk **undoes a check-in** until a department has started, and a department **withdraws** a report on the wrong patient or file. A wrong figure is amended instead.
- With **no test result uploaded** by the test's own result time after a patient joins the queue (1 to 3 hours, set per test; 60 minutes for a test without one), or 15 minutes before closing, the department, Admin and Super Admin are alerted until it is uploaded.
- A department **records who collected a printed report** (once per version, corrected only with a reason), shown on its History and carried as the collection record on both DFD levels.
- **No report is printed in the system**: the clinic prints its reports outside it. History views, downloads or emails a report, and Patient Records holds no results: an Admin opens the patient's file, a department sees the tests the patient had with it and when.
- An Admin prints or exports the **Logbook** (one line per test performed), records staff **PRC licences**, and sets each department's **booking capacity** per arrival window. The Super Admin also reads the **Regulatory Reports**.
- A patient adding a profile attaches a **valid ID** (18 and over) or the child's **signed guardian consent form** (downloaded with the guardian's name printed), and the desk or an Admin **checks it** from Patient Records. Process **33.0 Separate Adult Records** is the daily job: a record leaves an account at 18 after the account is told, once nothing is open.
- An Admin or Super Admin **posts announcements** on the home page for a set number of days, edits them or ends them early (store D12, process 32.0). A department reads its own **Logbook** from Patient Records, and only Admin and Super Admin print or export it.
- An HMO covering only part of a package ends its price, and each test goes back to its own price.
- A walk-in's record reaches a portal account by **invitation**, never by the desk linking it.
- There is no waiting-room screen and no Call button; both are future recommendations in the paper.
- Bookings and visits are never cancelled or marked no-show by hand. Unpaid bookings and unpaid visits expire automatically on a timer and log the expiry to the Activity Log; paid bookings that need another date are rescheduled.
- An Admin decides HMO claims (a claim on a booking must be decided by the booking's start time, shown as "decide by") and generates four-tab A4/Excel reports, but cannot write or release a diagnostic result; the department does that.
- Laboratory, Ultrasound and X-Ray attach and authorise a report file, placing a marked digital copy with a verification code in the patient's portal. Emailing the report to the patient is an optional choice after release or from History, never automatic on release. (From [1.129.0] to [1.143.0] X-ray only marked its exams done; those exams still read Done, with no report.)
- Results keep their history: an amendment releases a new version and the previous one stays on record.
- Patients can answer a visit feedback survey in the portal (or have a paper form recorded by the Receptionist from Visit History), and Admin / Super Admin manage the survey questions.


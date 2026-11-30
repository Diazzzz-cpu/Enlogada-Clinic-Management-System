const fs = require('fs');
const path = require('path');
const db = require('../config/database');
const testRepository = require('../repositories/testRepository');
const packageRepository = require('../repositories/packageRepository');
const packageService = require('./packageService');
const visitRepository = require('../repositories/visitRepository');
const patientService = require('./patientService');
const auditService = require('./auditService');
const paymentRepository = require('../repositories/paymentRepository');
const { assertNoProofWaiting } = require('./billLock');
const { HMO_CARD_UPLOAD_ROOT } = require('../config/upload');
const { assertNoRepeat, logConfirmed } = require('./repeatTestGuard');
const { assertTestsAllowed } = require('./sexLimitGuard');
const accountHolderGuard = require('./accountHolderGuard');
const clinicOnlyGuard = require('./clinicOnlyGuard');
const { parseSexLimit, mixedMessage } = require('../utils/sexLimit');
const { DIAGNOSTIC_CATEGORIES } = require('../constants/modality');

/** [1.188.0] `undefined` when not sent; '', null and false all mean "not clinic-only". */
const parseClinicOnly = (value) => (value === undefined ? undefined : value === true || value === 'true');

/**
 * [1.192.0] How long a test takes, and which arrival windows it may be booked in. The same rule as
 * preparation: not sent (undefined) keeps it; sent empty (null or '') clears it. A value that is not
 * one is refused with a sentence, never stored as something else.
 */
const parseMinutes = (value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 480) {
    const error = new Error('Give the estimated time as whole minutes, from 1 to 480.');
    error.statusCode = 400;
    throw error;
  }
  return n;
};
// [1.202.0] How long until a test's RESULT is ready (the clinic wrote 1 to 3 hours beside every test).
// Not the time in the room (estimated_minutes): it judges the no-result alert and the worklist's badge.
const parseResultMinutes = (value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 1440) {
    const error = new Error('Give the time until the result is ready as whole minutes, from 1 to 1440.');
    error.statusCode = 400;
    throw error;
  }
  return n;
};
const parseWindowLimit = (value) => {
  if (value === undefined) return undefined;
  if (value === null || value === '' || value === 'any') return null;
  if (value === 'morning' || value === 'first') return value;
  const error = new Error('Choose when it can be booked: any window, morning windows only, or the first window only.');
  error.statusCode = 400;
  throw error;
};

// Mirrors appointmentService.js's assertClientOwnsPatient exactly. POST /tests/visit-tests
// authorizes the Client role (for self-service booking) but previously performed no ownership
// check at all — a client could attach tests to, and be billed against, any arbitrary
// patientVisitId. Known gap, deferred since the pre-implementation remediation pass; fixed here
// as part of Module 15 (visit_tests attachment is this module's own scope).
async function assertClientOwnsVisit(requestingUser, patientVisitId) {
  if (!requestingUser?.roles?.includes('Client')) return; // staff roles are not ownership-restricted
  const visit = await visitRepository.findVisitById(patientVisitId);
  if (!visit) {
    const error = new Error('Visit not found');
    error.statusCode = 404;
    throw error;
  }
  const patient = await patientService.getPatientById(visit.patient_id);
  if (patient.user_id !== requestingUser.userId) {
    const error = new Error('Access forbidden. This visit does not belong to your account.');
    error.statusCode = 403;
    throw error;
  }
  await accountHolderGuard.assertMayActFor(patient, requestingUser); // [1.187.0]
}

class TestService {
  async getAllTests(includeInactive = false) {
    return await testRepository.findAllTests(includeInactive);
  }

  async getTestById(id) {
    const test = await testRepository.findTestById(id);
    if (!test) {
      const error = new Error('Test not found');
      error.statusCode = 404;
      throw error;
    }
    return test;
  }

  /**
   * A service's name and price, checked wherever either is set. [1.124.0] A probe created a test
   * named three spaces (it appeared on the public Services page as a blank card), and a negative
   * or worded price reached the database as a 500.
   */
  checkTestFields({ name, price }, { required = false } = {}) {
    const refuse = (message) => {
      const error = new Error(message);
      error.statusCode = 400;
      throw error;
    };
    if (name !== undefined || required) {
      if (typeof name !== 'string' || !name.trim()) refuse('A service needs a name.');
      if (name.trim().length > 150) refuse('That name is too long.');
    }
    if (price !== undefined || required) {
      const n = Number(price);
      if (price === null || price === '' || !Number.isFinite(n) || n < 0 || n > 1_000_000) {
        refuse('Price must be a number from 0 to 1,000,000.');
      }
    }
  }

  /**
   * An offered service belongs to a department the clinic runs. [1.124.0] ECG keeps its category
   * row for history ([1.47.0]) but is not offered, and a probe added an active test to it: ECG
   * came back on the patient's booking picker as a department of one nameless test. A retired
   * service may sit there; an active one may not.
   */
  async assertOfferedDepartment(categoryId, isActive) {
    if (isActive === false) return;
    const category = (await testRepository.findAllCategories()).find((c) => c.id === Number(categoryId));
    if (!category) {
      const error = new Error('That department does not exist.');
      error.statusCode = 404;
      throw error;
    }
    if (!DIAGNOSTIC_CATEGORIES.includes(category.name)) {
      const error = new Error(`The clinic does not offer ${category.name}, so a service there cannot be active.`);
      error.statusCode = 400;
      throw error;
    }
  }

  async createTest(testData) {
    this.checkTestFields(testData, { required: true });
    await this.assertOfferedDepartment(testData.categoryId, testData.isActive);
    return await testRepository.createTest({
      ...testData, name: testData.name.trim(), sexLimit: parseSexLimit(testData.sexLimit) ?? null,
      releaseInPersonOnly: parseClinicOnly(testData.releaseInPersonOnly) ?? false,
      estimatedMinutes: parseMinutes(testData.estimatedMinutes) ?? null,
      resultMinutes: parseResultMinutes(testData.resultMinutes) ?? null,
      windowLimit: parseWindowLimit(testData.windowLimit) ?? null,
    });
  }

  /**
   * A new limit on a test must not leave a package holding it that nobody could book: one with a
   * Female-only and a Male-only test. [1.183.0] Refused, naming the package, rather than the package
   * quietly becoming unbookable.
   */
  async assertLimitFitsPackages(testId, testName, sexLimit) {
    if (!sexLimit) return;
    for (const pkg of await packageRepository.findOtherLimitsInPackagesHolding(testId)) {
      // [1.185.0] The package's own limit counts as much as another test's.
      const others = [...(pkg.limits || []), pkg.own_limit].filter(Boolean);
      if (others.some((l) => l !== sexLimit)) {
        const own = (limit) => (pkg.own_limit === limit ? [`${pkg.name} itself`] : []);
        const female = [...(sexLimit === 'Female' ? [testName] : []), ...pkg.female, ...own('Female')];
        const male = [...(sexLimit === 'Male' ? [testName] : []), ...pkg.male, ...own('Male')];
        const error = new Error(`${pkg.name}: ${mixedMessage({ female, male })} Take one of them out of the package first.`);
        error.statusCode = 409;
        throw error;
      }
    }
  }

  /**
   * An omitted field keeps what the row already has. It does NOT reset it.
   *
   * `testRepository.updateTest` writes every column unconditionally, so a caller that sends only
   * the fields it cares about silently destroys the ones it left out. The Services Catalogue's
   * status toggle did exactly that: it sent categoryId, name, price and isActive, and every
   * activate/deactivate wiped the test's patient preparation. Reproduced on Fasting Blood Sugar,
   * where it deleted "Nothing to eat or drink except water for 8 hours" — the sentence [1.25.0]
   * puts in the day-before reminder. The patient is then reminded of an appointment with no
   * fasting instruction, eats breakfast, and the visit is wasted.
   *
   * `isActive` had the same shape from the other direction: the controller defaulted an absent
   * value to `true`, so a PUT that omitted it would quietly re-activate a service someone had
   * deliberately taken off the public booking form.
   *
   * Distinguishing `undefined` (not sent) from `''`/`null` (sent, meaning clear it) is what makes
   * a partial update safe. Deciding it here rather than in the controller keeps it true for every
   * caller, including any future one that never reads this comment.
   */
  async updateTest(id, testData, requestingUser = null) {
    const existing = await testRepository.findTestById(id);
    if (!existing) {
      const error = new Error('Test not found');
      error.statusCode = 404;
      throw error;
    }
    this.checkTestFields(testData);
    await this.assertOfferedDepartment(
      testData.categoryId ?? existing.category_id,
      testData.isActive === undefined ? existing.is_active : testData.isActive
    );
    const isActive = testData.isActive === undefined ? existing.is_active : testData.isActive;
    // [1.183.0] The same rule as preparation: not sent keeps it, sent empty clears it.
    const sentLimit = parseSexLimit(testData.sexLimit);
    const sexLimit = sentLimit === undefined ? existing.sex_limit : sentLimit;
    if (sexLimit !== existing.sex_limit) await this.assertLimitFitsPackages(existing.id, testData.name?.trim() || existing.name, sexLimit);
    return await db.withTransaction(async () => {
      const test = await testRepository.updateTest(id, {
        ...testData,
        ...(typeof testData.name === 'string' ? { name: testData.name.trim() } : {}),
        preparation: testData.preparation === undefined ? existing.preparation : testData.preparation,
        sexLimit,
        // [1.188.0] The same rule: not sent keeps it, sent empty clears it (false).
        releaseInPersonOnly: parseClinicOnly(testData.releaseInPersonOnly) ?? existing.release_in_person_only,
        // [1.192.0] Not sent keeps it; sent empty clears it.
        estimatedMinutes: parseMinutes(testData.estimatedMinutes) === undefined ? existing.estimated_minutes : parseMinutes(testData.estimatedMinutes),
        // [1.202.0] The same rule for the time until the result is ready.
        resultMinutes: parseResultMinutes(testData.resultMinutes) === undefined ? existing.result_minutes : parseResultMinutes(testData.resultMinutes),
        windowLimit: parseWindowLimit(testData.windowLimit) === undefined ? existing.window_limit : parseWindowLimit(testData.windowLimit),
        isActive,
      });
      // [1.158.0] Out of its packages when retired; a lower price can leave one dearer than its tests.
      const retired = existing.is_active && !isActive;
      const cheaper = isActive && Number(testData.price) < Number(existing.price);
      const { changes, notice } = retired || cheaper
        ? await packageService.afterTestChanged(test.id, { testName: test.name, retired, requestingUser })
        : { changes: [], notice: '' };
      return { ...test, packagesChanged: changes, packageNotice: notice };
    });
  }

  async updateTestPrice(id, price, requestingUser = null) {
    const existing = await testRepository.findTestById(id);
    if (!existing) {
      const error = new Error('Test not found');
      error.statusCode = 404;
      throw error;
    }
    this.checkTestFields({ price }, { required: false });
    if (price === undefined) {
      const error = new Error('Give the new price.');
      error.statusCode = 400;
      throw error;
    }
    return await db.withTransaction(async () => {
      const test = await testRepository.updateTestPrice(id, price);
      const { changes, notice } = Number(price) < Number(existing.price)
        ? await packageService.afterTestChanged(test.id, { testName: test.name, requestingUser })
        : { changes: [], notice: '' };
      return { ...test, packagesChanged: changes, packageNotice: notice };
    });
  }

  async getCategories() {
    return await testRepository.findAllCategories();
  }

  /**
   * Attaches a set of tests to a visit, pricing each at the catalogue price right now.
   *
   * All-or-nothing, and it did not used to be. The loop committed each test as it went, so a bad
   * id partway through — a test deleted since the page loaded, or simply mistyped — left the
   * earlier tests attached and then threw. The receptionist sees an error and retries the whole
   * list, which now collides with uq_visit_tests_visit_test and surfaces as a bare 500. Nothing
   * in any endpoint tells them which of the tests actually landed, and getBillingSummary prices
   * strictly from visit_tests, so the patient is billed for a partial workup while the missing
   * test never reaches its modality.
   *
   * Validating every id up front means a bad id costs nothing: the batch rolls back and the retry
   * is clean.
   *
   * No transaction and no ownership check of its own — both belong to the caller, because the two
   * callers need different ones. `addTestsToVisit` below wraps it for Reception's walk-in flow;
   * `appointmentService.createAppointment` calls it inside the transaction that is also minting
   * the visit.
   *
   * It must NOT call assertClientOwnsVisit. Under the booking transaction that helper would be
   * reading a `patient_visits` row the transaction has not committed — which used to mean a
   * different pooled connection and a guaranteed 404, and even now that every query joins the
   * ambient transaction it is redundant: appointmentService asserts ownership on the patient
   * before it opens the transaction, and then mints the visit itself.
   *
   * `options` [1.183.0]: `requestingUser` and `sexLimitReason`, for sexLimitGuard. A caller that
   * passes neither is treated as a patient: a test for the other sex is refused.
   */
  async attachTests(patientVisitId, testIds, options = {}) {
    // Normalised to numbers up front: JSON callers send numbers, multipart sends strings, and the
    // catalogue Map below is keyed on the integer id Postgres returns. A string id would miss
    // every lookup and report a perfectly real test as "not found".
    const uniqueIds = [...new Set((testIds || []).map((id) => parseInt(id, 10)))];
    if (uniqueIds.length === 0) return [];

    // One query for every price instead of one per test — this is the receptionist's hot path,
    // and a six-test workup was twelve round trips. It also matters inside the booking
    // transaction, where the per-id loop held the slot's advisory lock for its whole duration.
    const catalogue = await testRepository.findTestsByIds(uniqueIds);
    const byId = new Map(catalogue.map((t) => [t.id, t]));

    // Every id checked before anything is written, and all of them reported at once — the old
    // loop named only the first bad id, so a receptionist fixed them one round trip at a time.
    const missing = uniqueIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      const error = new Error(
        `Test${missing.length > 1 ? 's' : ''} with ID ${missing.join(', ')} not found`
      );
      error.statusCode = 404;
      throw error;
    }

    // [1.124.0] A retired service is not offered: the catalogue hides it, so it reached a visit or
    // a booking only by id, priced at whatever it last cost and routed to a department that no
    // longer does it. Both callers (the Desk, and booking) come through here.
    const retired = uniqueIds.map((id) => byId.get(id)).filter((t) => !t.is_active);
    if (retired.length > 0) {
      const error = new Error(
        `${retired.map((t) => t.name).join(', ')} ${retired.length > 1 ? 'are' : 'is'} no longer offered.`
      );
      error.statusCode = 400;
      throw error;
    }

    // [1.183.0] A service for the other sex: refused, or at the desk let through with a reason.
    await assertTestsAllowed(patientVisitId, uniqueIds.map((id) => byId.get(id)), {
      requestingUser: options.requestingUser, reason: options.sexLimitReason,
    });
    // [1.188.0] A clinic-only result, for a child: booked at the desk.
    await clinicOnlyGuard.assertTestsBookable(patientVisitId, uniqueIds.map((id) => byId.get(id)), options.requestingUser);

    for (const testId of uniqueIds) {
      await testRepository.addTestToVisit({
        patientVisitId,
        testId,
        priceAtTime: byId.get(testId).price
      });
    }

    // Re-read rather than collecting the inserts: addTestToVisit is ON CONFLICT DO NOTHING, so a
    // row that already existed returns undefined. Reading back gives the caller the true set.
    return await testRepository.findTestsByVisitId(patientVisitId);
  }

  /**
   * Take a test off a visit. [1.55.0]
   *
   * Reception attaches tests at registration, so the queue's job is EDITING that list — a patient
   * who changes their mind at the desk, or a test picked in error. There was no way to do it: the
   * dialog only ever added, so a wrong test stayed on the visit and reached the cashier as a
   * charge somebody had to explain.
   *
   * ── Four reasons to refuse, and each is a different kind of damage ──────────────────────────
   *
   *   the visit is PAID      the receipt froze what was charged. Removing a line afterwards makes
   *                          the bill disagree with a document the patient is holding, and the
   *                          drawer disagree with both.
   *   a RESULT exists        that is a clinical record. Superseded versions count: an amended
   *                          report's history is as much a record as its current version.
   *   status is not Pending  'Processing' means the department already has it; 'Waiting for
   *                          Release' means findings are written. Neither is reception's to undo.
   *   it belongs to a PACKAGE removing one component leaves the rest summing to less than the
   *                          bundle's fixed price while still calling itself that bundle. So the
   *                          whole package goes, or none of it does — and only if every line in it
   *                          passes the tests above.
   *
   * Returns what was actually removed, because for a package that is more than the caller asked
   * for and the screen has to be able to say so.
   */
  async removeTestFromVisit(visitTestId, requestingUser) {
    const line = await testRepository.findVisitTestForRemoval(visitTestId);
    if (!line) {
      const error = new Error('That test is not on this visit.');
      error.statusCode = 404;
      throw error;
    }

    await assertClientOwnsVisit(requestingUser, line.patient_visit_id);

    // [1.169.0] Checked and removed in one transaction, behind the visit's lock: two desks each taking
    // a different test off a two-test visit at the same moment both passed "not the last one" and left
    // the visit with nothing on it. The line is read again once the lock is held.
    const { removed, cards, removedPackage } = await db.withTransaction(async () => {
      await visitRepository.lockVisit(line.patient_visit_id);
      const now = await testRepository.findVisitTestForRemoval(visitTestId);
      if (!now) {
        const error = new Error('That test is not on this visit any more.');
        error.statusCode = 404;
        throw error;
      }
      Object.assign(line, now);

      const refuse = (message) => {
        const error = new Error(message);
        error.statusCode = 409;
        throw error;
      };

      if (line.visit_paid) {
        refuse('This visit has already been paid, so its tests can no longer change: the patient holds a receipt for this bill.');
      }
      await assertNoProofWaiting(line.patient_visit_id, 'its tests');
      if (line.has_result) {
        refuse(`${line.test_name} already has a result recorded. A result is a clinical record and cannot be removed by taking the test off the visit.`);
      }
      if (line.status !== 'Pending') {
        refuse(`${line.test_name} is already with the department (${line.status}), so it can no longer be taken off the visit.`);
      }

      // A bundle is removed whole. Every line in it must pass the same tests, or none moves.
      let ids = [visitTestId];
      let removedPackage = null;
      if (line.package_id) {
        const lines = await testRepository.findPackageLinesOnVisit(line.patient_visit_id, line.package_id);
        const blocked = lines.find((l) => l.has_result || l.status !== 'Pending');
        if (blocked) {
          refuse(`${line.package_name || 'This package'} cannot be removed: ${blocked.test_name} is already ${blocked.has_result ? 'reported' : blocked.status.toLowerCase()}. A package is billed as one price, so it is removed as one thing.`);
        }
        ids = lines.map((l) => l.id);
        removedPackage = line.package_name;
      }

      // [1.129.0] A visit is never left with nothing on it: an empty visit sat in the queue and at
      // the till with nothing to do or pay for. To drop everything, cancel the visit or booking.
      const removing = new Set(ids.map(Number));
      const onVisit = await testRepository.findTestsByVisitId(line.patient_visit_id);
      if (onVisit.filter((t) => !removing.has(Number(t.id)) && t.status !== 'Cancelled').length === 0) {
        // [1.146.0] There is no cancel [1.131.0]: the old advice named a button that is gone.
        refuse(`${removedPackage || line.test_name} is the only thing on this visit, and a visit needs at least one test. If the patient wants none of it, leave it unpaid: an unpaid walk-in is removed at the end of its day, and an unpaid booking when its time to pay runs out (the patient can also release it from their portal).`);
      }

      // [1.158.0] A line on an HMO claim. The foreign key answered "This is still in use", for good,
      // even once the HMO had refused: "my HMO said no, so I won't have that test" had no way through.
      // A refusal is the one that may come off, and what it said goes on the Activity Log, because the
      // claim line goes with it. Waiting or approved is the Admin's decision to change first.
      const claims = await testRepository.findClaimsOnLines(ids);
      const open = claims.find((c) => c.status !== 'Rejected');
      if (open) {
        refuse(open.status === 'Approved'
          ? `${open.provider_name} approved ${open.test_name}, so it cannot be taken off here. If the patient no longer wants it, an Admin changes that decision on Service Requests first.`
          : `${open.test_name} is waiting for ${open.provider_name}'s decision, so it cannot be taken off yet. An Admin records the HMO's answer on Service Requests first.`);
      }
      const refusedNote = claims.length
        ? ` (refused by ${claims[0].provider_name}: ${claims[0].reason || 'no reason recorded'})`
        : '';

      const done = await (async () => {
        const cardFiles = await testRepository.removeClaimLines(ids);
        const rows = await testRepository.deleteVisitTests(ids);
        await auditService.log({
          actorId: requestingUser?.userId,
          action: 'visit_test.removed',
          entityType: 'patient_visit',
          entityId: line.patient_visit_id,
          description: removedPackage
            ? `Removed package ${removedPackage} (${rows.length} tests) from the visit${refusedNote}`
            : `Removed ${line.test_name} from the visit${refusedNote}`,
        });
        return { removed: rows, cards: cardFiles, removedPackage };
      })();
      return done;
    });
    // After the commit: nothing refers to these now. A file left behind is only an orphan.
    for (const card of cards) {
      fs.promises.unlink(path.join(HMO_CARD_UPLOAD_ROOT, path.basename(card))).catch(() => {});
    }

    return { removed: removed.length, packageName: removedPackage, testName: line.test_name };
  }

  async addTestsToVisit(patientVisitId, testIds, requestingUser, packageIds = [], { confirmRepeatTests = false, sexLimitReason } = {}) {
    await assertClientOwnsVisit(requestingUser, patientVisitId);

    // [1.169.0] Checked and written in one transaction, behind the visit's lock, which taking payment
    // holds too: a test added while the cashier took payment went on after the bill was read, and the
    // patient's receipt did not include it.
    return await db.withTransaction(async () => {
    await visitRepository.lockVisit(patientVisitId);

    // ── A settled visit takes no more work ──────────────────────────────────────────────────
    //
    // Measured before this guard existed: pay a ₱190 visit, add a ₱190 Laboratory test, and the
    // new row is created with status 'Processing' — released straight to the department worklist,
    // because the visit is paid. The bill does not move, and POST /payments then refuses with
    // "This visit has already been paid" (uq_payments_one_paid_per_visit allows one settled row
    // per visit). So the clinic performs the test and has no way to charge for it.
    //
    // Refusing is the honest fix rather than re-opening billing: a second settled payment per
    // visit is exactly what that unique index exists to prevent, and a receipt already handed to
    // the patient should not silently acquire another line.
    //
    // Removal is refused on the same visits for the mirror reason — it would change a bill the
    // patient holds a receipt for. A paid visit is finished in both directions.
    if (await paymentRepository.hasPaidPayment(patientVisitId)) {
      const error = new Error(
        'This visit has already been paid, so tests can no longer be added to it. Start another visit for the extra tests: find the patient in Who\'s here at the Desk.'
      );
      error.statusCode = 409;
      throw error;
    }
    await assertNoProofWaiting(patientVisitId, 'its tests');

    // [1.124.0] Nor does a visit that is over. A probe added tests to a CANCELLED visit: they sat
    // on a ticket nobody would call, billed to a visit the till no longer lists.
    const visit = await visitRepository.findVisitById(patientVisitId);
    if (!visit) {
      const error = new Error('Visit not found');
      error.statusCode = 404;
      throw error;
    }
    if (visit.status === 'Cancelled' || visit.status === 'Completed') {
      const error = new Error(`This visit is ${visit.status.toLowerCase()}, so tests can no longer be added to it.`);
      error.statusCode = 409;
      throw error;
    }

    // [1.157.0] The same test on another of this patient's visits that day: this door too.
    const repeats = await assertNoRepeat({
      patientId: visit.patient_id,
      patientName: `${visit.first_name || 'This patient'} ${visit.last_name || ''}`.trim(),
      day: await visitRepository.findDayOfVisit(patientVisitId),
      testIds,
      packageIds,
      exceptVisitId: patientVisitId,
      requestingUser,
      confirmed: confirmRepeatTests,
    });

    // Standalone callers (Reception's walk-in flow) get their own transaction. Previously this
    // looped bare db.query calls, so a failure partway through left a half-attached visit.
    //
    // Packages ride inside the SAME transaction as the individual tests. A visit that took the
    // loose tests and then failed on the bundle would be billed for half a workup, and the patient
    // would be told the booking succeeded.
    //
    // Packages go in FIRST, deliberately. Both writes are ON CONFLICT DO NOTHING against
    // uq_visit_tests_visit_test, so whichever lands first sets the price for a test that appears
    // in both. The package's allocated share is the one to keep: a component inside a fixed-price
    // bundle must not silently revert to its list price and inflate the bundle.
    return await db.withTransaction(async () => {
      await packageService.attachPackages(patientVisitId, packageIds, { requestingUser });
      await this.attachTests(patientVisitId, testIds, { requestingUser, sexLimitReason });
      await logConfirmed(repeats, { visitId: patientVisitId, requestingUser });
      // Re-read rather than returning attachTests' value: it short-circuits to [] when there are
      // no loose tests, which for a package-only booking discarded the rows the line above had
      // just written and reported "0 test(s) added" for a visit carrying six.
      return await testRepository.findTestsByVisitId(patientVisitId);
    });
    });
  }

  async getVisitTests(patientVisitId) {
    return await testRepository.findTestsByVisitId(patientVisitId);
  }

  async updateVisitTestStatus(visitTestId, status) {
    return await testRepository.updateVisitTestStatus(visitTestId, status);
  }
}

module.exports = new TestService();

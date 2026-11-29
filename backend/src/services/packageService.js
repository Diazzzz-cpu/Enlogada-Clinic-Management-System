const packageRepository = require('../repositories/packageRepository');
const testRepository = require('../repositories/testRepository');
const visitRepository = require('../repositories/visitRepository');
const db = require('../config/database');
const { ValidationError, ConflictError } = require('../errors');
const { findOverlap, sharedTests, overlapMessage, onVisitMessage } = require('../utils/packageOverlap');
const paymentRepository = require('../repositories/paymentRepository');
const { whyOffSale, describeChanges, offSaleNote } = require('../utils/packageFit');
const { pricePackages } = require('../utils/packageHmoPrice');
const auditService = require('./auditService');
const { assertPackagesAllowed } = require('./sexLimitGuard');
const clinicOnlyGuard = require('./clinicOnlyGuard');
const { packageSexLimit, mixedMessage, parseSexLimit } = require('../utils/sexLimit');

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const peso = (n) => `₱${Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The clinic's package deals. See migrations.md [1.45.0].
 *
 * ── The one piece of real logic here: allocation ─────────────────────────────────────────────
 *
 * A package is sold at a fixed price, but it is BOOKED as its component tests, because that is
 * what reaches each department's worklist. So the fixed price has to be spread back across those
 * components, and the split has to be exact — `visit_tests.price_at_time` is what every downstream
 * total is computed from (the visit subtotal, the statutory discount base, the cashier's drawer,
 * and `reportRepository`'s per-department revenue share). A split that does not sum to the package
 * price is a visit that bills the wrong amount.
 *
 * Proportional to list price, with the rounding remainder placed on the largest component:
 *
 *     Package A ₱1,450, components at list ₱1,150
 *       Pelvic Ultrasound 500 -> 630.43     CBC              180 -> 226.96
 *       Blood Typing      190 -> 239.57     Hepa B Screening 190 -> 239.57
 *       Urinalysis         90 -> 113.47     HIV Screening      0 ->   0.00
 *                                                            sum = 1450.00
 *
 * Proportional rather than even, because the components are not equal work: an even split would
 * credit a ₱90 urinalysis and a ₱500 ultrasound identically, and the per-department revenue report
 * would then quietly misstate which department earned the money.
 */
class PackageService {
  /** Active packages, shaped one object per package with a `tests` array. */
  async listActive() {
    return this.shape(await packageRepository.findActiveWithItems());
  }

  /** Every package, retired ones included, for the management screen. */
  async listAll() {
    return this.shape(await packageRepository.findAllWithItems(), true);
  }

  /** Rows (one per component) -> one object per package with a `tests` array. */
  shape(rows, includeInactive = false) {
    const byId = new Map();
    for (const r of rows) {
      if (!byId.has(r.id)) {
        byId.set(r.id, {
          id: r.id, code: r.code, name: r.name, price: r.price,
          description: r.description,
          // [1.185.0] Its own limit, as set on the form; `sexLimit` below is what it is for in the end.
          ownSexLimit: r.sex_limit || null,
          ...(includeInactive ? { isActive: r.is_active, retiredTests: r.retired_tests || [] } : {}),
          tests: [],
        });
      }
      // LEFT JOIN: a package with no components yet yields one row of nulls, and it is a real
      // package that the screen has to be able to show and finish.
      if (r.test_id) {
        byId.get(r.id).tests.push({
          id: r.test_id, name: r.test_name, price: r.test_price,
          preparation: r.test_preparation, categoryName: r.category_name,
          sexLimit: r.test_sex_limit || null,
          clinicOnly: Boolean(r.test_clinic_only), // [1.188.0]
        });
      }
    }
    // [1.183.0] A package is for one sex when any of its tests is, so the picker can say so before a
    // tick and the server is never the first to tell a patient.
    const packages = [...byId.values()].map((pkg) => ({ ...pkg, sexLimit: packageSexLimit(pkg.tests, pkg.ownSexLimit).limit }));
    if (!includeInactive) return packages;
    return packages.map((pkg) => ({
      ...pkg,
      // [1.159.0] What to fix before patients can see it, in a sentence, on the screen where it is fixed.
      offSaleNote: pkg.isActive ? null : offSaleNote({
        price: pkg.price,
        testsLeft: pkg.tests.length,
        listTotal: pkg.tests.reduce((sum, t) => sum + Number(t.price || 0), 0),
        retiredTests: pkg.retiredTests,
      }),
    }));
  }

  /**
   * Create or update a package and its component list together, in one transaction.
   *
   * Together, because a package IS its price plus its components: committing one without the other
   * leaves a bundle that charges for work it no longer contains, or contains work it does not
   * charge for. Both are wrong in a way that reaches a patient's bill.
   */
  async save(id, { code, name, price, description, isActive, testIds, sexLimit: sentLimit }) {
    // [1.185.0] The package's own limit: not sent keeps it, sent empty clears it.
    const sexLimit = parseSexLimit(sentLimit);
    let chosenTests = null;
    if (testIds !== undefined) {
      if (!Array.isArray(testIds)) {
        const error = new Error('List the tests in the package.');
        error.statusCode = 400;
        throw error;
      }
      const unique = [...new Set(testIds.map((t) => parseInt(t, 10)))];
      if (unique.length < 2) {
        const error = new Error('A package needs at least two tests — otherwise it is just a test.');
        error.statusCode = 400;
        throw error;
      }
      const found = await testRepository.findTestsByIds(unique);
      const missing = unique.filter((tid) => !found.some((t) => t.id === tid));
      if (missing.length) {
        const error = new Error(`Test${missing.length > 1 ? 's' : ''} with ID ${missing.join(', ')} not found`);
        error.statusCode = 404;
        throw error;
      }
      // [1.124.0] A probe built a package around a retired test: booking it would put a service
      // the clinic no longer does onto a patient's visit, at a share of the package price.
      const retired = found.filter((t) => !t.is_active);
      if (retired.length) {
        const error = new Error(`${retired.map((t) => t.name).join(', ')} ${retired.length > 1 ? 'are' : 'is'} no longer offered, so it cannot be in a package.`);
        error.statusCode = 400;
        throw error;
      }
      chosenTests = found;
    }

    await this.assertSexLimitFits(id, { name, sexLimit, chosenTests });
    await this.assertWorthBuying(id, { price, isActive, chosenTests });
    await this.assertNameFree(id, { name, isActive });

    return await db.withTransaction(async () => {
      let pkg;
      if (id) {
        pkg = await packageRepository.update(id, { code, name, price, description, isActive, sexLimit });
        if (!pkg) {
          const error = new Error(`Package ${id} not found`);
          error.statusCode = 404;
          throw error;
        }
      } else {
        pkg = await packageRepository.create({ code, name, price, description, sexLimit: sexLimit ?? null });
      }
      if (testIds !== undefined) {
        await packageRepository.setItems(pkg.id, [...new Set(testIds.map((t) => parseInt(t, 10)))]);
      }
      return pkg;
    });
  }

  /**
   * What a change to a test does to the packages holding it. [1.158.0] In the caller's transaction, so
   * the test and its packages move together.
   *
   * Retired: it comes out of every package, on sale or not, so offering one again can never bring it
   * back. Reactivating does not put it back: what a package holds is someone's decision. Either way, a
   * package on sale that no longer fits (utils/packageFit.js) goes off sale. Visits already made keep
   * their lines and their price: a paid one the clinic can no longer do is a recorded refund [1.155.0].
   *
   * @returns {Promise<{ changes: object[], notice: string }>}
   */
  async afterTestChanged(testId, { testName, retired = false, requestingUser = null }) {
    const holding = await packageRepository.findHolding(testId);
    if (holding.length === 0) return { changes: [], notice: '' };
    if (retired) await packageRepository.removeTestFromPackages(testId);

    const changes = [];
    for (const pkg of holding) {
      const listTotal = Number(pkg.others_total) + (retired ? 0 : Number(pkg.test_price));
      const testsLeft = pkg.tests_left + (retired ? 0 : 1);
      const offSale = pkg.is_active ? whyOffSale({ price: pkg.price, testsLeft, listTotal }) : null;
      if (offSale) await packageRepository.update(pkg.id, { isActive: false });
      // [1.159.0] Named on the package's note until it is offered again. One staying on sale has nothing
      // to fix, and was told about at the moment it happened.
      if (retired && (offSale || !pkg.is_active)) await packageRepository.noteRetiredTest(pkg.id, testId);
      if (!retired && !offSale) continue;
      changes.push({
        id: pkg.id, name: pkg.name, price: pkg.price, testsLeft, listTotal, wasOffered: pkg.is_active, offSale,
      });
      await auditService.log({
        actorId: requestingUser?.userId,
        action: offSale ? 'package.taken_off_sale' : 'package.test_removed',
        entityType: 'test_package',
        entityId: pkg.id,
        description: offSale
          ? `${pkg.name} taken off sale after a change to ${testName}: ${offSale === 'too_few' ? `${testsLeft} test(s) left` : `₱${pkg.price} against ₱${listTotal.toFixed(2)} of tests`}`
          : `${testName} retired, so it came out of ${pkg.name}`,
      });
    }
    // A retired package losing a test is on its record; the person acting need only hear about sales.
    const told = changes.filter((c) => c.wasOffered);
    return { changes: told, notice: describeChanges({ testName, retired, changes: told }) };
  }

  /**
   * Nobody could book a package whose tests, or whose own limit, are for both sexes. [1.183.0] [1.185.0]
   * Asked with the tests being saved, or the ones it holds now when only the limit changes.
   */
  async assertSexLimitFits(id, { name, sexLimit, chosenTests }) {
    if (sexLimit === undefined && !chosenTests) return;
    const current = id ? await packageRepository.findByIdsWithItems([id]) : [];
    const tests = chosenTests
      ? chosenTests.map((t) => ({ name: t.name, sexLimit: t.sex_limit }))
      : current.map((r) => ({ name: r.test_name, sexLimit: r.test_sex_limit }));
    const own = sexLimit !== undefined ? sexLimit : (current[0]?.sex_limit ?? null);
    if (!packageSexLimit(tests, own).mixed) return;
    const label = `${name || current[0]?.name || 'This package'} itself`;
    throw new ValidationError(mixedMessage({
      female: [...tests.filter((t) => t.sexLimit === 'Female').map((t) => t.name), ...(own === 'Female' ? [label] : [])],
      male: [...tests.filter((t) => t.sexLimit === 'Male').map((t) => t.name), ...(own === 'Male' ? [label] : [])],
    }));
  }

  /**
   * Two packages on offer under one name cannot be told apart on the booking screen. [1.157.0] A
   * service's name was already unique in its department; a package's code was, and its name was not.
   * Checked when naming one or offering one again, so a retired one may share a name until then.
   */
  async assertNameFree(id, { name, isActive }) {
    if (isActive === false || (name === undefined && isActive !== true)) return;
    const wanted = name !== undefined ? name : (await packageRepository.findByIdsWithItems([id]))[0]?.name;
    if (!wanted) return;
    const taken = await packageRepository.findOfferedByName(wanted, id ? Number(id) : null);
    if (taken) throw new ConflictError(`${taken.name} is already on offer under that name. Give this one another name.`);
  }

  /**
   * A package never costs more than its tests bought separately. [1.157.0] A probe priced two tests
   * worth ₱370 at ₱99,999 and it saved: a bundle dearer than its parts is a surcharge wearing the word
   * "package", and the booking screen offers it above the tests as the cheaper way to buy them.
   *
   * Asked only when the price or the tests are being set. Retiring a package, or a list price falling
   * later, must never stop a package being taken off sale.
   */
  async assertWorthBuying(id, { price, isActive, chosenTests }) {
    if (isActive === false || (price === undefined && !chosenTests && isActive !== true)) return;

    const current = id ? await packageRepository.findByIdsWithItems([id]) : [];
    // [1.158.0] Offered again as it stands: a test retired from it since must not bring it back short.
    if (!chosenTests && id && isActive === true && current.length < 2) {
      throw new ValidationError('This package has fewer than two tests left. Add its tests before offering it again.');
    }
    const priceNow = price !== undefined
      ? price
      : (current[0]?.price ?? (id ? (await packageRepository.findById(id))?.price : undefined));
    const parts = chosenTests
      ? chosenTests.map((t) => t.price)
      : current.map((r) => r.test_price);
    const listTotal = parts.reduce((sum, p) => sum + Number(p || 0), 0);

    if (priceNow === undefined || listTotal === 0) return;
    if (Number(priceNow) > listTotal) {
      throw new ValidationError(
        `A package has to cost less than its tests bought separately, and these come to ${peso(listTotal)}. Lower the price of ${peso(priceNow)}.`
      );
    }
  }

  /**
   * Spread a package price across its components so the parts sum to the whole, exactly.
   *
   * Returns [{ testId, priceAtTime }]. Exported for its own sake so the arithmetic can be tested
   * without touching a visit.
   */
  allocate(packagePrice, components) {
    const price = round2(packagePrice);
    if (components.length === 0) return [];

    const listTotal = components.reduce((sum, c) => sum + Number(c.price || 0), 0);

    // Every component priceless (or a free package): fall back to an even split, because
    // proportional has nothing to be proportional TO. Same exact-sum guarantee.
    const shares = components.map((c) => {
      const weight = listTotal > 0 ? Number(c.price || 0) / listTotal : 1 / components.length;
      return { testId: c.testId, listPrice: Number(c.price || 0), priceAtTime: round2(price * weight) };
    });

    // Rounding remainder onto the largest component, so the sum is the package price to the
    // centavo. Largest rather than first: a few centavos land where they are least visible as a
    // proportion, and it is deterministic for the same input.
    const allocated = shares.reduce((sum, s) => sum + s.priceAtTime, 0);
    const remainder = round2(price - allocated);
    if (remainder !== 0) {
      let target = 0;
      for (let i = 1; i < shares.length; i += 1) {
        if (shares[i].priceAtTime > shares[target].priceAtTime) target = i;
      }
      shares[target].priceAtTime = round2(shares[target].priceAtTime + remainder);
    }

    return shares.map(({ testId, priceAtTime }) => ({ testId, priceAtTime }));
  }

  /**
   * Attach one or more packages to a visit, expanded into their component tests.
   *
   * No transaction of its own — the caller owns that, exactly as `testService.attachTests` does,
   * because booking calls this inside the transaction that is also minting the visit.
   *
   * A component that is ALSO booked individually on the same visit collides with
   * `uq_visit_tests_visit_test`. `addTestToVisit` is ON CONFLICT DO NOTHING, so the row that
   * landed first wins and the patient is not charged twice for one test — which is the right
   * outcome, and the reason the caller re-reads rather than trusting what it inserted.
   *
   * [1.157.0] Two PACKAGES sharing a test are refused, in one request (400) or against a package the
   * visit already carries (409): see utils/packageOverlap.js for what they billed. A package already on
   * the visit is left exactly as it is, which is what makes a re-sent booking safe. The visit's row is
   * locked first, so two requests at once cannot each find the other's package missing.
   */
  // `options.requestingUser` [1.188.0]: a clinic-only result for a child is booked at the desk.
  async attachPackages(patientVisitId, packageIds, options = {}) {
    const uniqueIds = [...new Set((packageIds || []).map((id) => parseInt(id, 10)))]
      .filter((id) => Number.isInteger(id));
    if (uniqueIds.length === 0) return [];

    const rows = await packageRepository.findByIdsWithItems(uniqueIds);

    // Group, then check every requested id resolved — all of them reported at once rather than
    // one round trip per bad id.
    const packages = new Map();
    for (const r of rows) {
      if (!packages.has(r.id)) {
        packages.set(r.id, { id: r.id, code: r.code, name: r.name, price: r.price, isActive: r.is_active, ownSexLimit: r.sex_limit || null, components: [] });
      }
      packages.get(r.id).components.push({
        testId: r.test_id, name: r.test_name, price: r.test_price, sexLimit: r.test_sex_limit, clinicOnly: Boolean(r.test_clinic_only),
      });
    }

    const missing = uniqueIds.filter((id) => !packages.has(id));
    if (missing.length > 0) {
      const error = new Error(
        `Package${missing.length > 1 ? 's' : ''} with ID ${missing.join(', ')} not found`
      );
      error.statusCode = 404;
      throw error;
    }

    const inactive = [...packages.values()].filter((p) => p.isActive === false);
    if (inactive.length > 0) {
      const error = new Error(
        `Package ${inactive.map((p) => p.code).join(', ')} is no longer offered`
      );
      error.statusCode = 400;
      throw error;
    }

    const chosen = [...packages.values()];
    const together = findOverlap(chosen);
    if (together) throw new ValidationError(overlapMessage(together));

    await visitRepository.lockVisit(patientVisitId);
    const onVisit = new Map();
    for (const line of await testRepository.findTestsByVisitId(patientVisitId)) {
      if (!line.package_id) continue;
      if (!onVisit.has(line.package_id)) {
        onVisit.set(line.package_id, { name: line.package_name, components: [] });
      }
      onVisit.get(line.package_id).components.push({ testId: line.test_id, name: line.test_name });
    }

    const toAttach = chosen.filter((pkg) => !onVisit.has(pkg.id));
    for (const pkg of toAttach) {
      for (const carried of onVisit.values()) {
        const shared = sharedTests(carried, pkg);
        if (shared.length > 0) {
          throw new ConflictError(onVisitMessage({ first: carried, second: pkg, shared }));
        }
      }
    }

    // [1.183.0] A package with a test for the other sex is refused whole, for everyone: no override.
    await assertPackagesAllowed(patientVisitId, toAttach);
    await clinicOnlyGuard.assertPackagesBookable(patientVisitId, toAttach, options.requestingUser);

    for (const pkg of toAttach) {
      for (const { testId, priceAtTime } of this.allocate(pkg.price, pkg.components)) {
        await testRepository.addTestToVisit({
          patientVisitId,
          testId,
          priceAtTime,
          packageId: pkg.id,
          listPrice: pkg.components.find((c) => c.testId === testId)?.price ?? null,
        });
      }
    }
    // A package that took over a loose test the HMO already approved starts out partly covered.
    if (toAttach.length > 0) await this.repriceForHmo(patientVisitId);

    return await testRepository.findTestsByVisitId(patientVisitId);
  }

  /**
   * Steven's rule: an HMO covering only part of a package ends the package price, and every test in it
   * goes back to its own (utils/packageHmoPrice.js). [1.159.0] Called in the transaction of whatever
   * changed a decision, and worked out from where the decisions now stand, so approving the rest puts
   * the package price back. price_at_time is rewritten because everything already reads it: the bill,
   * the discount base, the HMO report, the department sales and the refund shares.
   *
   * A paid visit is never touched: the patient holds a receipt for that bill.
   *
   * @returns {Promise<{ changed: object[], atOwnPrice: string[] }>} what moved, and the packages now at
   *   their tests' own prices, by name
   */
  async repriceForHmo(visitId, requestingUser = null) {
    await visitRepository.lockVisit(visitId);
    const lines = await testRepository.findPackageLinesForPricing(visitId);
    if (lines.length === 0) return { changed: [], atOwnPrice: [] };
    if (await paymentRepository.hasPaidPayment(visitId)) return { changed: [], atOwnPrice: [] };

    const packages = pricePackages(lines);
    const changed = packages.filter((p) => p.changes.length > 0);
    for (const pkg of changed) {
      for (const { id, price } of pkg.changes) await testRepository.setLinePrice(id, price);
      await auditService.log({
        actorId: requestingUser?.userId,
        action: pkg.atOwnPrice ? 'visit.package_at_own_prices' : 'visit.package_price_restored',
        entityType: 'patient_visit',
        entityId: visitId,
        description: pkg.atOwnPrice
          ? `${pkg.name}: the HMO covers only part of it, so each test is at its own price (${peso(pkg.before)} became ${peso(pkg.after)})`
          : `${pkg.name}: the HMO's decisions no longer split it, so the package price is back (${peso(pkg.before)} became ${peso(pkg.after)})`,
      });
    }
    return { changed, atOwnPrice: packages.filter((p) => p.atOwnPrice).map((p) => p.name) };
  }

  /** Each package on a visit, against what a claim covers, for whoever decides that claim. [1.159.0] */
  async describeForClaim(visitId, claimedLineIds) {
    const lines = await testRepository.findPackageLinesForPricing(visitId);
    const claimed = new Set(claimedLineIds.map(Number));
    return pricePackages(lines).map((pkg) => {
      const group = lines.filter((l) => l.packageId === pkg.packageId);
      return {
        name: pkg.name,
        packagePrice: pkg.packagePrice,
        ownPriceTotal: pkg.ownPriceTotal,
        atOwnPrice: pkg.atOwnPrice,
        tests: group.length,
        onThisClaim: group.filter((l) => claimed.has(Number(l.id))).length,
      };
    }).filter((p) => p.onThisClaim > 0);
  }
}

module.exports = new PackageService();

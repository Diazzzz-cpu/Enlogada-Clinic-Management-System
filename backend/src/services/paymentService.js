const paymentRepository = require('../repositories/paymentRepository');
const discountRepository = require('../repositories/discountRepository');
const { formatCurrency } = require('../utils/money');
const discountService = require('./discountService');
const db = require('../config/database');
const notificationService = require('./notificationService');
const visitService = require('./visitService');
const visitRepository = require('../repositories/visitRepository');
const patientRepository = require('../repositories/patientRepository');
const hmoRepository = require('../repositories/hmoRepository');
const appointmentRepository = require('../repositories/appointmentRepository');
const paymentSubmissionRepository = require('../repositories/paymentSubmissionRepository');
const { packagesAtOwnPrice } = require('../utils/packageHmoPrice');

// There is no reversal path. [1.121.0] 'Refunded' and a paid 'Cancelled' are statuses that only
// receipts from before then carry; nothing sets them now. A paid receipt is final.

// The methods this clinic records, for validating a filter against. [1.33.0]
const { COUNTER_METHODS, CASH_METHOD } = require('../constants/paymentMethods');

class PaymentService {
  /**
   * What a visit owes right now — the authoritative figure, recomputed on every call.
   *
   * @param {number} visitId
   * @returns {Promise<{subtotal:number, hmoCoverage:number, discount:object, netDue:number,
   *   tests:Array}>} Never a stored total: the bill is derived from `visit_tests.price_at_time`
   *   plus the live HMO and discount state, so a test added or a discount granted between the
   *   cashier opening the screen and pressing pay cannot leave a stale amount on it.
   */
  async getBillingSummary(visitId) {
    const { visitInfo, items } = await paymentRepository.getBillingSummary(visitId);
    if (!visitInfo) {
      const error = new Error('Visit not found');
      error.statusCode = 404;
      throw error;
    }

    const subtotal = items.reduce((sum, item) => sum + parseFloat(item.price_at_time), 0);
    // HMO coverage is earned per test, from an actually-approved hmo_request_tests row (Module
    // 15's data) — not assumed wholesale from the patient's billing category. A patient
    // registered under the "HMO" patient_type with no approved request for a given test pays
    // for that test in full; a patient with only some tests approved gets partial coverage.
    const hmoCoverage = items
      .filter((item) => item.hmo_approval_status === 'Approved')
      .reduce((sum, item) => sum + parseFloat(item.price_at_time), 0);

    // Statutory (Senior Citizen / PWD) and commercial discounts, applied to the patient's own
    // out-of-pocket amount rather than the gross subtotal. For a statutory discount at a
    // VAT-registered clinic the 12% VAT comes off before the 20% does — see
    // discountService.computeBreakdown for why that order is not optional.
    const breakdown = discountService.computeBreakdown({
      subtotal,
      hmoCoverage,
      percentage: visitInfo.discount_percentage,
      isStatutory: visitInfo.discount_is_statutory,
    });
    const { vatDeducted, discountAmount, netDue: totalAmount } = breakdown;

    const formattedItems = items.map(item => ({
      id: item.visit_test_id,
      name: item.test_name,
      category: item.category_name,
      price: parseFloat(item.price_at_time).toFixed(2),
      status: item.status,
      hmoApproved: item.hmo_approval_status === 'Approved',
      // Only meaningful on a refusal, and null everywhere else — including on claims decided
      // before [1.27.0], which have no honest answer to give.
      hmoRejected: item.hmo_approval_status === 'Rejected',
      hmoDecisionReason: item.hmo_decision_reason || null,
      // The bundle this line belongs to, so the terminal and the receipt can group it. [1.45.0]
      // Null for a test picked on its own, which is most of them.
      packageId: item.package_id || null,
      packageCode: item.package_code || null,
      packageName: item.package_name || null,
      packagePrice: item.package_price || null
    }));

    // Tests on this visit whose HMO claim has not been decided yet. [1.27.0]
    //
    // Charged at full price here, because an undecided claim covers nothing — which is arithmetic
    // the cashier cannot see. The patient hands over the full amount for a test their HMO is
    // about to cover, the approval lands the next day, and a change of mind is not refunded [1.155.0]: the
    // patient has paid for something they had been told was covered, and the receipt is final.
    //
    // Reported, not blocked. Some providers take days to answer and the patient cannot be kept
    // waiting at the counter for one — so this is the cashier's decision to make, and all the
    // system owes them is the fact that it is a decision at all.
    const undecided = items.filter((item) => item.hmo_approval_status === 'Pending');
    const hmoPendingAmount = undecided.reduce((sum, item) => sum + parseFloat(item.price_at_time), 0);
    const pendingProof = await paymentSubmissionRepository.findPendingForVisit(visitId);
    // [1.175.0] Part paid online and confirmed, the rest owed: the payment lock.
    const lock = await paymentSubmissionRepository.findPaymentLock(visitId);

    return {
      visitId,
      patientName: `${visitInfo.first_name} ${visitInfo.last_name}`,
      // The ticket the patient was called by. On the printed receipt it is what ties the piece of
      // paper back to the queue slip they were holding, which is how a counter dispute actually
      // gets resolved — the receipt number means nothing to them, the ticket number does.
      queueNumber: visitInfo.queue_number,
      // [1.124.0] So the till can refuse a cancelled visit, and say why.
      visitStatus: visitInfo.visit_status,
      // [1.202.0] The senior citizen and PWD ID numbers on the record: the till's discount is pre-filled.
      idNumbersOnRecord: { senior: visitInfo.senior_id_number || null, pwd: visitInfo.pwd_id_number || null },
      patientType: visitInfo.patient_type_name,
      items: formattedItems,
      // [1.159.0] A package the HMO covers only part of: each test is at its own price, and the bill
      // has to say why they do not add up to the package the patient chose.
      packagesAtOwnPrice: packagesAtOwnPrice(items.map((item) => ({
        packageId: item.package_id,
        packageName: item.package_name,
        price: item.price_at_time,
        share: item.package_share,
        listPrice: item.list_price,
      }))),
      subtotal: subtotal.toFixed(2),
      hmoCoverage: hmoCoverage.toFixed(2),
      // How much of this bill is riding on a claim nobody has answered yet.
      hmoPendingCount: undecided.length,
      // [1.123.0] An online payment the patient has sent and nobody has checked yet.
      pendingProof: pendingProof ? { reference: pendingProof.reference_number, submittedAt: pendingProof.submitted_at } : null,
      // [1.175.0] What has been received toward it, and what is still owed.
      paymentLock: lock
        ? { received: lock.received.toFixed(2), remaining: Math.max(0, totalAmount - lock.received).toFixed(2), transfers: lock.transfers }
        : null,
      hmoPendingAmount: hmoPendingAmount.toFixed(2),
      discountAmount: discountAmount.toFixed(2),
      // Zero unless a statutory discount applies at a VAT-registered clinic. The receipt has to
      // show it as its own line — BIR requires a VAT-exempt sale to be presented that way, and a
      // patient comparing the shelf price to what they paid needs the difference explained.
      vatDeducted: vatDeducted.toFixed(2),
      vatExemptSale: breakdown.discountBase.toFixed(2),
      // Null when no discount is claimed. The cashier's screen and the receipt both need the
      // name, rate and ID number, not just the peso figure — a statutory deduction has to be
      // itemised and attributable, not folded silently into the total.
      discount: visitInfo.discount_type_id
        ? {
            id: visitInfo.discount_type_id,
            name: visitInfo.discount_name,
            percentage: parseFloat(visitInfo.discount_percentage).toFixed(2),
            isStatutory: visitInfo.discount_is_statutory,
            idNumber: visitInfo.discount_id_number,
            // [1.146.0] Declared by the patient when booking, with a photo of the ID, and not yet
            // checked: whoever takes the payment checks it, and is then the one who granted it.
            declared: Boolean(visitInfo.discount_id_file_path) && !visitInfo.discount_granted_by,
          }
        : null,
      totalAmount: totalAmount.toFixed(2)
    };
  }

  /**
   * Takes a payment: issues a receipt number, settles the visit and releases it to the modalities.
   *
   * @param {object} params
   * @param {number} params.patientVisitId
   * @param {number} params.processedBy      The cashier's user id — named on the receipt.
   * @param {string} params.paymentMethod    'Cash' | 'GCash' | 'Bank'; `chk_payment_method` is the
   *   backstop, and the vocabulary lives in `constants/paymentMethods.js`.
   * @param {string} [params.referenceNumber] The transfer reference, for the two online methods.
   * @param {number} params.amount           Rejected if it differs from the recomputed bill by
   *   more than ₱0.01 — the client's figure is never trusted as the amount charged.
   * @returns {Promise<object>} The settled `payments` row, carrying its receipt number.
   *
   * ── Concurrency guards, and both are load-bearing ────────────────────────────────────────
   *
   * The receipt number comes from `daily_counters` via `INSERT … ON CONFLICT DO UPDATE … RETURNING`,
   * never from `COUNT(*) + 1`. Counting rows is not a sequence: it races under two cashiers and it
   * REWINDS when a receipt is refunded, reissuing a number already handed to a patient.
   *
   * `uq_payments_one_paid_per_visit` allows exactly one settled row per visit, so a double-submit
   * is refused by the database rather than by a check that can be outrun.
   *
   * The whole thing runs inside `withTransaction`, so the receipt, the visit status and the
   * modality release commit together or not at all — a released visit with no receipt is work the
   * clinic cannot bill for.
   */
  /**
   * [1.123.0] Two refusals before any money is taken, because a paid receipt is final:
   *   - an online proof still waiting to be checked: taking money here as well charges the patient
   *     twice, and checking the proof afterwards would record only one of the two payments.
   *     `fromSubmissionId` is that proof being approved, the one caller allowed past it.
   *   - a test still waiting on an HMO decision, unless `withdrawPendingClaims`: the cashier has
   *     chosen to charge it in full, and the claim for it is withdrawn in the same transaction.
   */
  async processPayment({
    patientVisitId, processedBy, paymentMethod, referenceNumber, amount,
    fromSubmissionId = null, withdrawPendingClaims = false,
    // [1.146.0] The cashier has looked at the ID behind a discount the patient declared online.
    discountIdChecked = false,
    // false when the caller announces it after its own transaction commits (a booking paid as it
    // is made [1.132.0]); a notice written inside someone else's transaction could abort it.
    announce = true,
  }) {
    // [1.169.0] Every check below and every write after it is one transaction, behind a lock on the
    // visit. They used to be checked first and written after, so a test added, a discount applied or
    // a proof sent at the same moment passed between the two: a receipt for ₱190 on a visit that
    // held ₱440 of tests, measured. Whatever else changes a visit's bill takes the same lock
    // (`visitRepository.lockVisit`), so the second of two waits and then sees the first.
    const { payment, bill, receiptNumber, authoritativeTotal } = await db.withTransaction(async () => {
      await visitRepository.lockVisit(patientVisitId);
      // Recompute the authoritative bill server-side — also serves as the visit-exists check —
      // rather than trusting the client-submitted amount outright.
      const bill = await this.getBillingSummary(patientVisitId);

      const alreadyPaid = await paymentRepository.hasPaidPayment(patientVisitId);
      if (alreadyPaid) {
        const error = new Error('This visit has already been paid. Refresh the billing queue.');
        error.statusCode = 409;
        throw error;
      }

      // [1.124.0] A receipt is final, so it is never issued for nothing. A probe took payment for a
      // CANCELLED visit (a receipt, money kept, no tests ever done) and a ₱0 receipt for a visit with
      // no tests on it. A visit the HMO covers in full still has tests, and still gets its receipt.
      if (bill.visitStatus === 'Cancelled') {
        const error = new Error('This visit was cancelled, so it cannot be paid. Start a new visit for the patient.');
        error.statusCode = 409;
        throw error;
      }
      if (bill.items.length === 0) {
        const error = new Error('This visit has no tests yet. Add the tests before taking payment.');
        error.statusCode = 409;
        throw error;
      }

      // [1.151.0] A booking whose time to pay ran out has released its slot, and someone else may hold
      // that slot now. A proof and a check-in already refused it; a payment here took the money and
      // made the old booking permanent on top of theirs. Checked in (Confirmed), the patient is at
      // the clinic and has no slot left to lose, so that one still pays.
      const hold = await appointmentRepository.findHoldByVisitId(patientVisitId);
      if (hold?.lapsed && hold.status === 'Pending') {
        const error = new Error('This booking was not paid in time, so its slot was released. Start a walk-in visit for the patient instead.');
        error.statusCode = 409;
        throw error;
      }

      // [1.175.0] The payment lock. Part of the bill was paid online and confirmed; the receipt for it
      // is issued when the rest arrives, as a further transfer to the same account, on Online
      // Payments. One receipt carries one payment method, so the rest cannot be taken here in cash.
      if (bill.paymentLock && !fromSubmissionId) {
        const error = new Error(
          `Part of this bill was paid online and confirmed (₱${bill.paymentLock.received} received, ₱${bill.paymentLock.remaining} still owed). Take the rest on Online Payments, as a further transfer to the same account: one receipt carries one payment method.`
        );
        error.statusCode = 409;
        throw error;
      }

      const proof = await paymentSubmissionRepository.findPendingForVisit(patientVisitId);
      if (proof && String(proof.id) !== String(fromSubmissionId)) {
        const error = new Error(
          `This patient has already sent an online payment (reference ${proof.reference_number}) that has not been checked. Check it in Online Payments first: taking money here as well would charge them twice.`
        );
        error.statusCode = 409;
        throw error;
      }

      // [1.146.0] A Senior Citizen / PWD discount declared online is granted by whoever takes the
      // money, once they have seen the ID: a receipt is final, so it is checked first, not after.
      if (bill.discount?.declared && !discountIdChecked) {
        const error = new Error(
          `This visit has a ${bill.discount.name} discount the patient declared online (ID ${bill.discount.idNumber}). Check the ID first: if it is not valid, remove the discount, and the patient pays the full amount.`
        );
        error.statusCode = 409;
        error.details = { discountDeclared: true };
        throw error;
      }

      // [1.160.0] Asked again as the money is taken: a senior discount given, and the birthdate then
      // corrected to someone of 31, still took 20% off a receipt that cannot be taken back.
      if (bill.discount) {
        const visit = await visitRepository.findVisitById(patientVisitId);
        try {
          discountService.assertEligible({ name: bill.discount.name }, await patientRepository.findPatientById(visit.patient_id));
        } catch (err) {
          err.message = `${err.message} Otherwise remove the discount.`;
          throw err;
        }
      }

      const undecided = Number(bill.hmoPendingCount) || 0;
      if (undecided > 0 && !withdrawPendingClaims) {
        const error = new Error(
          `${undecided} test${undecided > 1 ? 's are' : ' is'} still waiting for the HMO's decision. Wait for it, or charge in full and withdraw the claim for ${undecided > 1 ? 'them' : 'it'}.`
        );
        error.statusCode = 409;
        throw error;
      }

      const authoritativeTotal = parseFloat(bill.totalAmount);
      const submittedAmount = parseFloat(amount);
      if (isNaN(submittedAmount) || Math.abs(submittedAmount - authoritativeTotal) > 0.01) {
        const error = new Error(`Submitted amount (₱${amount}) does not match the billed total (₱${authoritativeTotal.toFixed(2)}).`);
        error.statusCode = 400;
        throw error;
      }

      // [1.151.0] The till's form requires it, and without one the cash-up has no way to match the
      // payment to a transfer. A proof always carries its own.
      if (paymentMethod !== CASH_METHOD && !String(referenceNumber ?? '').trim()) {
        const error = new Error(`Enter the ${paymentMethod} reference number.`);
        error.statusCode = 400;
        throw error;
      }

      // [1.152.0] One transfer pays for one visit. Steven's call: a reference already on another
      // receipt, or waiting on another patient's proof, is refused rather than warned about. A receipt
      // is final, so a second one on the same money could not be taken back.
      const reference = String(referenceNumber ?? '').trim();
      const assertReferenceFree = async () => {
        if (!reference) return;
        const used = await paymentRepository.findReferenceUse({
          reference, method: paymentMethod, visitId: patientVisitId, paymentsOnly: Boolean(fromSubmissionId),
        });
        if (used) {
          const error = new Error(used.receipt_number
            ? `Reference ${reference} is already on receipt ${used.receipt_number}. One transfer pays for one visit: check the number, or ask for the transfer behind this one.`
            : `Reference ${reference} is on another patient's online payment, waiting to be checked. One transfer pays for one visit: check the number.`);
          error.statusCode = 409;
          throw error;
        }
      };
      // Before a receipt number is drawn, so a refusal does not use one up.
      await assertReferenceFree();

      // Taking the money and releasing the visit is one event, so it commits as one.
      //
      // These were four independent auto-committed writes. Dying anywhere in the middle — deploy,
      // process restart, OOM — left the clinic in a state no screen can explain and no user can
      // repair:
      //
      //   payment written, visit not released:  the patient has paid, but the visit is still
      //     'Pending' and its tests are still 'Pending', and every modality worklist filters on
      //     pv.status = 'Processing'. The ticket is invisible to every department. The cashier
      //     cannot retake the payment either — hasPaidPayment now returns true, so the retry is
      //     rejected with "already been paid". The patient waits for an exam nobody can see.
      //
      //   payment written, stale gateway row not cancelled: an abandoned GCash session stays
      //     'Pending' against a settled visit and keeps being offered back to the patient.
      //
      // releaseVisitIfReady is included deliberately: it is the step that makes the payment
      // *mean* something operationally, and it is internally atomic already, so joining this
      // transaction just extends the same guarantee across the pair.
      const receiptNumber = await paymentRepository.getNextReceiptNumber();

      const created = await (async () => {
        // Again under a lock on the reference, so two cashiers approving the same one in the same
        // instant cannot both pass the check above.
        if (reference) {
          await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`payment-reference|${paymentMethod}|${reference.toUpperCase()}`]);
          await assertReferenceFree();
        }
        const created = await paymentRepository.createPayment({
          patientVisitId,
          processedBy,
          paymentMethod,
          referenceNumber,
          receiptNumber,
          amount: authoritativeTotal,
          // Snapshotted from the bill just computed, so the receipt and the statutory register
          // record what was actually deducted rather than re-deriving it later from a catalogue
          // that may since have changed.
          discountAmount: parseFloat(bill.discountAmount || 0),
          discountTypeName: bill.discount?.name || null,
          discountIdNumber: bill.discount?.idNumber || null,
          // With this stored, the whole sale reconciles from the payment row alone:
          //   amount + discount_amount + vat_amount = the original VAT-inclusive price.
          vatAmount: parseFloat(bill.vatDeducted || 0)
        });

        // A counter payment supersedes any online checkout the patient started but never finished
        // for this visit — otherwise an abandoned GCash/Maya session would linger as a 'Pending'
        // payment row against an already-settled visit.
        await paymentRepository.cancelPendingGatewayPayments(patientVisitId);

        // The declared discount is granted in the cashier's name, now that the ID was checked. [1.146.0]
        if (bill.discount?.declared) {
          await discountRepository.markGranted(patientVisitId, processedBy);
        }

        // Paid, so a booking that was holding its slot takes it for good. [1.123.0] Counter and proof
        // payments never cleared the hold before: only the gateway did, so a booking paid at the desk
        // would have stopped occupying its slot when the window ran out.
        await appointmentRepository.confirmHold(patientVisitId);

        // Charged in full, so the claim for those tests is withdrawn with the payment. [1.123.0]
        if (undecided > 0 && withdrawPendingClaims) {
          await hmoRepository.withdrawPendingForVisit(patientVisitId, {
            decidedBy: processedBy,
            reason: 'Paid in full at the counter; the claim for this test was withdrawn.',
          });
        }

        // Payment is one of the two release conditions. Attempting the release here — server-side,
        // in the same call that took the money — replaces the CashierDashboard's separate follow-up
        // PATCH, where a network blip between the two requests stranded a fully paid visit at
        // 'Pending' with no ticket ever reaching a modality. A walk-in releases immediately; an
        // appointment still waits for its QR check-in, and this is a no-op until then.
        await visitService.releaseVisitIfReady(patientVisitId);

        return created;
      })();
      return { payment: created, bill, receiptNumber, authoritativeTotal };
    });

    // Module 18 (Notification): Admin/SuperAdmin financial oversight, matching Reports/Cashier
    // Monitoring — not the processing Cashier themselves, who already sees this live in their
    // own receipt flow.
    if (announce) {
      await notificationService.notifyRoles(['Admin', 'SuperAdmin'], {
        title: 'Payment Confirmed',
        target: { kind: 'receipt', receipt: receiptNumber },
        message: `Receipt #${receiptNumber} — ${bill.patientName}, ${formatCurrency(authoritativeTotal)}`,
        type: 'success'
      });
    }

    return payment;
  }

  // `limit` is optional and absent by default, so the callers that need the whole set — the
  // cashier's own daily collections total, the metric strip, the sales-by-service report — keep
  // getting it. Only the screens that show a page ask for one.
  //
  // `summary` accompanies the list on every call, paged or not, and is the ONLY place a peso
  // total should come from. Screens used to reduce() the list instead, which quietly required
  // the list to contain settled rows exclusively — so the log could not show a reversal without
  // that reversal being counted as income on four different screens. It is also simply correct
  // on a paged call, where reducing the rows in hand totals one page and labels it the day.
  /**
   * `method` filters BOTH the list and the summary, deliberately. [1.33.0]
   *
   * Filtering only the rows would have been a one-line change on the client, and wrong: Cashier
   * Monitoring renders per-cashier totals reduced from this list inside the same grid as
   * `summary.collected`, which is aggregated in SQL over the whole range. A client-side filter
   * moves one and not the other, so the per-cashier cards would show Cash-only takings beside a
   * card showing every method — a contradiction inches apart. lib/collections.js records that
   * this exact class of mismatch has already shipped on this screen once.
   *
   * Rejected rather than ignored when unrecognised. Silently returning everything for a method
   * that does not exist reads, on a money screen, as "the clinic took nothing by that method".
   */
  async getTransactions({ startDate, endDate, page, limit, method, search, byCashier = false }) {
    const limitNum = limit ? Math.min(Math.max(parseInt(limit, 10) || 0, 1), 100) : null;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);

    if (method && !COUNTER_METHODS.includes(method)) {
      const error = new Error(
        `Unknown payment method '${method}'. This clinic records: ${COUNTER_METHODS.join(', ')}.`
      );
      error.statusCode = 400;
      throw error;
    }

    const [rows, summary] = await Promise.all([
      paymentRepository.findTransactions({
        startDate,
        endDate,
        method,
        // Trimmed to null rather than passed through: an empty box must not become `%%`, which
        // matches every row while looking to the reader like an active filter.
        search: (search || '').trim() || null,
        limit: limitNum,
        offset: limitNum ? (pageNum - 1) * limitNum : 0,
      }),
      // Deliberately NOT filtered by `search`. The summary is the day's cash position, and a
      // cashier typing a patient's name to find one receipt has not changed what the drawer took.
      // Narrowing it would make the totals move as somebody searched — the fastest way to make a
      // money figure untrustworthy.
      paymentRepository.findTransactionSummary({ startDate, endDate, method }),
    ]);

    // Per member of staff, when the caller asks [1.128.0] (Cashier Monitoring). On the summary,
    // beside `collected`, because it is a money figure and never comes from the rows.
    if (byCashier) {
      summary.byCashier = await paymentRepository.findCollectionsByCashier({ startDate, endDate, method });
    }

    // Unpaged callers are handed the array they have always been handed, with the figures
    // riding along as properties — same trick as `total`, so no existing consumer changes shape.
    if (!limitNum) return Object.assign(rows, { summary });
    return {
      transactions: Array.from(rows),
      summary,
      total: rows.total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(rows.total / limitNum)),
    };
  }

  /**
   * One receipt, by its number, with the itemised bill it was issued for. [1.52.0]
   *
   * The receipt already existed as a printable document, but only ever as a dialog inside the
   * cashier's own console, reachable from the day's transaction list. There was no way to answer
   * "find me receipt RCT-20260826-0406" — a question the clinic gets weeks later, from a patient
   * holding a printed slip and asking for a copy for reimbursement.
   *
   * Returns the payment and the bill together, because a receipt is not one row: the payment
   * carries the money and the frozen discount, and the bill carries the lines that explain it.
   * Fetching them as one call is what lets a standalone print page render in a single load.
   */
  async getReceipt(receiptNumber, requestingUser) {
    const payment = await paymentRepository.findByReceiptNumber(receiptNumber);
    if (!payment) {
      const error = new Error('No receipt with that number.');
      error.statusCode = 404;
      throw error;
    }

    // ── Who may read one receipt ───────────────────────────────────────────────────────────────
    //
    // Staff who hold billing:read — Cashier, Admin, SuperAdmin — may read any receipt: answering
    // "send me a copy of RCT-…" is the job. A CLIENT may read exactly their own, and a patient
    // being able to print the receipt for the money they paid is not a privilege, it is the point
    // of issuing one; they need it for HMO reimbursement and for their own records.
    //
    // Authorized HERE rather than by route middleware because the two callers need different
    // questions answered — a permission for staff, ownership for a patient — and a single
    // middleware can only ask one of them. Same shape as resultService's department scoping.
    //
    // The 404 above fires BEFORE this check, which is deliberate and safe: receipt numbers are
    // sequential per day, so confirming existence to a signed-in patient leaks nothing they could
    // not already infer from their own receipt. What must not leak is the CONTENT, and that is
    // what the ownership test below protects.
    const roles = requestingUser?.roles || [];
    if (roles.includes('Client')) {
      const visit = await visitRepository.findVisitById(payment.patient_visit_id);
      const patient = visit ? await patientRepository.findPatientById(visit.patient_id) : null;
      if (!patient || patient.user_id !== requestingUser.userId) {
        const error = new Error('This receipt does not belong to your account.');
        error.statusCode = 403;
        throw error;
      }
    } else if (!(requestingUser?.permissions || []).includes('billing:read') && !roles.includes('SuperAdmin')) {
      const error = new Error('You do not have permission to read receipts.');
      error.statusCode = 403;
      throw error;
    }

    // The same GET /payments/bill/:visitId the till and the reprint both read, so a receipt opened
    // months later itemises exactly as it did at the counter — price_at_time, not today's prices.
    const bill = await this.getBillingSummary(payment.patient_visit_id);
    return { payment, bill };
  }

  /**
   * Every payment row against a visit, settled or not.
   *
   * @param {number} visitId
   * @returns {Promise<Array>} Includes reversed and abandoned-gateway rows — this is the LOG.
   *   Never sum it for a money figure; the aggregates come from SQL over settled rows.
   */
  async getPaymentsForVisit(visitId) {
    return await paymentRepository.findPaymentsByVisitId(visitId);
  }

  /**
   * A patient's own payment history, across every profile their account owns.
   *
   * @param {number} userId  The account, not a patient — one account may own several profiles.
   * @returns {Promise<Array>} Scoped by `patients.user_id`, which is the ownership boundary.
   */
  async getPaymentsForClient(userId) {
    return await paymentRepository.findPaymentsByPatientUserId(userId);
  }
}

module.exports = new PaymentService();

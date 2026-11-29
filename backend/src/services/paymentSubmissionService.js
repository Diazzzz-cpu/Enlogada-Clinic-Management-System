const path = require('path');
const db = require('../config/database');
const fs = require('fs');
const paymentSubmissionRepository = require('../repositories/paymentSubmissionRepository');
const paymentMethodRepository = require('../repositories/paymentMethodRepository');
const paymentRepository = require('../repositories/paymentRepository');
const paymentService = require('./paymentService');
const discountService = require('./discountService');
const visitRepository = require('../repositories/visitRepository');
const patientRepository = require('../repositories/patientRepository');
const auditService = require('./auditService');
const logger = require('../config/logger');
const notificationService = require('./notificationService');
const { PAYMENT_UPLOAD_ROOT, discardPaymentFile } = require('../config/upload');
const { formatCurrency } = require('../utils/money');
const appointmentEmailService = require('./appointmentEmailService');
const appointmentRepository = require('../repositories/appointmentRepository');
const unpaidExpiryService = require('./unpaidExpiryService');
const accountHolderGuard = require('./accountHolderGuard');
const {
  toCentavos, toPesos, paymentPosition, settleOutcome, overpaidCentavos, isConfirmedShort,
} = require('../utils/shortfall');

/** At most this many transfers a patient sends for one visit. [1.175.0] The rest is settled at the clinic. */
const MAX_PATIENT_TRANSFERS = 2;

const fail = (status, message, details) => {
  const error = new Error(message);
  error.statusCode = status;
  if (details) error.details = details;
  return error;
};
const peso = (centavos) => formatCurrency(toPesos(centavos));
const sameReference = (a, b) => String(a || '').trim().toUpperCase() === String(b || '').trim().toUpperCase();

/**
 * The amount a cashier confirmed for each transfer a decision covers: the Pending row and any Short
 * row the patient sent with it that nobody has confirmed yet. [1.175.0] Every one must be a positive
 * amount. `defaultFor` supplies a figure the caller did not send (only the one-proof case, where
 * Verify without an amount has always meant "the bill").
 */
function confirmedAmounts(undecided, amounts, defaultFor = null) {
  return undecided.map((row) => {
    const given = amounts?.[row.id] ?? amounts?.[String(row.id)];
    const blank = given === undefined || given === null || String(given).trim() === '';
    const centavos = toCentavos(blank && defaultFor ? defaultFor(row) : given);
    if (!Number.isFinite(centavos) || centavos <= 0) {
      throw fail(400, `Enter the amount the screenshot for reference ${row.reference_number} shows. It must be more than ₱0.00.`);
    }
    return { row, centavos };
  });
}

/**
 * Manual proof of payment: the patient pays into the clinic's own account and a cashier checks it.
 * See migrations.md [1.48.0].
 *
 * ── What this service is careful about ──────────────────────────────────────────────────────
 *
 * The claimed amount is never trusted. On approval the cashier's existing `processPayment` runs,
 * which recomputes the bill server-side and refuses anything that does not match it — so a patient
 * typing ₱50 for a ₱1,450 visit cannot produce a ₱50 payment even if a cashier clicks approve.
 * The claim is a prompt for a human to look at a screenshot, not an instruction to the ledger.
 *
 * Approval also goes through the SAME path a counter payment takes, which is what earns it a real
 * receipt number from `daily_counters`, the visit release, and the cash-up entry. A parallel
 * "verified payment" writer would have been a second way to take money, and the two would have
 * drifted the first time either changed.
 *
 * ── Short payments, top-ups and overpayments [1.175.0] ───────────────────────────────────────
 *
 * One row per transfer, each with its own reference, file and amount. Once a cashier reviews a row,
 * `amount_claimed` is the amount they CONFIRMED for it. A transfer that does not cover the bill is
 * 'Short'; a visit with a cashier-confirmed Short row and no paid receipt is payment-locked (kept,
 * its bill frozen) until a top-up covers it, when Verify still runs `processPayment` ONCE for the
 * bill and every transfer behind it becomes Verified with that payment. More than the bill is
 * recorded as the bill, and the difference is handed back at the counter (an Activity Log line when
 * verified, another when handed back). The screenshot reader suggests; it never writes or decides.
 */
class PaymentSubmissionService {
  /** Ownership: a client may only act on a visit belonging to one of their own patient profiles. */
  async assertClientOwnsVisit(user, patientVisitId) {
    if (!user || !user.roles?.includes('Client')) return;
    const visit = await visitRepository.findVisitById(patientVisitId);
    if (!visit) {
      const error = new Error('Visit not found.');
      error.statusCode = 404;
      throw error;
    }
    const profiles = await patientRepository.findPatientsByUserId(user.userId);
    // Compared per patient, never by resolving a user to a single patient: one account owns
    // several profiles (a parent booking for dependents).
    const owns = profiles.some((p) => p.id === visit.patient_id);
    // [1.187.0] An adult who is not the account's owner pays from their own account, or at the desk.
    if (owns) await accountHolderGuard.assertMayActFor(profiles.find((p) => p.id === visit.patient_id), user);
    if (!owns) {
      // 404 rather than 403 — the same reason department scoping does it: a 403 confirms the
      // visit exists.
      const error = new Error('Visit not found.');
      error.statusCode = 404;
      throw error;
    }
  }

  /**
   * What every proof is checked against before it is written, behind the visit's lock: the visit can
   * still be paid, nothing is waiting already, and there is something to pay. Returns the bill.
   */
  async assertPayable(patientVisitId) {
    // Already settled? Nothing to claim against. Checked before the unique index so the patient
    // gets a sentence rather than a constraint violation.
    if (await paymentRepository.hasPaidPayment(patientVisitId)) {
      throw fail(409, 'This visit is already paid.');
    }
    // [1.124.0] Nor for a visit or booking that is over. A probe sent a proof for a CANCELLED
    // booking, and a cashier verifying it would have issued a receipt for a visit with no exam.
    const visit = await visitRepository.findVisitById(patientVisitId);
    if (!visit) throw fail(404, 'Visit not found.');
    const hold = await appointmentRepository.findHoldByVisitId(patientVisitId);
    if (visit.status === 'Cancelled' || ['Cancelled', 'No Show'].includes(hold?.status)) {
      throw fail(409, 'This booking was cancelled, so there is nothing to pay. Please book again.');
    }
    // Payment first [1.123.0]: a booking whose payment window ran out has released its slot.
    if (hold?.lapsed) {
      throw fail(409, "This booking wasn't paid in time, so its slot was released. Please book again.");
    }
    const live = await paymentSubmissionRepository.findPendingForVisit(patientVisitId);
    if (live) throw fail(409, 'A payment for this booking is already awaiting review.');

    // [1.151.0] Nothing to pay yet, or nothing to pay at all. A proof sent while the HMO decides
    // cleared the booking's hold for good and could never be approved (the till's own rule
    // refuses a payment over a pending decision), so a rejection left the slot taken, unpaid and
    // undecided, past the reach of the sweep. The portal offers no form here; the server says so too.
    const bill = await paymentService.getBillingSummary(patientVisitId);
    if (Number(bill.hmoPendingCount) > 0) {
      throw fail(409, 'Your HMO is still deciding on this booking, so there is nothing to pay yet. We email you their answer.');
    }
    if (Number(bill.totalAmount) <= 0) {
      throw fail(409, 'Your HMO covers this booking in full, so there is nothing to pay.');
    }
    return bill;
  }

  /**
   * [1.152.0] One transfer pays for one booking. Says nothing of whose it was. The same reference
   * on this booking again is fine: that is a patient correcting a rejected proof.
   */
  async assertReferenceFree(reference, kind, patientVisitId) {
    const used = await paymentRepository.findReferenceUse({ reference, method: kind || 'GCash', visitId: patientVisitId });
    if (used) {
      throw fail(409, 'This reference number has already been used for another payment. Each booking needs its own transfer. Check the number on your confirmation, or contact the clinic.');
    }
  }

  /**
   * Records a patient's claim that they have paid, with their screenshot as evidence.
   *
   * @param {object} params
   * @param {number} params.patientVisitId
   * @param {number} [params.paymentMethodId]
   * @param {string} params.referenceNumber  The clinic's only handle on a transfer that happened
   *   inside GCash or a bank.
   * @param {number} [params.amountClaimed]  EVIDENCE, never the amount charged — approval bills
   *   the recomputed total. Omitted, it is the amount the booking asked for. [1.105.0]
   * @param {object} file  The uploaded proof.
   * @param {object} user  A Client may submit only against their own visit.
   * @returns {Promise<object>} The 'Pending' submission. No money moves here.
   *
   * `uq_paysub_one_live_per_visit` allows one Pending claim per visit, so two cashiers cannot be
   * handed the same money twice. It is partial, so a rejected claim never blocks a second attempt.
   *
   * [1.175.0] On a payment-locked visit this is the TOP-UP: it goes to the account the first
   * transfer went to (the client's choice is ignored), needs its own reference, and its default
   * amount is what is still owed. A patient sends at most two transfers for one visit.
   */
  async submit({ patientVisitId, paymentMethodId, referenceNumber, amountClaimed }, file, user) {
    if (typeof referenceNumber !== 'string' || !referenceNumber.trim()) {
      discardPaymentFile(file);
      throw fail(400, 'The transaction reference number is required — it is what the cashier checks against.');
    }
    if (!file) {
      discardPaymentFile(file);
      throw fail(400, 'A screenshot or photo of the transaction is required.');
    }

    try {
      await this.assertClientOwnsVisit(user, patientVisitId);

      // [1.169.0] Checked and written behind the visit's lock, which the till holds while it takes
      // payment: a proof sent while the cashier took cash at the counter was left waiting to be
      // checked on a visit already paid.
      const submission = await db.withTransaction(async () => {
        await visitRepository.lockVisit(patientVisitId);
        const bill = await this.assertPayable(patientVisitId);
        const reference = referenceNumber.trim();

        // [1.175.0] The transfers already on this visit, and whether this one is a top-up.
        const transfers = await paymentSubmissionRepository.findTransfersForVisit(patientVisitId);
        const position = paymentPosition(bill.totalAmount, transfers);
        const isPatient = Boolean(user?.roles?.includes('Client'));
        if (isPatient && position.transfers >= MAX_PATIENT_TRANSFERS) {
          throw fail(409, `Two transfers have been sent for this booking and ${peso(position.remainingCentavos)} is still owed. Please settle the rest at the clinic: the cashier can record a further transfer for you.`);
        }

        let methodId = paymentMethodId;
        let defaultCentavos = position.billCentavos;
        if (position.locked) {
          // Same account as the first transfer, whatever the client sent.
          const first = transfers.find((t) => t.status === 'Short');
          const account = first?.payment_method_id ? await paymentMethodRepository.findById(first.payment_method_id) : null;
          if (!account || account.is_active === false) {
            throw fail(409, 'The account your first transfer went to is no longer published, so the rest cannot be sent online. Please contact the clinic.');
          }
          methodId = account.id;
          defaultCentavos = position.remainingCentavos;
          if (transfers.some((t) => sameReference(t.reference_number, reference))) {
            throw fail(409, 'That is the reference of your first transfer. Enter the reference of the new transfer.');
          }
        }

        const paidInto = methodId ? await paymentMethodRepository.findById(methodId) : null;
        await this.assertReferenceFree(reference, paidInto?.kind, patientVisitId);

        // The portal no longer asks the patient to type an amount. [1.105.0] The booking already
        // states the figure, and an editable box beside it invited them to send something else. A
        // claim that names no amount is a claim to have sent what was asked, so it records that
        // figure. An explicit amount is still accepted, and still only evidence.
        const stated = amountClaimed !== undefined && amountClaimed !== null && String(amountClaimed).trim() !== '';
        if (stated && !Number.isFinite(Number(amountClaimed))) throw fail(400, 'The amount must be a number.');
        // [1.146.0] The bill approval will record, discount included, not the gross of the tests.
        const claimed = stated ? Number(amountClaimed) : toPesos(defaultCentavos);

        const created = await paymentSubmissionRepository.create({
          patientVisitId,
          paymentMethodId: methodId,
          referenceNumber: reference,
          amountClaimed: claimed,
          submittedBy: user?.userId,
          proof: {
            filePath: path.basename(file.path),
            originalName: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
          },
        });

        // A proof sent in time keeps the slot while a cashier checks it. [1.123.0] Checking happens
        // in opening hours, so the window must not run out while the proof waits; a rejection starts
        // it again (reject, below).
        await appointmentRepository.confirmHold(patientVisitId);
        return created;
      });

      // The cashier is told, because nothing else would tell them: a patient paying from home
      // produces no queue ticket and no one at the counter. Without this the claim sits unseen
      // until somebody happens to open the review screen.
      await notificationService.notifyRoles(['Cashier', 'Admin', 'SuperAdmin'], {
        title: 'Proof of payment to review',
        target: { kind: 'online-payments' },
        message: `Ref ${submission.reference_number} — ${formatCurrency(submission.amount_claimed)} awaiting verification`,
        type: 'info',
      }).catch(() => { /* a notification failure must never lose the claim */ });

      return submission;
    } catch (err) {
      // The row did not land, so the file it pointed at must not survive either.
      discardPaymentFile(file);
      throw err;
    }
  }

  /**
   * A patient's screenshot shows less than the bill, and they send the rest at once: both transfers
   * in ONE request. [1.175.0] The first is stored Short (not yet confirmed: only a cashier confirms),
   * with the amount the screenshot showed; the second Pending, for the rest. Both to the same account.
   * If anything fails, neither row nor either file survives.
   */
  async submitWithTopup({ patientVisitId, paymentMethodId, referenceNumber, amountClaimed, topupReference }, file, topupFile, user) {
    const discardBoth = () => { discardPaymentFile(file); discardPaymentFile(topupFile); };
    const first = typeof referenceNumber === 'string' ? referenceNumber.trim() : '';
    const second = typeof topupReference === 'string' ? topupReference.trim() : '';
    if (!first || !second) {
      discardBoth();
      throw fail(400, 'Enter the reference number of each transfer.');
    }
    if (sameReference(first, second)) {
      discardBoth();
      throw fail(400, 'The two transfers need their own reference numbers. Enter the reference of the second transfer.');
    }
    if (!file || !topupFile) {
      discardBoth();
      throw fail(400, 'Attach a screenshot of each transfer.');
    }

    try {
      await this.assertClientOwnsVisit(user, patientVisitId);
      const rows = await db.withTransaction(async () => {
        await visitRepository.lockVisit(patientVisitId);
        const bill = await this.assertPayable(patientVisitId);
        const transfers = await paymentSubmissionRepository.findTransfersForVisit(patientVisitId);
        if (transfers.length > 0) {
          throw fail(409, 'A transfer for this booking is already with the clinic. Send the rest from the booking.');
        }
        const firstCentavos = toCentavos(amountClaimed);
        const billCentavos = toCentavos(bill.totalAmount);
        if (!Number.isFinite(firstCentavos) || firstCentavos <= 0 || firstCentavos >= billCentavos) {
          throw fail(400, `The first transfer must be more than ₱0.00 and less than the ${peso(billCentavos)} bill.`);
        }
        const account = paymentMethodId ? await paymentMethodRepository.findById(paymentMethodId) : null;
        if (!account || account.is_active === false) {
          throw fail(409, 'That account is no longer published. Please choose the account shown on the booking.');
        }
        await this.assertReferenceFree(first, account.kind, patientVisitId);
        await this.assertReferenceFree(second, account.kind, patientVisitId);

        const proofOf = (f) => ({ filePath: path.basename(f.path), originalName: f.originalname, mimeType: f.mimetype, sizeBytes: f.size });
        const shortRow = await paymentSubmissionRepository.createWithStatus('Short', {
          patientVisitId, paymentMethodId: account.id, referenceNumber: first,
          amountClaimed: toPesos(firstCentavos), submittedBy: user?.userId, proof: proofOf(file),
        });
        const topup = await paymentSubmissionRepository.create({
          patientVisitId, paymentMethodId: account.id, referenceNumber: second,
          amountClaimed: toPesos(billCentavos - firstCentavos), submittedBy: user?.userId, proof: proofOf(topupFile),
        });
        await appointmentRepository.confirmHold(patientVisitId);
        return { shortRow, topup };
      });

      await notificationService.notifyRoles(['Cashier', 'Admin', 'SuperAdmin'], {
        title: 'Proof of payment to review',
        target: { kind: 'online-payments' },
        message: `Refs ${rows.shortRow.reference_number} + ${rows.topup.reference_number} — two transfers awaiting verification`,
        type: 'info',
      }).catch(() => {});
      return rows;
    } catch (err) {
      discardBoth();
      throw err;
    }
  }

  /**
   * The pending queue, each row with the bill, the visit's other transfers, and what has been
   * received and is still owed. [1.146.0] "Visit owes" is the bill approval records, from the same
   * function. [1.175.0] A top-up is reviewed with every transfer before it in one dialog.
   */
  async listPending() {
    // [1.193.0] Each with its booking's arrival window (Online Payments says the window, not a time).
    const rows = await require('./arrivalWindowService').withWindows(await paymentSubmissionRepository.findPending());
    return Promise.all(rows.map(async (row) => {
      const bill = await paymentService.getBillingSummary(row.patient_visit_id);
      const transfers = await paymentSubmissionRepository.findTransfersForVisit(row.patient_visit_id);
      const position = paymentPosition(bill.totalAmount, transfers);
      return {
        ...row,
        amount_due: bill.totalAmount,
        amount_received: toPesos(position.receivedCentavos).toFixed(2),
        amount_remaining: toPesos(position.remainingCentavos).toFixed(2),
        transfers: transfers.map((t) => ({
          id: t.id,
          reference_number: t.reference_number,
          amount_claimed: t.amount_claimed,
          status: t.status,
          confirmed: t.reviewed_by !== null,
          has_proof: t.has_proof,
          method_label: t.method_label,
          method_kind: t.method_kind,
          submitted_at: t.submitted_at,
        })),
      };
    }));
  }

  /** [1.175.0] Online Payments' "Balance owed": payment-locked visits, with what is still owed. */
  async listBalanceOwed() {
    const rows = await paymentSubmissionRepository.findBalanceOwed();
    return Promise.all(rows.map(async (row) => {
      const bill = await paymentService.getBillingSummary(row.patient_visit_id);
      const remaining = Math.max(0, toCentavos(bill.totalAmount) - toCentavos(row.received));
      const transfers = row.transfer_rows || [];
      const latest = transfers[transfers.length - 1];
      return {
        ...row,
        amount_due: bill.totalAmount,
        received: toPesos(toCentavos(row.received)).toFixed(2),
        remaining: toPesos(remaining).toFixed(2),
        // Undo short is offered on the newest transfer, while no top-up has been sent after it.
        undoable_id: latest && latest.status === 'Short' && latest.confirmed && !row.topup_waiting ? latest.id : null,
      };
    }));
  }

  /** [1.175.0] Online Payments' "To return": overpaid receipts not yet handed back, each with its amount. */
  async listToReturn() {
    const rows = await paymentSubmissionRepository.findOverpayments({ open: true });
    return rows
      .map((row) => ({ ...row, to_return: toPesos(overpaidCentavos([row.received], row.recorded)).toFixed(2) }))
      .filter((row) => Number(row.to_return) > 0);
  }

  async listRecentlyReviewed() {
    return await paymentSubmissionRepository.findRecentlyReviewed();
  }

  async listForVisit(patientVisitId, user) {
    await this.assertClientOwnsVisit(user, patientVisitId);
    return await paymentSubmissionRepository.findAllForVisit(patientVisitId);
  }

  /**
   * Turns a patient's claim into money, through the SAME writer the counter uses.
   *
   * @param {number} id
   * @param {object} actor  The cashier. Needs `billing:process`.
   * @param {object} [options]
   * @param {boolean} [options.discountIdChecked]
   * @param {object} [options.amounts]  { [submissionId]: amount } the cashier CONFIRMED for this
   *   transfer and any Short one sent with it [1.175.0]. Omitted on a visit with only this one proof,
   *   it is the bill, as Verify always meant.
   * @param {boolean} [options.overpaymentAcknowledged]  required when the confirmed total is more
   *   than the bill: only the bill is recorded and the difference is handed back.
   * @returns {Promise<object>} The settled payment, with its receipt number.
   *
   * Calls `paymentService.processPayment`, deliberately — it earns a real receipt number, the
   * visit release and the cash-up entry, and there is never a parallel money writer. The amount is
   * the recomputed bill, NOT `amount_claimed`, and it runs ONCE however many transfers paid it.
   */
  async verify(id, actor, { discountIdChecked = false, amounts = null, overpaymentAcknowledged = false } = {}) {
    const found = await paymentSubmissionRepository.findById(id);
    if (!found) throw fail(404, 'Payment submission not found.');
    // [1.169.0] Taking the money and closing the proof are one transaction, behind the visit's lock,
    // and the proof is read again once the lock is held. They were two steps, so a cashier rejecting
    // the proof between them left it Rejected with a receipt issued on it.
    const outcome = await db.withTransaction(async () => {
      await visitRepository.lockVisit(found.patient_visit_id);
      const submission = await paymentSubmissionRepository.findById(id);
      if (!submission) throw fail(404, 'Payment submission not found.');
      if (submission.status !== 'Pending') {
        throw fail(409, `This submission was already ${submission.status.toLowerCase()}.`);
      }

      // ── A submission left Pending on a visit that IS paid ──────────────────────────────────────
      //
      // Taking the money and marking the submission are two writes and cannot be one: processPayment
      // owns its own transaction, commits, and issues a receipt number from daily_counters. If the
      // settle below fails after that commit — a dropped connection, a restart — the money is banked
      // and the submission is still Pending.
      //
      // Nothing was lost when that happened, but nothing could fix it either. The row stayed in the
      // cashier's queue forever, and every retry called processPayment, which correctly refused with
      // "This visit has already been paid" — an error about the VISIT, on a screen about a
      // SUBMISSION, with no action that would clear it.
      //
      // So reconcile instead of re-charging: adopt the payment that already exists and close the
      // submission against it. This is the only branch that may settle without taking money, and it
      // is safe precisely because it takes none — hasPaidPayment is the same guard processPayment
      // would have used to refuse.
      const existing = (await paymentRepository.findPaymentsByVisitId(submission.patient_visit_id))
        .find((p) => p.payment_status === 'Paid');
      if (existing) {
        const reconciled = await paymentSubmissionRepository.settle(id, {
          status: 'Verified',
          reviewedBy: actor.userId,
          reviewNote: null,
          paymentId: existing.id,
        });
        if (reconciled) {
          await auditService.log({
            actorId: actor.userId,
            action: 'payment_submission.reconciled',
            entityType: 'payment_submission',
            entityId: reconciled.id,
            // Named distinctly from a normal verification: no money moved here, and a cash-up that
            // cannot tell the two apart is a cash-up that cannot be checked.
            description: `Ref ${reconciled.reference_number} matched to existing receipt ${existing.receipt_number} — no new payment taken`,
          });
          return { submission: reconciled, payment: existing, reconciled: true, toReturnCentavos: 0 };
        }
      }

      // The authoritative figure, recomputed from the visit.
      const bill = await paymentService.getBillingSummary(submission.patient_visit_id);

      // [1.175.0] Every transfer behind this payment, oldest first: confirmed Short ones keep their
      // confirmed amount; this proof and any Short one sent with it get the amount confirmed now.
      const transfers = await paymentSubmissionRepository.findTransfersForVisit(submission.patient_visit_id);
      const confirmedShort = transfers.filter(isConfirmedShort);
      const undecided = transfers.filter((t) => t.status === 'Pending' || (t.status === 'Short' && !isConfirmedShort(t)));
      const onlyThis = transfers.length === 1;
      const decided = confirmedAmounts(undecided, amounts, onlyThis ? () => bill.totalAmount : null);
      const settlement = settleOutcome(bill.totalAmount, [
        ...confirmedShort.map((t) => t.amount_claimed),
        ...decided.map((d) => toPesos(d.centavos)),
      ]);
      if (settlement.outcome === 'short') {
        throw fail(409, `The transfers come to ${peso(settlement.totalCentavos)}, less than the ${peso(settlement.billCentavos)} bill, so this cannot be verified. Mark it Short instead: the patient is told what is still owed.`, { outcome: 'short' });
      }
      if (settlement.outcome === 'over' && !overpaymentAcknowledged) {
        throw fail(409, `The transfers come to ${peso(settlement.totalCentavos)}, more than the ${peso(settlement.billCentavos)} bill. Only the bill is recorded, and ${peso(settlement.overCentavos)} is handed back to the patient: tick to confirm that.`, { outcome: 'over', toReturn: toPesos(settlement.overCentavos) });
      }

      const firstTransfer = transfers[0];
      const method = firstTransfer.payment_method_id
        ? await paymentMethodRepository.findById(firstTransfer.payment_method_id)
        : null;
      const kind = method?.kind || 'GCash';
      // [1.175.0] Every reference behind this receipt is free, not only the receipt's own: each is a
      // transfer that must not already be on another visit's receipt.
      for (const t of transfers) {
        await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`payment-reference|${kind}|${String(t.reference_number).trim().toUpperCase()}`]);
        const used = await paymentRepository.findReferenceUse({ reference: t.reference_number.trim(), method: kind, visitId: submission.patient_visit_id, paymentsOnly: true });
        if (used) {
          throw fail(409, used.receipt_number
            ? `Reference ${t.reference_number} is already on receipt ${used.receipt_number}. One transfer pays for one visit.`
            : `Reference ${t.reference_number} is already on another visit's payment. One transfer pays for one visit.`);
        }
      }
      // Both references ride on the receipt, so it can be traced to each transfer. One reference, as
      // before, when one transfer paid it.
      const joined = transfers.map((t) => t.reference_number.trim()).join(' + ');
      const receiptReference = joined.length <= 100 ? joined : firstTransfer.reference_number.trim();

      const payment = await paymentService.processPayment({
        patientVisitId: submission.patient_visit_id,
        processedBy: actor.userId,
        // The cash-up bucket, which is exactly why payment_methods.kind is constrained to the three
        // values `payments` accepts. A method that was since retired still settles correctly.
        paymentMethod: kind,
        referenceNumber: receiptReference,
        amount: bill.totalAmount,
        fromSubmissionId: submission.id,
        discountIdChecked,
      });

      // Every transfer becomes Verified against the one payment. Guarded on the status each was read
      // in, so a second cashier's decision on any of them in the meantime aborts the whole thing.
      let settled = null;
      for (const d of decided) {
        const row = await paymentSubmissionRepository.confirmTransfer(d.row.id, {
          from: d.row.status, to: 'Verified', amount: toPesos(d.centavos), reviewedBy: actor.userId, paymentId: payment.id,
        });
        if (!row) throw fail(409, 'Another cashier reviewed this submission first. Check the visit before retrying.');
        if (row.id === submission.id) settled = row;
      }
      for (const t of confirmedShort) {
        const row = await paymentSubmissionRepository.confirmTransfer(t.id, {
          from: 'Short', to: 'Verified', amount: null, reviewedBy: actor.userId, paymentId: payment.id, keepReviewer: true,
        });
        if (!row) throw fail(409, 'Another cashier changed one of these transfers first. Check the visit before retrying.');
      }

      const references = transfers.map((t) => t.reference_number).join(', ');
      await auditService.log({
        actorId: actor.userId,
        action: 'payment_submission.verified',
        entityType: 'payment_submission',
        entityId: settled.id,
        description: transfers.length > 1
          ? `Refs ${references} verified together (${peso(settlement.totalCentavos)} over ${transfers.length} transfers) — receipt ${payment.receipt_number}`
          : `Ref ${settled.reference_number} verified — receipt ${payment.receipt_number}`,
      });
      // [1.175.0] More than the bill: the receipt records the bill, and the rest is owed back. This
      // line is what marks the receipt overpaid; the amount is always worked out from the columns.
      if (settlement.outcome === 'over') {
        await auditService.log({
          actorId: actor.userId,
          action: 'payment.overpaid',
          entityType: 'payment',
          entityId: payment.id,
          description: `Receipt ${payment.receipt_number} overpaid: ${peso(settlement.totalCentavos)} received (ref ${references}), ${peso(settlement.billCentavos)} recorded. ${peso(settlement.overCentavos)} to hand back to the patient at the counter.`,
        });
      }
      return { submission: settled, payment, toReturnCentavos: settlement.overCentavos };
    });

    // Told, rather than left to notice. The patient portal has no notification bell, so email is
    // the only channel that reaches them — and they are waiting on something only the clinic can
    // do, which is exactly the situation where silence gets read as "it did not work".
    //
    // After the settle, never inside it, and never awaited in a way that can fail the approval:
    // the money is taken and the receipt exists by this point, so an SMTP problem must not turn a
    // completed payment into an error the cashier has to interpret.
    await this.notifyPatient(outcome.submission.id, {
      verified: true, payment: outcome.payment, toReturn: outcome.toReturnCentavos ? toPesos(outcome.toReturnCentavos) : null,
    }).catch(() => {});

    return {
      submission: outcome.submission,
      payment: outcome.payment,
      reconciled: Boolean(outcome.reconciled),
      toReturn: outcome.toReturnCentavos ? toPesos(outcome.toReturnCentavos).toFixed(2) : null,
    };
  }

  /**
   * Short: a real transfer that does not cover the bill. [1.175.0] The cashier states the amount
   * received (and confirms any first transfer the patient sent with it). The row becomes Short with
   * that amount, the visit is payment-locked, and the patient is emailed what is still owed and where
   * to send it. The hold is NOT restarted: the slot stays confirmed.
   */
  async short(id, actor, { amounts = null } = {}) {
    const found = await paymentSubmissionRepository.findById(id);
    if (!found) throw fail(404, 'Payment submission not found.');
    const result = await db.withTransaction(async () => {
      await visitRepository.lockVisit(found.patient_visit_id);
      const submission = await paymentSubmissionRepository.findById(id);
      if (submission.status !== 'Pending') {
        throw fail(409, `This submission was already ${submission.status.toLowerCase()}.`);
      }
      if (await paymentRepository.hasPaidPayment(submission.patient_visit_id)) {
        throw fail(409, 'This visit is already paid.');
      }
      const bill = await paymentService.getBillingSummary(submission.patient_visit_id);
      const transfers = await paymentSubmissionRepository.findTransfersForVisit(submission.patient_visit_id);
      const confirmedShort = transfers.filter(isConfirmedShort);
      const undecided = transfers.filter((t) => t.status === 'Pending' || (t.status === 'Short' && !isConfirmedShort(t)));
      const decided = confirmedAmounts(undecided, amounts);
      const settlement = settleOutcome(bill.totalAmount, [
        ...confirmedShort.map((t) => t.amount_claimed),
        ...decided.map((d) => toPesos(d.centavos)),
      ]);
      if (settlement.outcome !== 'short') {
        throw fail(409, `The transfers come to ${peso(settlement.totalCentavos)}, which covers the ${peso(settlement.billCentavos)} bill. Verify it instead.`);
      }

      let settled = null;
      for (const d of decided) {
        const row = await paymentSubmissionRepository.confirmTransfer(d.row.id, {
          from: d.row.status, to: 'Short', amount: toPesos(d.centavos), reviewedBy: actor.userId,
        });
        if (!row) throw fail(409, 'Another cashier reviewed this submission first.');
        if (row.id === submission.id) settled = row;
      }
      await auditService.log({
        actorId: actor.userId,
        action: 'payment_submission.short',
        entityType: 'payment_submission',
        entityId: settled.id,
        description: `Ref ${decided.map((d) => d.row.reference_number).join(', ')} confirmed short: ${peso(settlement.totalCentavos)} received of ${peso(settlement.billCentavos)}, ${peso(settlement.shortCentavos)} still owed. The visit is payment-locked until the rest is paid.`,
      });
      const account = transfers[0]?.payment_method_id ? await paymentMethodRepository.findById(transfers[0].payment_method_id) : null;
      return { submission: settled, received: settlement.totalCentavos, remaining: settlement.shortCentavos, account, capReached: transfers.length >= MAX_PATIENT_TRANSFERS };
    });

    this.notifyShort(result).catch(() => {});
    return {
      submission: result.submission,
      received: toPesos(result.received).toFixed(2),
      remaining: toPesos(result.remaining).toFixed(2),
    };
  }

  /**
   * Undo short: a Short decision taken back, while no top-up has been sent after it. [1.175.0] The
   * row is Pending again, for a fresh decision; the payment lock ends unless another confirmed Short
   * row remains. Audited.
   */
  async undoShort(id, actor) {
    const found = await paymentSubmissionRepository.findById(id);
    if (!found) throw fail(404, 'Payment submission not found.');
    const reopened = await db.withTransaction(async () => {
      await visitRepository.lockVisit(found.patient_visit_id);
      const row = await paymentSubmissionRepository.findById(id);
      if (row.status !== 'Short' || row.reviewed_by === null) {
        throw fail(409, 'Only a short payment a cashier confirmed can be undone.');
      }
      if (await paymentRepository.hasPaidPayment(row.patient_visit_id)) throw fail(409, 'This visit is already paid.');
      const transfers = await paymentSubmissionRepository.findTransfersForVisit(row.patient_visit_id);
      const newer = transfers.filter((t) => t.id !== row.id && (new Date(t.submitted_at) > new Date(row.submitted_at)
        || (new Date(t.submitted_at).getTime() === new Date(row.submitted_at).getTime() && t.id > row.id)));
      if (newer.length > 0 || transfers.some((t) => t.status === 'Pending')) {
        throw fail(409, 'A further transfer has been sent since, so this can no longer be undone. Decide that transfer instead.');
      }
      const back = await paymentSubmissionRepository.reopenShort(id);
      if (!back) throw fail(409, 'This short payment changed first. Reload and try again.');
      await auditService.log({
        actorId: actor.userId,
        action: 'payment_submission.short_undone',
        entityType: 'payment_submission',
        entityId: back.id,
        description: `Ref ${back.reference_number}: short payment undone, back to waiting for a decision${back.reopened_siblings ? ' with the transfer sent before it' : ''}.`,
      });
      return back;
    });
    return reopened;
  }

  /**
   * A further transfer recorded at the counter, on the patient's behalf, for a payment-locked visit.
   * [1.175.0] To the same account as the first; reference required, screenshot optional. It waits on
   * Online Payments like any proof, so the cashier decides it with every transfer before it.
   */
  async recordTransfer(patientVisitId, { referenceNumber, amount }, file, actor) {
    const reference = typeof referenceNumber === 'string' ? referenceNumber.trim() : '';
    if (!reference) {
      discardPaymentFile(file);
      throw fail(400, 'Enter the reference number of the transfer.');
    }
    const centavos = toCentavos(amount);
    if (!Number.isFinite(centavos) || centavos <= 0) {
      discardPaymentFile(file);
      throw fail(400, 'Enter the amount of the transfer, more than ₱0.00.');
    }
    try {
      const row = await db.withTransaction(async () => {
        await visitRepository.lockVisit(patientVisitId);
        if (await paymentRepository.hasPaidPayment(patientVisitId)) throw fail(409, 'This visit is already paid.');
        if (!(await paymentSubmissionRepository.findPaymentLock(patientVisitId))) {
          throw fail(409, 'Nothing is owed on this visit after a short payment. A first payment is taken at the till or sent by the patient.');
        }
        if (await paymentSubmissionRepository.findPendingForVisit(patientVisitId)) {
          throw fail(409, 'A transfer for this visit is already waiting to be checked. Decide it first.');
        }
        const transfers = await paymentSubmissionRepository.findTransfersForVisit(patientVisitId);
        if (transfers.some((t) => sameReference(t.reference_number, reference))) {
          throw fail(409, 'That reference is already on this visit. Enter the reference of the new transfer.');
        }
        const first = transfers.find((t) => t.payment_method_id);
        const account = first ? await paymentMethodRepository.findById(first.payment_method_id) : null;
        await this.assertReferenceFree(reference, account?.kind, patientVisitId);
        const created = await paymentSubmissionRepository.create({
          patientVisitId,
          paymentMethodId: account?.id || null,
          referenceNumber: reference,
          amountClaimed: toPesos(centavos),
          submittedBy: actor.userId,
          proof: file ? { filePath: path.basename(file.path), originalName: file.originalname, mimeType: file.mimetype, sizeBytes: file.size } : null,
        });
        await auditService.log({
          actorId: actor.userId,
          action: 'payment_submission.recorded_at_counter',
          entityType: 'payment_submission',
          entityId: created.id,
          description: `Ref ${reference}, ${peso(centavos)}: a further transfer recorded at the counter${file ? ', with its screenshot' : ''}, waiting to be checked.`,
        });
        return created;
      });
      return row;
    } catch (err) {
      discardPaymentFile(file);
      throw err;
    }
  }

  /**
   * The overpaid amount handed back to the patient, once. [1.175.0] `billing:process`, behind the
   * visit's lock, audited. The amount is worked out from the columns, never typed.
   */
  async markReturned(paymentId, actor) {
    const [found] = await paymentSubmissionRepository.findOverpayments({ paymentId: Number(paymentId) });
    if (!found) throw fail(404, 'No overpayment is recorded on this receipt.');
    return db.withTransaction(async () => {
      await visitRepository.lockVisit(found.patient_visit_id);
      const [row] = await paymentSubmissionRepository.findOverpayments({ paymentId: Number(paymentId) });
      if (row.returned_at) throw fail(409, `This overpayment was already handed back by ${row.returned_by}.`);
      const centavos = overpaidCentavos([row.received], row.recorded);
      if (centavos <= 0) throw fail(409, 'Nothing is owed back on this receipt.');
      await auditService.log({
        actorId: actor.userId,
        action: 'payment.overpayment_returned',
        entityType: 'payment',
        entityId: row.payment_id,
        description: `${peso(centavos)} handed back in cash to ${row.first_name} ${row.last_name}: the overpayment on receipt ${row.receipt_number}.`,
      });
      return { paymentId: row.payment_id, receiptNumber: row.receipt_number, returned: toPesos(centavos).toFixed(2) };
    });
  }

  /** Turn a claim down. A reason is required — the patient will ask. */
  async reject(id, reviewNote, actor, { removeDiscount = false } = {}) {
    if (!reviewNote?.trim()) {
      throw fail(400, 'Say why it was rejected — the patient is told this, and will ask.');
    }

    const found = await paymentSubmissionRepository.findById(id);
    if (!found) throw fail(404, 'Payment submission not found.');
    // [1.169.0] Behind the visit's lock, as verifying is, and read again once it is held.
    const { settled, locked } = await db.withTransaction(async () => {
      await visitRepository.lockVisit(found.patient_visit_id);
      const submission = await paymentSubmissionRepository.findById(id);
      if (submission.status !== 'Pending') {
        throw fail(409, `This submission was already ${submission.status.toLowerCase()}.`);
      }

      const row = await paymentSubmissionRepository.settle(id, {
        status: 'Rejected',
        reviewedBy: actor.userId,
        reviewNote: reviewNote.trim(),
        paymentId: null,
      });
      if (!row) throw fail(409, 'Another cashier reviewed this submission first.');
      // [1.175.0] A first transfer the patient sent Short with this one was one claim with it, and
      // goes with it: the patient sends both again. One a cashier already confirmed stays.
      await paymentSubmissionRepository.rejectUnconfirmedShort(row.patient_visit_id, { reviewedBy: actor.userId, reviewNote: reviewNote.trim() });
      return { settled: row, locked: Boolean(await paymentSubmissionRepository.findPaymentLock(row.patient_visit_id)) };
    });

    await auditService.log({
      actorId: actor.userId,
      action: 'payment_submission.rejected',
      entityType: 'payment_submission',
      entityId: settled.id,
      description: `Ref ${settled.reference_number} rejected — ${settled.review_note}`,
    });

    // [1.146.0] A Senior Citizen / PWD discount declared online whose ID was not valid comes off
    // with the rejection, so the patient's next payment is for the full amount the portal states.
    if (removeDiscount && !locked) {
      await discountService.clearFromVisit(settled.patient_visit_id, actor, { afterRejectingProof: true })
        .catch((err) => logger.error(`Could not remove the declared discount: ${err.message}`));
    }

    // [1.175.0] A payment-locked visit keeps its confirmed slot: nothing is held again or released.
    if (locked) {
      const contact = await paymentSubmissionRepository.findByIdWithContact(settled.id).catch(() => null);
      await this.notifyPatient(settled.id, { verified: false, contact, payBy: null, released: false }).catch(() => {});
      return { ...settled, released: false, payBy: null };
    }

    // The reason is the whole point of requiring one. Sending it is what stops the patient
    // refreshing the portal, guessing, and eventually ringing the clinic.
    // The patient gets the payment window again to send a proof that can be accepted. [1.123.0]
    // [1.145.0] That window ends at the appointment, so a proof turned down after it leaves no time.
    const held = await appointmentRepository.reholdForPayment(settled.patient_visit_id).catch(() => null);
    // Read before anything is removed: the email needs the patient's address and reference.
    const contact = await paymentSubmissionRepository.findByIdWithContact(settled.id).catch(() => null);
    const released = Boolean(held?.held_until) && new Date(held.held_until) <= new Date();

    // [1.146.0] Its time has passed, so the booking is released now rather than at the next sweep,
    // which would email the patient a second time. The proof stays on record (Activity Log).
    if (released) {
      const booking = await visitRepository.findUnpaidBooking({ visitId: settled.patient_visit_id });
      if (booking && !booking.paid) {
        await unpaidExpiryService.removeNow(booking, { why: 'proof_rejected_late', actorId: actor.userId })
          .catch((err) => logger.error(`Could not release booking after a late rejection: ${err.message}`));
      }
    }

    await this.notifyPatient(settled.id, { verified: false, contact, payBy: held?.held_until || null, released }).catch(() => {});

    return { ...settled, released, payBy: held?.held_until || null };
  }

  /**
   * Write to the patient about a decision on their payment.
   *
   * Never throws. Every caller invokes it after the decision has committed, so a missing SMTP
   * config or a bounced address must not surface as a failure on a payment that already happened
   * — `sendEmail` already swallows transport errors, and this adds the same guarantee around the
   * lookup.
   */
  async notifyPatient(submissionId, { verified, payment, contact = null, payBy = null, released = false, toReturn = null }) {
    try {
      const s = contact || await paymentSubmissionRepository.findByIdWithContact(submissionId);
      if (!s || !s.patient_email) return { skipped: true };

      const patientName = `${s.first_name} ${s.last_name}`;
      if (verified) {
        return await appointmentEmailService.sendPaymentVerified({
          to: s.patient_email,
          patientName,
          reference: s.appointment_reference,
          receiptNumber: payment?.receipt_number,
          amount: formatCurrency(payment?.amount),
          // [1.175.0] Said only once a cashier has confirmed it.
          toReturn: toReturn ? formatCurrency(toReturn) : null,
        });
      }
      return await appointmentEmailService.sendPaymentRejected({
        to: s.patient_email,
        patientName,
        reference: s.appointment_reference,
        reason: s.review_note,
        payBy,
        released,
      });
    } catch (err) {
      // Logged rather than raised: the decision stands either way, and losing the email must not
      // make a settled payment look broken.
      logger.error('Failed to email the patient about their payment decision:', err);
      return { error: err.message };
    }
  }

  /** [1.175.0] The patient is told what arrived, what is still owed, and the account to send it to. Never throws. */
  async notifyShort({ submission, received, remaining, account, capReached }) {
    try {
      const s = await paymentSubmissionRepository.findByIdWithContact(submission.id);
      if (!s || !s.patient_email) return { skipped: true };
      return await appointmentEmailService.sendPaymentShort({
        to: s.patient_email,
        patientName: `${s.first_name} ${s.last_name}`,
        reference: s.appointment_reference,
        received: peso(received),
        remaining: peso(remaining),
        account: account && account.is_active !== false
          ? { label: account.label, number: account.account_number, name: account.account_name }
          : null,
        atClinic: capReached,
      });
    } catch (err) {
      logger.error('Failed to email the patient about a short payment:', err);
      return { error: err.message };
    }
  }

  /**
   * The uploaded screenshot, for the authorised read-back route.
   *
   * This is a patient's bank or e-wallet screen: it carries their name, their balance in some
   * apps, and their transaction history. Streamed through an authenticated, ownership-checked
   * route for the same reason HMO cards are, and never served statically.
   */
  async getProofFile(id, user) {
    const submission = await paymentSubmissionRepository.findById(id);
    if (!submission || !submission.proof_file_path) {
      throw fail(404, 'No proof of payment on this submission.');
    }
    // Staff who may read billing see any; a client sees only their own.
    await this.assertClientOwnsVisit(user, submission.patient_visit_id);

    const absolute = path.join(PAYMENT_UPLOAD_ROOT, path.basename(submission.proof_file_path));
    if (!fs.existsSync(absolute)) {
      throw fail(404, 'The proof file is missing from storage.');
    }
    return { absolute, mimeType: submission.proof_mime_type };
  }
}

module.exports = new PaymentSubmissionService();
module.exports.MAX_PATIENT_TRANSFERS = MAX_PATIENT_TRANSFERS;

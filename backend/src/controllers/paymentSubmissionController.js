const paymentSubmissionService = require('../services/paymentSubmissionService');
const receiptOcrService = require('../services/receiptOcrService');

class PaymentSubmissionController {
  /** A patient claiming they have paid: reference number, amount and a screenshot. */
  async submit(req, res, next) {
    try {
      const { patientVisitId, paymentMethodId, referenceNumber, amountClaimed } = req.body;

      if (!patientVisitId) {
        return res.status(400).json({ status: 'error', message: 'A booking is required.' });
      }

      const submission = await paymentSubmissionService.submit(
        {
          patientVisitId: parseInt(patientVisitId, 10),
          paymentMethodId: paymentMethodId ? parseInt(paymentMethodId, 10) : null,
          referenceNumber,
          amountClaimed,
        },
        req.file,
        req.user
      );

      return res.status(201).json({
        status: 'success',
        message: 'Payment sent for verification. Your booking pass appears once the cashier confirms it.',
        data: { submission }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * A patient's two transfers at once [1.175.0]: `proof` and `topupProof`, `referenceNumber` and
   * `topupReference`, and `amountClaimed`, the amount the first screenshot showed.
   */
  async submitWithTopup(req, res, next) {
    try {
      const { patientVisitId, paymentMethodId, referenceNumber, amountClaimed, topupReference } = req.body;
      if (!patientVisitId) {
        return res.status(400).json({ status: 'error', message: 'A booking is required.' });
      }
      const rows = await paymentSubmissionService.submitWithTopup(
        {
          patientVisitId: parseInt(patientVisitId, 10),
          paymentMethodId: paymentMethodId ? parseInt(paymentMethodId, 10) : null,
          referenceNumber,
          amountClaimed,
          topupReference,
        },
        req.file,
        req.topupFile,
        req.user
      );
      return res.status(201).json({
        status: 'success',
        message: 'Both transfers sent for verification. Your pass appears once the cashier confirms them.',
        data: { submission: rows.topup, first: rows.shortRow },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * The cashier's review queue, with [1.175.0] the visits that owe a balance after a short payment
   * and the overpaid receipts still to hand back, so one poll keeps the whole screen current.
   */
  async getPending(req, res, next) {
    try {
      const [submissions, balanceOwed, toReturn] = await Promise.all([
        paymentSubmissionService.listPending(),
        paymentSubmissionService.listBalanceOwed(),
        paymentSubmissionService.listToReturn(),
      ]);
      return res.status(200).json({ status: 'success', data: { submissions, balanceOwed, toReturn } });
    } catch (err) {
      next(err);
    }
  }

  /** Decisions already made, so a cashier can look back at one — including its screenshot. */
  async getReviewed(req, res, next) {
    try {
      const submissions = await paymentSubmissionService.listRecentlyReviewed();
      return res.status(200).json({ status: 'success', data: { submissions } });
    } catch (err) {
      next(err);
    }
  }

  /** What a patient has claimed for one booking, so they can see a rejection and its reason. */
  async getForVisit(req, res, next) {
    try {
      const submissions = await paymentSubmissionService.listForVisit(
        parseInt(req.params.visitId, 10), req.user
      );
      return res.status(200).json({ status: 'success', data: { submissions } });
    } catch (err) {
      next(err);
    }
  }

  async verify(req, res, next) {
    try {
      const { submission, payment, toReturn } = await paymentSubmissionService.verify(req.params.id, req.user, {
        // [1.146.0] The cashier looked at the photo of a Senior Citizen / PWD ID declared online.
        discountIdChecked: req.body?.discountIdChecked === true,
        // [1.175.0] The amount confirmed for each transfer, and the acknowledgement of an overpayment.
        amounts: req.body?.amounts && typeof req.body.amounts === 'object' ? req.body.amounts : null,
        overpaymentAcknowledged: req.body?.overpaymentAcknowledged === true,
      });
      return res.status(200).json({
        status: 'success',
        message: toReturn
          ? `Payment verified — receipt ${payment.receipt_number} issued. ₱${toReturn} to hand back to the patient.`
          : `Payment verified — receipt ${payment.receipt_number} issued.`,
        data: { submission, payment, toReturn }
      });
    } catch (err) {
      next(err);
    }
  }

  async reject(req, res, next) {
    try {
      const submission = await paymentSubmissionService.reject(
        req.params.id, req.body.reviewNote, req.user,
        // [1.146.0] The declared discount's ID was not valid: the patient pays the full amount.
        { removeDiscount: req.body?.removeDiscount === true }
      );
      return res.status(200).json({
        status: 'success',
        message: submission.released
          ? 'Payment rejected. The appointment time had passed, so the booking was released.'
          : 'Payment rejected, with your reason recorded.',
        data: { submission }
      });
    } catch (err) {
      next(err);
    }
  }

  /** [1.175.0] Confirmed short: the amount received for each transfer, less than the bill. */
  async short(req, res, next) {
    try {
      const result = await paymentSubmissionService.short(req.params.id, req.user, {
        amounts: req.body?.amounts && typeof req.body.amounts === 'object' ? req.body.amounts : null,
      });
      return res.status(200).json({
        status: 'success',
        message: `Marked short: ₱${result.received} received, ₱${result.remaining} still owed. The patient has been told.`,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  /** [1.175.0] A short decision taken back, while no further transfer has been sent. */
  async undoShort(req, res, next) {
    try {
      const submission = await paymentSubmissionService.undoShort(req.params.id, req.user);
      return res.status(200).json({ status: 'success', message: 'Short payment undone: it is waiting for a decision again.', data: { submission } });
    } catch (err) {
      next(err);
    }
  }

  /** [1.175.0] A further transfer recorded at the counter for a visit that owes a balance. */
  async recordTransfer(req, res, next) {
    try {
      const submission = await paymentSubmissionService.recordTransfer(
        parseInt(req.params.visitId, 10),
        { referenceNumber: req.body?.referenceNumber, amount: req.body?.amount },
        req.file,
        req.user
      );
      return res.status(201).json({ status: 'success', message: 'Transfer recorded. Check it below to issue the receipt.', data: { submission } });
    } catch (err) {
      next(err);
    }
  }

  /** [1.175.0] The overpaid amount handed back, once. */
  async markReturned(req, res, next) {
    try {
      const result = await paymentSubmissionService.markReturned(req.params.paymentId, req.user);
      return res.status(200).json({ status: 'success', message: `₱${result.returned} marked as handed back.`, data: result });
    } catch (err) {
      next(err);
    }
  }

  /** The screenshot. A patient's bank screen — authorised, ownership-checked, never static. */
  async getProof(req, res, next) {
    try {
      const { absolute, mimeType } = await paymentSubmissionService.getProofFile(req.params.id, req.user);
      res.type(mimeType || 'application/octet-stream');
      return res.sendFile(absolute);
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /payments/scan-receipt — read a screenshot and SUGGEST what it says. [1.62.0]
   *
   * Creates nothing. It is a read against an image the caller is holding, plus one lookup for a
   * duplicate reference, and its entire output is a suggestion the person then edits or ignores.
   * The submit endpoint above is unchanged and remains the only way a claim is ever recorded.
   *
   * 200 even when nothing was recognised, and that is deliberate rather than sloppy: "I could not
   * read this image" is a successful answer to "what can you read here". A 4xx or 5xx would make
   * the frontend's error branch fire and would read to the patient as their upload having failed,
   * when in fact they simply have to type the reference in as they always did.
   */
  async scanReceipt(req, res, next) {
    try {
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ status: 'error', message: 'An image of the receipt is required.' });
      }

      const scan = await receiptOcrService.scan(req.file.buffer, req.file.originalname);

      return res.status(200).json({
        status: 'success',
        data: { scan },
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new PaymentSubmissionController();

import { useState, useCallback, useEffect } from 'react';
import api from '../config/api';
import { usePolling } from './usePolling';
import { toastSuccess, toastError } from '../lib/toast';
import { reviewConcerns, decisionFor, prefillAmounts, toPesos } from '../lib/paymentReview';
import { formatCurrency } from '../lib/currency';

/**
 * The cashier's queue of online payments awaiting a human check. [1.48.0]
 *
 * A patient pays into the clinic's own GCash or bank account and uploads the confirmation. Nobody
 * is standing at the counter, so nothing prompts a cashier to look — which is why this polls like
 * the billing queue does, and why submitting one raises a notification.
 *
 * ── The comparison this screen exists to make ───────────────────────────────────────────────
 *
 * Approving bills the visit's REAL total, never the amount on the screenshot. [1.175.0] The cashier
 * now states that amount for each transfer, and it decides which way the decision goes: less than
 * the bill is Short (the patient owes the rest, to the same account), the bill is a receipt, more
 * than the bill is a receipt for the bill and money to hand back. The figures are compared in
 * centavos by the mirror of the server's helper; the server decides again, and is the authority.
 *
 * Besides the queue: the visits that owe a balance after a short payment (record a further transfer
 * made at the counter, or undo the short), and the overpaid receipts still to hand back.
 */
export function usePaymentReview({ enabled = true } = {}) {
  const [submissions, setSubmissions] = useState([]);
  const [reviewed, setReviewed] = useState([]);
  const [balanceOwed, setBalanceOwed] = useState([]);
  const [toReturn, setToReturn] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const [acting, setActing] = useState(null);
  const [verifying, setVerifying] = useState(null);
  // [1.175.0] The amount the cashier confirms for each transfer the decision covers.
  const [amounts, setAmounts] = useState({});
  const [verifyAck, setVerifyAck] = useState(false);
  const [overAck, setOverAck] = useState(false);
  const [rejecting, setRejecting] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  // [1.146.0] A Senior Citizen / PWD discount the patient declared online: its ID is checked before
  // the payment is recorded, and an ID that is not valid comes off with the rejection.
  const [discountChecked, setDiscountChecked] = useState(false);
  const [removeDiscount, setRemoveDiscount] = useState(false);
  // [1.175.0] Undo short, a transfer recorded at the counter, an overpayment handed back.
  const [undoing, setUndoing] = useState(null);
  const [recording, setRecording] = useState(null);
  const [recordRef, setRecordRef] = useState('');
  const [recordAmount, setRecordAmount] = useState('');
  const [recordFile, setRecordFile] = useState(null);
  const [recordError, setRecordError] = useState('');
  const [returning, setReturning] = useState(null);

  const load = useCallback(async () => {
    try {
      // Both together: the pending queue is the work, and the recent decisions are what a cashier
      // is asked about ("did we take that one yesterday?"). Settled together so a verification
      // moves a row from one list to the other in a single refresh rather than two.
      const [pendingRes, reviewedRes] = await Promise.all([
        api.get('/payment-submissions/pending'),
        api.get('/payment-submissions/reviewed'),
      ]);
      const data = pendingRes.data.data || {};
      setSubmissions(data.submissions || []);
      setBalanceOwed(data.balanceOwed || []);
      setToReturn(data.toReturn || []);
      setReviewed(reviewedRes.data.data.submissions || []);
      setError('');
    } catch (err) {
      console.error('Failed to load payment submissions:', err);
      // Named, so an empty queue and a broken one are never confusable — the failure this whole
      // app has fixed six times over.
      setError(err.response?.data?.message || 'The online payment queue could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  // usePolling only sets the interval — it does not fire on mount. Without this the queue would
  // sit on its loading skeleton for a full cycle before showing anything, which is the shape
  // useBillingQueue uses too.
  useEffect(() => { load(); }, [load]);

  // 20s: a patient who has just paid is watching for their pass, and the cashier is the only
  // thing between them and it. Faster than the 30s default for that reason.
  usePolling(load, 20000, { enabled });

  /** A request that already happened, or might have: read the lists again and say so. */
  const afterLostReply = async (err, close, lost) => {
    close();
    await load();
    toastError(!err.response ? lost : err.response.data?.message);
  };

  // ── Deciding asks twice, because it cannot be taken back here ──────────────────────────────
  //
  // Verifying is not a status change. It runs the same writer the counter uses: a receipt number
  // comes off daily_counters, the visit is released, a cash-up entry is written and the patient is
  // told their pass is ready. Undoing it means a cash-up reversal, which is a different screen, a
  // different permission and a line in the day's reconciliation that somebody has to explain.
  //
  // The queue makes that easy to do by accident: rows are stacked, every row carries the same
  // three buttons in the same places, and "Verify & issue receipt" sits between "Review" and
  // "Reject". A slip of one row books somebody else's money.
  const askVerify = (submission) => {
    setVerifyAck(false);
    setOverAck(false);
    setDiscountChecked(false);
    // Pre-filled with what each transfer claims (the reader's figure, or the default); the cashier
    // corrects it to what the screenshot shows.
    setAmounts(prefillAmounts(submission));
    setVerifying(submission);
  };
  const dismissVerify = () => { if (!acting) setVerifying(null); };
  const setAmount = (id, value) => setAmounts((prev) => ({ ...prev, [id]: value }));

  const confirmVerify = async () => {
    if (!verifying || acting) return;
    const decision = decisionFor(verifying, amounts);
    if (decision.outcome === 'invalid') {
      toastError('Enter the amount each screenshot shows, more than ₱0.00.');
      return;
    }
    // Asserted here as well as disabling the button, because a button is a courtesy and this is the rule.
    if (reviewConcerns(verifying).duplicates > 0 && !verifyAck) {
      toastError('Tick the box to confirm you have checked the reference.');
      return;
    }
    if (decision.outcome === 'over' && !overAck) {
      toastError(`Tick to confirm you will hand back ${formatCurrency(toPesos(decision.overCentavos))}.`);
      return;
    }
    const short = decision.outcome === 'short';
    if (!short && verifying.discount_declared && !discountChecked) {
      toastError('Check the ID photo first, and tick that it matches.');
      return;
    }

    setActing(verifying.id);
    const name = `${verifying.first_name} ${verifying.last_name}`;
    try {
      if (short) {
        const res = await api.post(`/payment-submissions/${verifying.id}/short`, { amounts });
        const { received, remaining } = res.data.data;
        setVerifying(null);
        await load();
        toastSuccess(`${name} — short: ${formatCurrency(received)} received, ${formatCurrency(remaining)} still owed. They have been told.`);
        return;
      }
      const res = await api.post(`/payment-submissions/${verifying.id}/verify`, {
        discountIdChecked: Boolean(verifying.discount_declared) && discountChecked,
        amounts,
        overpaymentAcknowledged: decision.outcome === 'over' && overAck,
      });
      const receipt = res.data.data?.payment?.receipt_number;
      const back = res.data.data?.toReturn;
      // Closed before the reload, matching confirmReject — the row this dialog describes is about
      // to leave the pending queue, and a dialog still naming it would be describing nothing.
      setVerifying(null);
      await load();
      // Names the patient and the receipt: a bare "Verified" on a queue of six confirms nothing,
      // and the receipt number is what the cashier writes down.
      toastSuccess(back
        ? `${name} — paid. Receipt ${receipt}. ${formatCurrency(back)} to hand back: it is under To return.`
        : `${name} — paid. Receipt ${receipt}.`);
    } catch (err) {
      // [1.171.0] No reply, or already reviewed (409): the receipt may exist. The list is read again
      // and the dialog closed, rather than left open over a payment that went through.
      if (!err.response || (err.response.status === 409 && !err.response.data?.details?.outcome)) {
        await afterLostReply(err, () => setVerifying(null),
          'The connection dropped before the clinic answered. The list has been read again: if this payment is no longer waiting, it was decided.');
        return;
      }
      toastError(err.response?.data?.message || 'The payment could not be decided.');
    } finally {
      setActing(null);
    }
  };

  const askReject = (submission) => { setRejectReason(''); setRemoveDiscount(false); setRejecting(submission); };
  const dismissReject = () => { if (!acting) setRejecting(null); };

  const confirmReject = async () => {
    if (!rejecting || acting) return;
    if (!rejectReason.trim()) {
      toastError('Say why — the patient is shown this, and will ask.');
      return;
    }
    setActing(rejecting.id);
    try {
      const res = await api.post(`/payment-submissions/${rejecting.id}/reject`, {
        reviewNote: rejectReason.trim(),
        removeDiscount: Boolean(rejecting.discount_declared) && removeDiscount,
      });
      const name = `${rejecting.first_name} ${rejecting.last_name}`;
      setRejecting(null);
      await load();
      // [1.146.0] Said when the booking went with it: its appointment time had passed.
      toastSuccess(res.data.data?.submission?.released
        ? `${name}'s payment rejected. Their appointment time had passed, so the booking was released.`
        : `${name}'s payment rejected, with your reason sent to them.`);
    } catch (err) {
      if (!err.response || err.response.status === 409) {
        await afterLostReply(err, () => setRejecting(null),
          'The connection dropped before the clinic answered. The list has been read again: if this payment is no longer waiting, the rejection was recorded.');
        return;
      }
      toastError(err.response?.data?.message || 'The payment could not be rejected.');
    } finally {
      setActing(null);
    }
  };

  // ── [1.175.0] Undo short ─────────────────────────────────────────────────────────────────
  const askUndo = (row) => setUndoing(row);
  const dismissUndo = () => { if (!acting) setUndoing(null); };
  const confirmUndo = async () => {
    if (!undoing || acting) return;
    setActing(`undo-${undoing.undoable_id}`);
    try {
      await api.post(`/payment-submissions/${undoing.undoable_id}/undo-short`);
      const name = `${undoing.first_name} ${undoing.last_name}`;
      setUndoing(null);
      await load();
      toastSuccess(`${name}'s short payment undone: it is waiting to be decided again.`);
    } catch (err) {
      if (!err.response || err.response.status === 409) {
        await afterLostReply(err, () => setUndoing(null), 'The connection dropped. The list has been read again.');
        return;
      }
      toastError(err.response?.data?.message || 'The short payment could not be undone.');
    } finally {
      setActing(null);
    }
  };

  // ── [1.175.0] A further transfer, recorded at the counter ───────────────────────────────────
  const askRecord = (row) => {
    setRecordRef('');
    setRecordAmount(String(Number(row.remaining)));
    setRecordFile(null);
    setRecordError('');
    setRecording(row);
  };
  const dismissRecord = () => { if (!acting) setRecording(null); };
  const confirmRecord = async () => {
    if (!recording || acting) return;
    setRecordError('');
    if (!recordRef.trim()) { setRecordError('Enter the reference number of the transfer.'); return; }
    if (!(Number(recordAmount) > 0)) { setRecordError('Enter the amount of the transfer, more than ₱0.00.'); return; }
    setActing(`record-${recording.patient_visit_id}`);
    try {
      const fd = new FormData();
      fd.append('referenceNumber', recordRef.trim());
      fd.append('amount', String(recordAmount));
      if (recordFile) fd.append('proof', recordFile);
      await api.post(`/payment-submissions/visit/${recording.patient_visit_id}/transfer`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const name = `${recording.first_name} ${recording.last_name}`;
      setRecording(null);
      await load();
      toastSuccess(`${name}'s transfer recorded. Verify it in the list above to issue the receipt.`);
    } catch (err) {
      setRecordError(err.response?.data?.message || 'The transfer could not be recorded.');
      if (err.response?.status === 409) await load();
    } finally {
      setActing(null);
    }
  };

  // ── [1.175.0] An overpayment handed back ─────────────────────────────────────────────────
  const askReturn = (row) => setReturning(row);
  const dismissReturn = () => { if (!acting) setReturning(null); };
  const confirmReturn = async () => {
    if (!returning || acting) return;
    setActing(`return-${returning.payment_id}`);
    try {
      const res = await api.post(`/payment-submissions/returns/${returning.payment_id}`);
      const name = `${returning.first_name} ${returning.last_name}`;
      setReturning(null);
      await load();
      toastSuccess(`${formatCurrency(res.data.data.returned)} handed back to ${name}. It is on today's cash count.`);
    } catch (err) {
      if (!err.response || err.response.status === 409) {
        await afterLostReply(err, () => setReturning(null), 'The connection dropped. The list has been read again: if it is no longer listed, it was recorded.');
        return;
      }
      toastError(err.response?.data?.message || 'This could not be recorded.');
    } finally {
      setActing(null);
    }
  };

  // `verify` is deliberately NOT returned. The only way to reach the POST from a component is
  // askVerify -> confirmVerify, so the confirmation cannot be skipped by wiring a button straight
  // to it later — the same shape confirmReject has always had.
  return {
    submissions, reviewed, balanceOwed, toReturn, loading, error, reload: load,
    acting,
    verifying, amounts, setAmount, verifyAck, setVerifyAck, overAck, setOverAck, askVerify, dismissVerify, confirmVerify,
    rejecting, rejectReason, setRejectReason, askReject, dismissReject, confirmReject,
    discountChecked, setDiscountChecked, removeDiscount, setRemoveDiscount,
    undoing, askUndo, dismissUndo, confirmUndo,
    recording, recordRef, setRecordRef, recordAmount, setRecordAmount, recordFile, setRecordFile, recordError,
    askRecord, dismissRecord, confirmRecord,
    returning, askReturn, dismissReturn, confirmReturn,
  };
}

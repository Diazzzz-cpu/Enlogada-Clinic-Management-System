const paymentSubmissionRepository = require('../repositories/paymentSubmissionRepository');

/**
 * A bill the patient has already paid online, waiting for a cashier, cannot change under them.
 * [1.146.0]
 *
 * A patient sends the amount the portal stated; approving the proof records the bill as it stands
 * then. A discount applied, or a test added or removed, in between made the two differ: a senior
 * discount given after a full-price transfer recorded less than the patient sent, a test added
 * recorded more, and neither is one of the two refund cases [1.155.0]. So the bill stays as the
 * patient paid it until the proof is verified or rejected. Rejecting first is the way to change it.
 *
 * @param {number} visitId
 * @param {string} what  what cannot change, as it finishes the sentence: "its discount", "its tests"
 */
async function assertNoProofWaiting(visitId, what) {
  // [1.175.0] The payment lock: part of the bill is confirmed money, and the rest is owed. Changing
  // the bill now would change what the confirmed part was a part of.
  const lock = await paymentSubmissionRepository.findPaymentLock(visitId);
  if (lock) {
    const error = new Error(
      `Part of this visit's bill has been paid online and confirmed (₱${lock.received.toFixed(2)}), and the rest is still owed, so ${what} cannot change. Take the rest on Online Payments first, or undo the short payment there.`
    );
    error.statusCode = 409;
    throw error;
  }
  const proof = await paymentSubmissionRepository.findPendingForVisit(visitId);
  if (proof) {
    const error = new Error(
      `The patient has sent an online payment for this visit (ref ${proof.reference_number}), waiting to be checked on Online Payments, so ${what} cannot change. Verify or reject that payment first.`
    );
    error.statusCode = 409;
    throw error;
  }
}

module.exports = { assertNoProofWaiting };

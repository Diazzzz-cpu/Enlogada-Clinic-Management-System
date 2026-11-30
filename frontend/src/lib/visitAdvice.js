/**
 * [1.202.0] Advice the clinic gives a visit, never a rule: nothing is refused because of it.
 *
 * "Laboratory first... second ultrasound": a visit with both goes to the laboratory first, so a fasting
 * blood test is taken before the patient drinks water for a full-bladder ultrasound. Said on the pass, the
 * queue ticket and the Ultrasound worklist row.
 */

const categoryOf = (t) => t?.category_name ?? t?.categoryName ?? t?.category ?? t?.department ?? null;

/** True when the tests (or department names) include both Laboratory and Ultrasound. */
export function laboratoryFirst(testsOrDepartments = []) {
  const names = new Set(testsOrDepartments.map((t) => (typeof t === 'string' ? t : categoryOf(t))).filter(Boolean));
  return names.has('Laboratory') && names.has('Ultrasound');
}

export const LAB_FIRST_SENTENCE = 'Laboratory first, then Ultrasound.';

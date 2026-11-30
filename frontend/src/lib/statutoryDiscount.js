/**
 * The Senior Citizen discount's age, said once on this side. [1.203.0] RA 9994: 60 and over. The server
 * holds the same figure once (`SENIOR_AGE` in backend/src/utils/priority.js, read by
 * discountService.assertEligible), and tests/unit/statutoryDiscount.test.js holds the two together.
 */
export const SENIOR_AGE = 60;

/**
 * Why a profile cannot choose the Senior Citizen discount, or null when it can: 60 or over, or an age
 * that cannot be worked out (then the server decides, as before).
 */
export function seniorRefusal(age) {
  if (age === null || age === undefined || !Number.isFinite(Number(age))) return null;
  if (Number(age) >= SENIOR_AGE) return null;
  return `The Senior Citizen discount is for patients ${SENIOR_AGE} and over (RA 9994). This profile is ${age}.`;
}

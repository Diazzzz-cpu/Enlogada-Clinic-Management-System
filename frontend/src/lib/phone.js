/**
 * Philippine mobile numbers, on the screen. [1.174.0]
 *
 * A MIRROR of backend/src/validations/phone.js, which is authoritative: the server refuses a bad
 * number whatever this file says. This exists so a field can only ever hold digits, and so a slip is
 * caught before the round trip.
 *
 * 09XX XXX XXXX: a leading 0, a three-digit network code and a seven-digit subscriber number.
 */

export const PH_MOBILE = /^09\d{9}$/;

/** Whether a value, exactly as given, is a Philippine mobile number (09XXXXXXXXX). */
export const isPhMobile = (value) => PH_MOBILE.test(String(value ?? ''));

/**
 * What a mobile-number field holds after a keystroke or a paste: digits only, at most 11, with a
 * country code written as the local 0. A pasted "+63 917 123 4567" or "639171234567" becomes
 * "09171234567" rather than being cut to the first eleven digits, which would be a different number.
 * A pasted bare "9171234567" gains its 0. Typing "+63 9…" becomes "09…" at the 9.
 */
export function toMobileInput(raw) {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('639')) digits = `0${digits.slice(2)}`;
  else if (digits.length >= 10 && digits.startsWith('9')) digits = `0${digits}`;
  return digits.slice(0, 11);
}

/** The refusal, worded as the server words it. */
export const MOBILE_FORMAT_MESSAGE = 'should be a mobile number: 11 digits starting with 09, like 09171234567.';

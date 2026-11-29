/**
 * Philippine phone numbers. [1.174.0]
 *
 * A mobile number here is 11 digits, 09XX XXX XXXX: a leading 0, a three-digit network code and a
 * seven-digit subscriber number. The same number reaches the clinic written a dozen ways ("0917 123
 * 4567", "0917-123-4567", "+63 917 123 4567", "639171234567"), so anything that compares or stores a
 * number goes through `normalisePhoneNumber` first. Pure, so the rules are unit-tested; the frontend
 * mirror is `frontend/src/lib/phone.js`.
 */

const { ValidationError } = require('../errors');

const PH_MOBILE = /^09\d{9}$/;

/** Whether a value, exactly as given, is a Philippine mobile number (09XXXXXXXXX). */
const isPhMobile = (value) => PH_MOBILE.test(String(value ?? ''));

/**
 * The digits of a phone number, with a Philippine country code written as the local 0:
 * "+63 917 123 4567" and "63917…" become "09171234567", and so does a bare "9171234567". Anything
 * else keeps its digits as they are (a landline, (088) 123-4567, becomes 0881234567). Blank → ''.
 */
function normalisePhoneNumber(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('639')) return `0${digits.slice(2)}`;
  if (digits.length === 10 && digits.startsWith('9')) return `0${digits}`;
  return digits;
}

// A mobile number inside free text, written any of the usual ways: an optional +63 / 63 / 0, then
// 9XX XXX XXXX with or without spaces, dots and dashes.
const MOBILE_IN_TEXT = /(?:\+?\s*63[\s.-]*|0)?9\d{2}[\s.-]*\d{3}[\s.-]*\d{4}(?!\d)/;

/**
 * The old one-box emergency contact ("Maria Santos 0917 123 4567") as { name, number }, for
 * migrateEmergencyContact.js. Losing nothing: a recognisable mobile number moves to `number`
 * (normalised) and the rest of the text is the name; otherwise the whole text is the name.
 */
function splitEmergencyContact(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { name: null, number: null };
  const match = raw.match(MOBILE_IN_TEXT);
  if (match) {
    const number = normalisePhoneNumber(match[0]);
    if (isPhMobile(number)) {
      const rest = `${raw.slice(0, match.index)} ${raw.slice(match.index + match[0].length)}`
        .replace(/\(\s*\)/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/^[\s,;:/|\-–—]+|[\s,;:/|\-–—]+$/g, '')
        .trim();
      return { name: rest || null, number };
    }
  }
  return { name: raw, number: null };
}

/**
 * An account's own contact number (`users.contact_number`) as it is stored and compared. [1.174.0]
 * Normalised (so "0917 123 4567", "0917-123-4567" and "+63 917 123 4567" are one number, and one
 * account), and null for blank, never '' (Google sign-in passes ''). Something that is not a phone
 * number at all is refused rather than normalised away to nothing.
 *
 * Only the ACCOUNT's number is unique (uq_users_contact_number). A patient record's number and an
 * emergency contact number may repeat freely: a parent's dependents share the parent's number.
 */
function normaliseAccountContact(raw) {
  if (raw === undefined || raw === null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (text.length > 20) throw new ValidationError('That contact number is too long.');
  const digits = normalisePhoneNumber(text);
  if (!/^[0-9+()\-.\s]+$/.test(text) || digits.length < 7) {
    throw new ValidationError('That contact number does not look right. Use digits, like 09171234567.');
  }
  return digits;
}

module.exports = { PH_MOBILE, isPhMobile, normalisePhoneNumber, splitEmergencyContact, normaliseAccountContact };

/**
 * Which paper proves who a profile is. [1.208.0] Pure: no database, no clock of its own.
 *
 * An adult (18 and over) shows their own valid ID. A minor has a parent or guardian's signed consent form:
 * the clinic's printed one (GET /patients/consent-form, the guardian's name printed under the signature line)
 * or the same details written by hand. Age is the law's (ADULT_AGE), read on the day the document is asked for.
 */

const { ADULT_AGE, ageOn } = require('./accountHolder');

const KINDS = {
  valid_id: {
    label: 'valid ID',
    ask: 'Attach a photo of a valid ID for this person (front side): a government ID, or a school ID with a photo.',
  },
  guardian_consent: {
    label: 'parent or guardian consent form',
    ask: 'Attach the signed parent or guardian consent form for this child. Download the clinic’s form, or write the same details by hand, sign it, and take a photo.',
  },
};

/** 'valid_id' for 18 and over, 'guardian_consent' under 18, null when the birthdate cannot be read. */
function documentKindFor(birthdate, today) {
  const age = ageOn(birthdate, today);
  if (age === null) return null;
  return age >= ADULT_AGE ? 'valid_id' : 'guardian_consent';
}

/** The sentence a patient sees when the document is missing. */
const askFor = (kind) => KINDS[kind]?.ask || KINDS.valid_id.ask;

const labelOf = (kind) => KINDS[kind]?.label || 'document';

module.exports = { KINDS, documentKindFor, askFor, labelOf };

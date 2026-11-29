/**
 * How close a PRC licence is to expiring. [1.184.0] Pure: dates in, a state out, no clock of its own.
 *
 * The expiry date is the one typed from the card. Warned at 90 and 30 days before it, and once it has
 * passed. A licence is valid THROUGH its expiry date, so on that day it is "expires today", not expired.
 * Nothing here blocks anything: the clinic chose to warn only.
 */

const WARN_DAYS = [90, 30];
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** Whole days from `today` to `expiresOn`, both 'YYYY-MM-DD'; negative once it has passed. */
function daysUntil(expiresOn, today) {
  if (!DATE_ONLY.test(String(expiresOn)) || !DATE_ONLY.test(String(today))) return null;
  const at = (d) => Date.UTC(...d.split('-').map(Number).map((n, i) => (i === 1 ? n - 1 : n)));
  return Math.round((at(expiresOn) - at(today)) / 86400000);
}

/**
 * @returns {'expired'|'within_30'|'within_90'|'ok'|null}
 */
function licenseState(expiresOn, today) {
  const days = daysUntil(expiresOn, today);
  if (days === null) return null;
  if (days < 0) return 'expired';
  if (days <= WARN_DAYS[1]) return 'within_30';
  if (days <= WARN_DAYS[0]) return 'within_90';
  return 'ok';
}

/** One sentence for a warning, or null when there is nothing to say. */
function licenseWarning({ holderName, profession, expiresOn }, today) {
  const days = daysUntil(expiresOn, today);
  const state = licenseState(expiresOn, today);
  if (!state || state === 'ok') return null;
  const who = `${holderName} (${profession})`;
  if (state === 'expired') return `${who}: the PRC licence expired on ${expiresOn}, ${-days} day${-days === 1 ? '' : 's'} ago.`;
  if (days === 0) return `${who}: the PRC licence expires today.`;
  return `${who}: the PRC licence expires on ${expiresOn}, in ${days} day${days === 1 ? '' : 's'}.`;
}

module.exports = { WARN_DAYS, daysUntil, licenseState, licenseWarning };

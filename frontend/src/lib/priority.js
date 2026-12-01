/**
 * Why a visit is a priority in the queue, in words. [1.204.0] The server stamps the reason
 * (backend/src/utils/priority.js, PRIORITY_REASONS in backend/src/constants/queueOrder.js); this
 * names it. The unit test holds these keys to the server's list, so a reason added there and not here
 * fails a test instead of drawing no badge.
 */

/** The badge's words, one per reason, in the server's stamp order. */
export const PRIORITY_LABEL = { senior: 'Senior citizen', pwd: 'PWD', pregnant: 'Pregnant', asap: 'ASAP' };

/** The same reasons as the people they describe, for a sentence. */
const WHO = { senior: 'senior citizens', pwd: 'PWDs', pregnant: 'pregnant patients', asap: 'ASAP requests' };

export const PRIORITY_REASONS = Object.keys(PRIORITY_LABEL);

/** "Senior citizens, PWDs, pregnant patients and ASAP requests": who is seen first, every reason named. */
export function whoIsSeenFirst() {
  const names = PRIORITY_REASONS.map((r) => WHO[r]);
  const list = `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return list.charAt(0).toUpperCase() + list.slice(1);
}

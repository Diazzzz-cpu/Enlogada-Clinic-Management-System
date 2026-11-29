const userRepository = require('../repositories/userRepository');
const auditService = require('./auditService');
const notificationService = require('./notificationService');

/**
 * The sign-in lockout, shared by the password and the second step. [1.198.0] Moved out of
 * authService unchanged, so a wrong authenticator code counts toward the same lock as a wrong
 * password: otherwise a stolen password would give unlimited tries at the six digits.
 *
 * Lockout policy, deliberately forgiving, because the obvious design is dangerous here.
 *
 * A tight threshold turns the lockout into a denial of service against the clinic itself: anyone
 * who can guess receptionist@enlogada.com could fail five logins at 08:00 and take the front desk
 * offline during the morning rush, which is worse than the attack being prevented. Ten attempts
 * per fifteen minutes per account still makes online password guessing impractical, while the
 * worst case for a real staff member is a quarter of an hour rather than a phone call, and it
 * expires on its own, with no one needed to clear it.
 */
const FAILED_LOGIN_THRESHOLD = 10;
const LOCK_DURATION_MINUTES = 15;

const lockedMessage = (minutesLeft) =>
  `Too many failed sign-in attempts. This account is locked for another ${minutesLeft} minute${minutesLeft === 1 ? '' : 's'}.`;

/** Minutes left on this account's lock, or 0. */
function minutesLocked(user) {
  if (!user?.locked_until || new Date(user.locked_until) <= new Date()) return 0;
  return Math.max(1, Math.ceil((new Date(user.locked_until) - Date.now()) / 60000));
}

/** A 423 naming the lock. */
function lockedError(minutesLeft) {
  const error = new Error(lockedMessage(minutesLeft));
  error.statusCode = 423; // Locked
  return error;
}

/**
 * Counts one failure against the account, and locks it at the threshold.
 *
 * Counted per account, which is what the IP-keyed rate limiter cannot do: an attacker spreading
 * attempts across addresses still runs into this.
 */
async function recordFailure(user, { what = 'sign-in attempts' } = {}) {
  const state = await userRepository.registerFailedLogin(user.id, {
    threshold: FAILED_LOGIN_THRESHOLD,
    lockMinutes: LOCK_DURATION_MINUTES,
  });

  if (state?.locked_until && new Date(state.locked_until) > new Date()) {
    // Worth an audit entry and an alert: a genuine lockout is either an attack in progress or a
    // staff member about to be blocked from working, and both want someone to know.
    await auditService.log({
      actorId: user.id,
      action: 'auth.account_locked',
      entityType: 'user',
      entityId: user.id,
      description: `Locked after ${state.failed_login_count} consecutive failed ${what}`,
    });
    await notificationService.notifyRoles(['Admin', 'SuperAdmin'], {
      title: 'Account locked after failed sign-ins',
      target: { kind: 'activity' },
      message: `${user.email} — ${state.failed_login_count} consecutive failures. Unlocks automatically in ${LOCK_DURATION_MINUTES} minutes.`,
      type: 'warning',
    });
  }
  return state;
}

module.exports = {
  FAILED_LOGIN_THRESHOLD,
  LOCK_DURATION_MINUTES,
  lockedMessage,
  minutesLocked,
  lockedError,
  recordFailure,
};

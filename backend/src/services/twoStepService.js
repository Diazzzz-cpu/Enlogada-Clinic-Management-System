const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');
const db = require('../config/database');
const env = require('../config/environment');
const userRepository = require('../repositories/userRepository');
const twoStepRepository = require('../repositories/twoStepRepository');
const auditService = require('./auditService');
const { recordFailure, minutesLocked, lockedError } = require('./signInFailures');
const { generateSecret, matchingStep, otpauthUri, generateRecoveryCodes, normaliseRecoveryCode } = require('../utils/totp');
const { seal, open, hashRecoveryCode } = require('../utils/secretBox');
const { CLIENT_ROLE } = require('../constants/roles');
const { ValidationError, ConflictError, ForbiddenError, NotFoundError } = require('../errors');

/**
 * Two-step sign-in for staff. [1.198.0]
 *
 * A correct password for an account whose role asks for it returns a TICKET, never a session:
 * nothing else works until the second step is done, because nothing else has a token to work
 * with. The ticket is a short JWT signed with a key DERIVED from JWT_SECRET, so verifyToken (which
 * checks JWT_SECRET itself) can never mistake it for a session.
 *
 * At the first sign-in after a role is switched on, the ticket's mode is 'enrol': a secret is made,
 * shown as a QR, and becomes the account's once one code from it is confirmed; ten one-time
 * recovery codes are shown once and stored as keyed hashes. After that the mode is 'verify', at
 * every sign-in, and there is no "remember this device".
 *
 * A wrong code is 400, never 401 (api.js signs out on 401), and counts toward the same lockout as a
 * wrong password. Only a correct password ever reaches here, so nothing in these answers says
 * whether an address has an account.
 *
 * [1.200.0] A code works once (RFC 6238 section 5.2). The step it was for is spent with the sign-in,
 * and a code for that step or an earlier one is refused 400 with its own sentence. That refusal is NOT
 * counted toward the lockout: the code was right once, and the person only has to wait.
 */
const ISSUER = 'Enlogada Clinic';
const TICKET_MINUTES = 10;
const WRONG_CODE = "That code didn't work. Enter the 6-digit code your authenticator app shows now, or one of your recovery codes.";
const TICKET_GONE = 'This sign-in has expired. Please sign in again.';
const CODE_USED = 'That code was already used. Wait for the next one.';

const ticketKey = () => crypto.createHmac('sha256', env.JWT_SECRET).update('enlogada-two-step-ticket-v1').digest('hex');

/**
 * [1.201.0] Which ticket a setup belongs to: a hash of the ticket's own random id (`jti`). A pending
 * secret is kept for the ticket that started it and for no other. Null for a ticket without an id.
 */
const ticketFingerprint = (ticket) => {
  const decoded = jwt.decode(String(ticket || ''));
  return decoded?.jti ? crypto.createHash('sha256').update(String(decoded.jti)).digest('hex') : null;
};

/** The account's secret, or null when it has none that this server's key can read. */
const secretOf = (state) => (state?.two_step_enabled_at ? open(state.two_step_secret) : null);

/** A recovery code looks like XXXXX-XXXXX; an authenticator code is six digits. */
const looksLikeRecoveryCode = (code) => normaliseRecoveryCode(code).length === 10;

class TwoStepService {
  /**
   * The ticket for an account whose role asks for a second step, or null when it does not.
   * `user` is a findByEmail / findById row (it carries `roles`).
   */
  async challengeFor(user) {
    if (!(await twoStepRepository.requiredForRoles(user.roles))) return null;
    const state = await twoStepRepository.findState(user.id);
    // A random id per ticket [1.201.0]: setting up is tied to the ticket that started it.
    const ticket = jwt.sign({ sub: String(user.id), purpose: 'two_step', jti: crypto.randomBytes(16).toString('hex') }, ticketKey(), {
      algorithm: 'HS256',
      expiresIn: `${TICKET_MINUTES}m`,
    });
    return {
      ticket,
      mode: secretOf(state) ? 'verify' : 'enrol',
      expiresInSeconds: TICKET_MINUTES * 60,
    };
  }

  /** The account a ticket was issued to, still active and not locked. */
  async accountFor(ticket) {
    let decoded;
    try {
      decoded = jwt.verify(String(ticket || ''), ticketKey(), { algorithms: ['HS256'] });
    } catch {
      throw new ValidationError(TICKET_GONE);
    }
    if (decoded.purpose !== 'two_step') throw new ValidationError(TICKET_GONE);
    const user = await userRepository.findById(Number(decoded.sub));
    if (!user) throw new ValidationError(TICKET_GONE);
    if (user.status === false) throw new ForbiddenError('User account is deactivated');
    const locked = minutesLocked(await userRepository.findLockState(user.id));
    if (locked) throw lockedError(locked);
    return user;
  }

  /** A wrong code: counted, and answered 423 once it locks the account, 400 before that. */
  async refuse(user) {
    const state = await recordFailure(user, { what: 'sign-in codes' });
    const locked = minutesLocked(state);
    if (locked) throw lockedError(locked);
    throw new ValidationError(WRONG_CODE);
  }

  /** The second step at sign-in: a code from the app, or a recovery code (spent). Returns the account. */
  async verify({ ticket, code }) {
    const user = await this.accountFor(ticket);
    const state = await twoStepRepository.findState(user.id);
    const secret = secretOf(state);
    if (!secret) throw new ValidationError('Two-step sign-in is not set up for this account yet. Please sign in again.');

    let usedRecovery = false;
    const step = matchingStep(secret, code);
    if (step === null) {
      if (!looksLikeRecoveryCode(code)
        || !(await twoStepRepository.useRecoveryCode(user.id, hashRecoveryCode(normaliseRecoveryCode(code))))) {
        return this.refuse(user);
      }
      usedRecovery = true;
    } else if (!(await twoStepRepository.claimStep(user.id, step))) {
      // [1.200.0] Right, but already used (or older than one used): not a guess, so not counted.
      const used = new ValidationError(CODE_USED);
      used.details = { codeUsed: true };
      throw used;
    }
    await userRepository.clearLoginFailures(user.id);
    let recoveryLeft;
    if (usedRecovery) {
      recoveryLeft = (await twoStepRepository.findState(user.id)).recovery_left;
      await auditService.log({
        actorId: user.id,
        action: 'auth.recovery_code_used',
        entityType: 'user',
        entityId: user.id,
        description: `Signed in with a recovery code; ${recoveryLeft} left`,
      });
    }
    return { user, recoveryLeft };
  }

  /**
   * Setting up, step 1: the secret, as a QR and as text to type. [1.201.0] Asked again with the SAME
   * ticket (a screen mounted twice), it returns the secret that ticket already started, so the key on
   * screen is the one the server holds. A different ticket, or a fresh sign-in after one expired (an
   * expired ticket is refused by accountFor), always gets a new secret: an abandoned setup is never
   * reused.
   */
  async startEnrolment({ ticket }) {
    const user = await this.accountFor(ticket);
    const state = await twoStepRepository.findState(user.id);
    if (secretOf(state)) throw new ConflictError('Two-step sign-in is already set up for this account. Please sign in again.');
    const stored = await twoStepRepository.pendingForTicket(user.id, ticketFingerprint(ticket), seal(generateSecret()));
    const secret = open(stored);
    if (!secret) throw new ValidationError('Two-step sign-in could not be set up. Please sign in again.');
    const uri = otpauthUri({ secret, account: user.email, issuer: ISSUER });
    const qr = await QRCode.toDataURL(uri, { margin: 1, width: 240, errorCorrectionLevel: 'M' });
    return { secret, qr, uri, account: user.email, issuer: ISSUER };
  }

  /** Setting up, step 2: one code from the new secret proves the phone has it. Returns the recovery codes, once. */
  async confirmEnrolment({ ticket, code }) {
    const user = await this.accountFor(ticket);
    const state = await twoStepRepository.findState(user.id);
    if (secretOf(state)) throw new ConflictError('Two-step sign-in is already set up for this account. Please sign in again.');
    // [1.201.0] Only the ticket that started this setup may finish it.
    const fingerprint = ticketFingerprint(ticket);
    const pending = fingerprint && state?.two_step_pending_ticket === fingerprint ? open(state.two_step_pending_secret) : null;
    if (!pending) throw new ValidationError('Start setting up again: scan the new code your screen shows.');
    const step = matchingStep(pending, code);
    if (step === null) return this.refuse(user);

    const recoveryCodes = generateRecoveryCodes();
    await db.withTransaction(async () => {
      await twoStepRepository.enable(
        user.id,
        seal(pending),
        recoveryCodes.map((c) => hashRecoveryCode(normaliseRecoveryCode(c))),
        step
      );
      await userRepository.clearLoginFailures(user.id);
      await auditService.log({
        actorId: user.id,
        action: 'auth.two_step_enrolled',
        entityType: 'user',
        entityId: user.id,
        description: 'Set up two-step sign-in with an authenticator app; 10 recovery codes issued',
      });
    });
    return { user, recoveryCodes };
  }

  /**
   * A lost phone. Nobody resets their own; an Admin resets a front-line account's; an Admin's or a
   * Super Admin's needs a Super Admin, and a different one (resetTwoStep.js covers a clinic with
   * only one). The account enrols again at its next sign-in, and every session it holds ends.
   */
  async resetFor(targetId, actor) {
    const target = await userRepository.findById(Number(targetId));
    if (!target) throw new NotFoundError('Staff account not found');
    if (Number(target.id) === Number(actor.userId)) {
      throw new ForbiddenError('Someone else must reset your two-step sign-in. Ask another Super Admin, or an Admin for a staff account.');
    }
    const targetRoles = target.roles || [];
    if (targetRoles.length === 0 || targetRoles.every((r) => r === CLIENT_ROLE)) {
      throw new ConflictError('Patient accounts do not use two-step sign-in.');
    }
    const elevated = targetRoles.includes('SuperAdmin') || targetRoles.includes('Admin');
    if (elevated && !(actor.roles || []).includes('SuperAdmin')) {
      throw new ForbiddenError("Only a Super Admin can reset an Admin's or a Super Admin's two-step sign-in.");
    }

    await db.withTransaction(async () => {
      await twoStepRepository.reset(target.id);
      await userRepository.revokeSessions(target.id);
      await auditService.log({
        actorId: actor.userId,
        action: 'auth.two_step_reset',
        entityType: 'user',
        entityId: target.id,
        description: `Reset two-step sign-in for ${target.first_name} ${target.last_name} (${target.email}); they set it up again at their next sign-in, and every session they held was ended`,
      });
    });
    return { id: target.id, email: target.email };
  }

  async listRoles() {
    return (await twoStepRepository.listRoles()).filter((r) => r.role !== CLIENT_ROLE);
  }

  /** Super Admin turns the second step on or off for one role; logged every time. */
  async setRoleRequired(roleName, required, actor) {
    if (typeof required !== 'boolean') throw new ValidationError('Say whether this role needs two-step sign-in (true or false).');
    if (roleName === CLIENT_ROLE) throw new ValidationError('Patients do not use two-step sign-in.');
    const before = (await twoStepRepository.listRoles()).find((r) => r.role === roleName);
    if (!before) throw new NotFoundError(`No role is called ${roleName}.`);
    if (before.required !== required) {
      await db.withTransaction(async () => {
        await twoStepRepository.setRoleRequired(roleName, required);
        await auditService.log({
          actorId: actor.userId,
          action: 'rbac.two_step_changed',
          entityType: 'role',
          entityId: null,
          description: `Turned two-step sign-in ${required ? 'on' : 'off'} for ${roleName}`,
        });
      });
    }
    return this.listRoles();
  }
}

module.exports = new TwoStepService();

const db = require('../config/database');

/**
 * Two-step sign-in. [1.198.0] The per-role switch, each account's sealed secret, and its one-time
 * recovery codes. The secret is never read or written here in plain text: services seal and open it
 * (utils/secretBox.js), and a recovery code arrives already hashed.
 */
class TwoStepRepository {
  /** Whether any of these roles asks for a second step. */
  async requiredForRoles(roleNames) {
    const names = (roleNames || []).filter(Boolean);
    if (names.length === 0) return false;
    const { rows } = await db.query(
      'SELECT COALESCE(BOOL_OR(requires_two_step), FALSE) AS required FROM roles WHERE name = ANY($1::text[])',
      [names]
    );
    return rows[0].required === true;
  }

  async findState(userId) {
    const { rows } = await db.query(
      `SELECT u.two_step_secret, u.two_step_pending_secret, u.two_step_enabled_at,
              (SELECT COUNT(*)::int FROM user_recovery_codes c WHERE c.user_id = u.id AND c.used_at IS NULL) AS recovery_left
         FROM users u WHERE u.id = $1`,
      [userId]
    );
    return rows[0] || null;
  }

  async setPending(userId, sealedSecret) {
    await db.query('UPDATE users SET two_step_pending_secret = $2 WHERE id = $1', [userId, sealedSecret]);
  }

  /** The pending secret becomes the account's, with a fresh set of recovery codes. Call inside a transaction. */
  async enable(userId, sealedSecret, recoveryHashes) {
    await db.query(
      `UPDATE users SET two_step_secret = $2, two_step_pending_secret = NULL, two_step_enabled_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [userId, sealedSecret]
    );
    await db.query('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
    await db.query(
      'INSERT INTO user_recovery_codes (user_id, code_hash) SELECT $1, UNNEST($2::text[])',
      [userId, recoveryHashes]
    );
  }

  /** Spends one recovery code. True for exactly one caller, so a code never works twice. */
  async useRecoveryCode(userId, codeHash) {
    const { rowCount } = await db.query(
      `UPDATE user_recovery_codes SET used_at = CURRENT_TIMESTAMP
        WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL`,
      [userId, codeHash]
    );
    return rowCount === 1;
  }

  /** Back to not set up: the account enrols again at its next sign-in. Call inside a transaction. */
  async reset(userId) {
    await db.query(
      `UPDATE users SET two_step_secret = NULL, two_step_pending_secret = NULL, two_step_enabled_at = NULL
        WHERE id = $1`,
      [userId]
    );
    await db.query('DELETE FROM user_recovery_codes WHERE user_id = $1', [userId]);
  }

  /** Every role and its switch, with how many active staff hold it and how many of those have set it up. */
  async listRoles() {
    const { rows } = await db.query(
      `SELECT r.name AS role, r.requires_two_step AS required,
              COUNT(DISTINCT u.id) FILTER (WHERE u.status IS NOT FALSE)::int AS accounts,
              COUNT(DISTINCT u.id) FILTER (WHERE u.status IS NOT FALSE AND u.two_step_enabled_at IS NOT NULL)::int AS enrolled
         FROM roles r
         LEFT JOIN user_roles ur ON ur.role_id = r.id AND ur.is_active = TRUE
                                AND (ur.starts_at IS NULL OR ur.starts_at <= NOW())
                                AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
         LEFT JOIN users u ON u.id = ur.user_id
        GROUP BY r.id, r.name, r.requires_two_step
        ORDER BY r.id`
    );
    return rows;
  }

  async setRoleRequired(roleName, required) {
    const { rows } = await db.query(
      'UPDATE roles SET requires_two_step = $2 WHERE name = $1 RETURNING name, requires_two_step',
      [roleName, required]
    );
    return rows[0] || null;
  }
}

module.exports = new TwoStepRepository();

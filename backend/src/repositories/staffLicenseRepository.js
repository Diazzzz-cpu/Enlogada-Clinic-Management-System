const db = require('../config/database');

/**
 * PRC licences. [1.184.0] `expires_on` is returned as 'YYYY-MM-DD' text, so no time zone can move it
 * a day: it is a date on a card, not a moment.
 */
const COLUMNS = `
  sl.id, sl.user_id, sl.holder_name, sl.profession, sl.license_number,
  TO_CHAR(sl.expires_on, 'YYYY-MM-DD') AS expires_on,
  sl.checked_by, sl.checked_at, sl.updated_at,
  NULLIF(TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), '') AS account_name,
  u.email AS account_email,
  NULLIF(TRIM(COALESCE(cb.first_name, '') || ' ' || COALESCE(cb.last_name, '')), '') AS checked_by_name,
  COALESCE((SELECT array_agg(tc.name ORDER BY tc.name)
              FROM staff_license_departments sld JOIN test_categories tc ON tc.id = sld.category_id
             WHERE sld.license_id = sl.id), '{}') AS signs_for`;

const FROM = `
  FROM staff_licenses sl
  LEFT JOIN users u  ON u.id = sl.user_id
  LEFT JOIN users cb ON cb.id = sl.checked_by`;

class StaffLicenseRepository {
  async findAll() {
    const { rows } = await db.query(`SELECT ${COLUMNS} ${FROM} ORDER BY sl.expires_on, sl.holder_name`);
    return rows;
  }

  async findById(id) {
    const { rows } = await db.query(`SELECT ${COLUMNS} ${FROM} WHERE sl.id = $1`, [id]);
    return rows[0] || null;
  }

  /** The licences a release in this department rests on: its signatories, and the releasing account's own. */
  async findForRelease(categoryName, userId) {
    const { rows } = await db.query(
      `SELECT ${COLUMNS},
              (sl.user_id = $2) AS is_releaser,
              EXISTS (SELECT 1 FROM staff_license_departments sld JOIN test_categories tc ON tc.id = sld.category_id
                       WHERE sld.license_id = sl.id AND tc.name = $1) AS is_signatory
         ${FROM}
        WHERE sl.user_id = $2
           OR EXISTS (SELECT 1 FROM staff_license_departments sld JOIN test_categories tc ON tc.id = sld.category_id
                       WHERE sld.license_id = sl.id AND tc.name = $1)
        ORDER BY sl.expires_on, sl.holder_name`,
      [categoryName, userId]
    );
    return rows;
  }

  async create({ userId, holderName, profession, licenseNumber, expiresOn, checkedBy }) {
    const { rows } = await db.query(
      `INSERT INTO staff_licenses (user_id, holder_name, profession, license_number, expires_on, checked_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [userId, holderName, profession, licenseNumber, expiresOn, checkedBy]
    );
    return rows[0].id;
  }

  /** Every field is the caller's whole statement of the licence: the form sends them all. */
  async update(id, { userId, holderName, profession, licenseNumber, expiresOn, checkedBy }) {
    const { rowCount } = await db.query(
      `UPDATE staff_licenses
          SET user_id = $2, holder_name = $3, profession = $4, license_number = $5, expires_on = $6,
              checked_by = $7, checked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [id, userId, holderName, profession, licenseNumber, expiresOn, checkedBy]
    );
    return rowCount > 0;
  }

  async setDepartments(licenseId, categoryIds) {
    await db.query('DELETE FROM staff_license_departments WHERE license_id = $1', [licenseId]);
    for (const categoryId of categoryIds) {
      await db.query('INSERT INTO staff_license_departments (license_id, category_id) VALUES ($1, $2)', [licenseId, categoryId]);
    }
  }

  async remove(id) {
    const { rows } = await db.query('DELETE FROM staff_licenses WHERE id = $1 RETURNING holder_name, profession, license_number', [id]);
    return rows[0] || null;
  }

  /** The accounts a licence may belong to: active department staff. */
  async findDepartmentStaffAccounts(roleNames) {
    const { rows } = await db.query(
      `SELECT DISTINCT u.id, u.first_name, u.last_name, u.email
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
        WHERE r.name = ANY($1) AND u.status
        ORDER BY u.first_name, u.last_name`,
      [roleNames]
    );
    return rows;
  }
}

module.exports = new StaffLicenseRepository();

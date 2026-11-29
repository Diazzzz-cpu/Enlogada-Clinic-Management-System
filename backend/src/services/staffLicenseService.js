const db = require('../config/database');
const staffLicenseRepository = require('../repositories/staffLicenseRepository');
const testRepository = require('../repositories/testRepository');
const auditService = require('./auditService');
const { ValidationError, NotFoundError } = require('../errors');
const { DIAGNOSTIC_CATEGORIES, CATEGORY_TO_STAFF_ROLE } = require('../constants/modality');
const { daysUntil, licenseState, licenseWarning } = require('../utils/licenseExpiry');

/** The clinic's local date, YYYY-MM-DD (environment.js pins the clock to the clinic's zone). */
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Only the three departments' staff are asked for a licence. */
const DEPARTMENT_ROLES = Object.values(CATEGORY_TO_STAFF_ROLE);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const isCalendarDate = (value) => {
  if (!DATE_ONLY.test(String(value))) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

/** A row as the screens read it: the state is worked out here, against the clinic's today. */
function shape(row, today) {
  return {
    id: row.id,
    userId: row.user_id,
    accountName: row.account_name,
    accountEmail: row.account_email,
    holderName: row.holder_name,
    profession: row.profession,
    licenseNumber: row.license_number,
    expiresOn: row.expires_on,
    signsFor: row.signs_for || [],
    checkedByName: row.checked_by_name,
    checkedAt: row.checked_at,
    daysLeft: daysUntil(row.expires_on, today),
    state: licenseState(row.expires_on, today),
    warning: licenseWarning({ holderName: row.holder_name, profession: row.profession, expiresOn: row.expires_on }, today),
    ...(row.is_releaser !== undefined ? { isReleaser: row.is_releaser, isSignatory: row.is_signatory } : {}),
  };
}

/**
 * PRC licences, managed on Staff Accounts. [1.184.0]
 *
 * Kept for the people the clinic's reports rest on: the department's signatories (who may have no
 * account) and the Laboratory, X-ray and Ultrasound staff. The expiry date is typed from the card.
 * Warnings only: an expired licence never blocks a release; whoever releases is told.
 */
class StaffLicenseService {
  async list() {
    const today = localToday();
    const [rows, accounts, categories] = await Promise.all([
      staffLicenseRepository.findAll(),
      staffLicenseRepository.findDepartmentStaffAccounts(DEPARTMENT_ROLES),
      testRepository.findAllCategories(),
    ]);
    const licensed = new Set(rows.map((r) => r.user_id).filter(Boolean));
    return {
      licenses: rows.map((r) => shape(r, today)),
      // Department staff with no licence on file: they are the ones asked for one.
      accounts: accounts.map((a) => ({
        id: a.id, name: `${a.first_name} ${a.last_name}`.trim(), email: a.email, hasLicense: licensed.has(a.id),
      })),
      departments: categories.filter((c) => DIAGNOSTIC_CATEGORIES.includes(c.name)).map((c) => c.name),
    };
  }

  /** Every field is required, because the form is the whole licence. */
  async validate(body) {
    const text = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
    const holderName = text(body.holderName);
    const profession = text(body.profession);
    const licenseNumber = text(body.licenseNumber);
    const expiresOn = String(body.expiresOn ?? '').trim();
    if (!holderName) throw new ValidationError('Give the name as it is on the licence.');
    if (holderName.length > 150) throw new ValidationError('That name is too long.');
    if (!profession) throw new ValidationError('Give the profession on the licence, e.g. Medical Technologist.');
    if (profession.length > 100) throw new ValidationError('That profession is too long.');
    if (!licenseNumber) throw new ValidationError('Give the licence number.');
    if (licenseNumber.length > 30) throw new ValidationError('That licence number is too long.');
    if (!isCalendarDate(expiresOn)) throw new ValidationError('Give the expiry date printed on the card.');

    let userId = null;
    if (body.userId !== undefined && body.userId !== null && body.userId !== '') {
      userId = parseInt(body.userId, 10);
      const allowed = await staffLicenseRepository.findDepartmentStaffAccounts(DEPARTMENT_ROLES);
      if (!allowed.some((a) => a.id === userId)) {
        throw new ValidationError('A licence can belong to an active Laboratory, X-ray or Ultrasound staff account, or to nobody here.');
      }
    }

    const signsFor = [...new Set((Array.isArray(body.signsFor) ? body.signsFor : []).map(String))];
    const unknown = signsFor.filter((s) => !DIAGNOSTIC_CATEGORIES.includes(s));
    if (unknown.length) throw new ValidationError(`${unknown.join(', ')} is not a department of the clinic.`);
    if (!userId && signsFor.length === 0) {
      throw new ValidationError('A licence with no account here belongs to a signatory: choose whose reports they sign.');
    }
    const categories = await testRepository.findAllCategories();
    const categoryIds = signsFor.map((name) => categories.find((c) => c.name === name)?.id).filter(Boolean);

    return { holderName, profession, licenseNumber, expiresOn, userId, signsFor, categoryIds };
  }

  async save(id, body, requestingUser) {
    const v = await this.validate(body);
    const existing = id ? await staffLicenseRepository.findById(id) : null;
    if (id && !existing) throw new NotFoundError('That licence is no longer on file.');

    const savedId = await db.withTransaction(async () => {
      const licenseId = id
        ? (await staffLicenseRepository.update(id, { ...v, checkedBy: requestingUser.userId }), Number(id))
        : await staffLicenseRepository.create({ ...v, checkedBy: requestingUser.userId });
      await staffLicenseRepository.setDepartments(licenseId, v.categoryIds);
      const what = `${v.holderName}, ${v.profession}, PRC ${v.licenseNumber}, expires ${v.expiresOn}`
        + (v.signsFor.length ? `; signs ${v.signsFor.join(' and ')} reports` : '');
      await auditService.log({
        actorId: requestingUser.userId,
        action: id ? 'staff_license.updated' : 'staff_license.recorded',
        entityType: 'staff_license',
        entityId: licenseId,
        description: id
          ? `Updated a PRC licence: ${what} (was PRC ${existing.license_number}, expires ${existing.expires_on})`
          : `Recorded a PRC licence from the card: ${what}`,
      });
      return licenseId;
    });
    return shape(await staffLicenseRepository.findById(savedId), localToday());
  }

  async remove(id, requestingUser) {
    const removed = await db.withTransaction(async () => {
      const row = await staffLicenseRepository.remove(id);
      if (!row) throw new NotFoundError('That licence is no longer on file.');
      await auditService.log({
        actorId: requestingUser.userId,
        action: 'staff_license.removed',
        entityType: 'staff_license',
        entityId: Number(id),
        description: `Removed the PRC licence of ${row.holder_name}, ${row.profession}, PRC ${row.license_number}`,
      });
      return row;
    });
    return removed;
  }

  /**
   * What the person about to release a report in `category` should be told: the department's
   * signatories, and their own licence if they hold one, each with a warning only when it is due.
   */
  async forRelease(category, requestingUser) {
    if (!DIAGNOSTIC_CATEGORIES.includes(category)) throw new ValidationError('That is not a department of the clinic.');
    const today = localToday();
    const rows = await staffLicenseRepository.findForRelease(category, requestingUser.userId);
    const warnings = rows.map((r) => shape(r, today)).filter((l) => l.warning);
    return { category, warnings };
  }
}

module.exports = new StaffLicenseService();

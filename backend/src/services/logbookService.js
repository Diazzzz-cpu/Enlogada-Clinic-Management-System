const logbookRepository = require('../repositories/logbookRepository');
const auditService = require('./auditService');
const userRepository = require('../repositories/userRepository');
const { rolesLabel } = require('../utils/roleLabel');
const { DIAGNOSTIC_CATEGORIES, categoryLabel, departmentsForUser, userCoversCategory } = require('../constants/modality');

/**
 * The logbook. [1.203.0] One line per test performed, from the clinic's own records, for a date range and a
 * department: what an inspector reads at a diagnostic clinic. It is NOT an official DOH form (the clinic
 * files none), and every print and export says so.
 *
 * Who sees what: a department's staff their own department, Admin and Super Admin all of them (the account's
 * `departments`, null for unrestricted, as every result read decides it). Printing and exporting are Admin
 * and Super Admin, and each is logged (report.printed, report.exported).
 */
const NOTE = "From the clinic's own records. This is not an official DOH form.";
const MAX_DAYS = 366;
const PAGE_MAX = 100;

const fail = (status, message) => {
  const error = new Error(message);
  error.statusCode = status;
  return error;
};

const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(new Date(`${v}T00:00:00`).getTime());

function assertRange(from, to) {
  if (!isDate(from) || !isDate(to)) throw fail(400, 'Give the dates as YYYY-MM-DD.');
  if (from > to) throw fail(400, 'The start date is after the end date.');
  const days = (new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86400000;
  if (days > MAX_DAYS) throw fail(400, 'Choose a range of a year or less.');
}

const isAdmin = (user) => (user?.roles || []).some((r) => r === 'Admin' || r === 'SuperAdmin');

/** The departments this account may read, narrowed to `department` when one is asked for. */
function scope(user, department) {
  const mine = user?.departments ?? departmentsForUser(user);
  if (department && department !== 'All') {
    if (!DIAGNOSTIC_CATEGORIES.includes(department)) throw fail(400, `Choose one of: ${DIAGNOSTIC_CATEGORIES.join(', ')}.`);
    if (!userCoversCategory(mine, department)) throw fail(403, `You do not cover ${categoryLabel(department)}.`);
    return [department];
  }
  if (mine === null || mine === undefined) return null;
  const covered = DIAGNOSTIC_CATEGORIES.filter((d) => userCoversCategory(mine, d));
  if (covered.length === 0) throw fail(403, 'The logbook is for the departments you cover, and you cover none.');
  return covered;
}

/** A line as the screens and the exports read it. */
function shape(row) {
  return {
    visitTestId: row.visit_test_id,
    visitId: row.visit_id,
    visitAt: row.visit_at,
    ticket: row.queue_number,
    patientId: row.patient_id,
    patientName: `${row.first_name} ${row.last_name}`,
    age: row.age,
    sex: row.sex,
    test: row.test_name,
    department: row.category_name,
    departmentLabel: categoryLabel(row.category_name),
    doctor: row.referring_physician || null,
    doctorPrc: row.referring_physician_prc || null,
    cameInAs: row.came_in_as,
    releasedAt: row.released_at || row.performed_at || null,
    releasedBy: row.released_by_name || row.performed_by_name || null,
    markedDone: !row.released_at && Boolean(row.performed_at),
    collectedAt: row.collected_at || null,
    collectedBy: row.collected_at ? (row.collected_by_patient ? 'The patient' : row.collected_by_name) : null,
    receiptShown: row.collected_at ? Boolean(row.collected_receipt_shown) : null,
  };
}

class LogbookService {
  get note() { return NOTE; }

  /** One server page. */
  async page({ from, to, department = null, page = 1, limit = 50 }, user) {
    assertRange(from, to);
    const departments = scope(user, department);
    const size = Math.min(Math.max(parseInt(limit, 10) || 50, 1), PAGE_MAX);
    const pageNo = Math.max(parseInt(page, 10) || 1, 1);
    const rows = await logbookRepository.findPage({ from, to, departments, limit: size, offset: (pageNo - 1) * size });
    const total = rows[0]?.total_count ?? 0;
    return {
      from, to, department: department && department !== 'All' ? department : null,
      lines: rows.map(shape), total, page: pageNo, totalPages: Math.max(1, Math.ceil(total / size)),
      canExport: isAdmin(user), note: NOTE,
    };
  }

  /** Every line, for a print or an export: Admin and Super Admin only. */
  async all({ from, to, department = null, patientId = null }, user) {
    if (!isAdmin(user)) throw fail(403, 'Printing and exporting the logbook is for Admin and Super Admin.');
    if (patientId === null) assertRange(from, to);
    const departments = scope(user, department);
    const rows = await logbookRepository.findAll({
      from: from || '1900-01-01', to: to || '2999-12-31', departments, patientId,
    });
    const dept = department && department !== 'All' ? department : null;
    return {
      title: 'Logbook', from, to, department: dept, departmentLabel: dept ? categoryLabel(dept) : 'All departments',
      lines: rows.map(shape), note: NOTE,
    };
  }

  /** A patient's finished visits, the same lines, for "Visit history" from their name. */
  async forPatient(patientId, user) {
    const departments = scope(user, null);
    const rows = await logbookRepository.findAll({ from: '1900-01-01', to: '2999-12-31', departments, patientId });
    // Newest first: the question asked of one patient is "what did they have last".
    return { lines: rows.map(shape).reverse(), note: NOTE };
  }

  /**
   * [1.209.0] Who an export is generated by, as it prints at the foot of the file with a line to sign on:
   * "Jesie Enlogada" and "Super Admin". Read from the account, not the token, so a renamed account says so.
   */
  async exporter(user) {
    const account = user?.userId ? await userRepository.findById(user.userId) : null;
    const name = [account?.first_name, account?.last_name].filter(Boolean).join(' ') || user?.email || 'Unknown';
    return { name, role: rolesLabel(account?.roles || user?.roles || []) };
  }

  /** report.printed / report.exported, with the range, the department and how many lines. */
  async recordOutput({ from, to, department = null, patientId = null, how, format = null, lines = 0 }, user) {
    // One patient's visit history prints for whoever may read it; the whole logbook for Admin and Super Admin.
    if (!patientId && !isAdmin(user)) throw fail(403, 'Printing and exporting the logbook is for Admin and Super Admin.');
    const what = patientId ? `one patient's visit history (PT-${patientId})` : `the logbook for ${from} to ${to}`;
    await auditService.log({
      actorId: user?.userId,
      action: how === 'printed' ? 'report.printed' : 'report.exported',
      entityType: 'report',
      entityId: null,
      description: `${how === 'printed' ? 'Printed' : `Exported (${String(format).toUpperCase()})`} ${what}`
        + `${department && department !== 'All' ? `, ${categoryLabel(department)}` : ', all departments'}: ${lines} line${lines === 1 ? '' : 's'}.`,
    });
  }
}

module.exports = new LogbookService();
module.exports.shape = shape;

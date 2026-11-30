const resultRepository = require('../repositories/resultRepository');
const notificationService = require('./notificationService');
const appointmentService = require('./appointmentService');
const { TURNAROUND_TARGET_MINUTES } = require('../config/turnaroundTargets');
const { formatTime12 } = require('../constants/clockFormat');
const { localDateStr } = require('../utils/csvExport');
const { closingWindow } = require('../utils/closingNotice');
const {
  DIAGNOSTIC_CATEGORIES, CATEGORY_TO_STAFF_ROLE, categoryLabel, departmentsForUser, userCoversCategory,
} = require('../constants/modality');

/**
 * A patient in the queue with no uploaded test result. [1.163.0] Steven's rule, every department.
 *
 * [1.202.0] Each test is judged against its own result time (`tests.result_minutes`: the clinic wrote 1 to
 * 3 hours beside every test). TURNAROUND_TARGETS stands in only for a test without one. The example below
 * is the one-hour case:
 *
 *   3:15 PM in the queue: if no result is uploaded by 4:15 PM, ping the department, Admin and SuperAdmin.
 *   Uploaded before then: nobody is pinged.
 *   4:17 PM in the queue: its hour runs past the 5:00 PM close, so 15 minutes before closing (4:45 PM) every
 *   test still with no result pings, whatever its own hour says (utils/closingNotice.js).
 *
 * "In the queue" is the worklist's own rule: paid and here, whichever came last. A booking not yet checked
 * in, or a walk-in not yet paid, has started no clock.
 *
 * Two parts, because a bell can be missed: `sweep` rings it once per patient and department, and `list`
 * feeds the banner that stays on every screen until the result is uploaded, and cannot be dismissed.
 */
/** ", usually 2 hours" when the tests share one result time; nothing when they differ or have none. */
function resultTimeWords(minutes = []) {
  const unique = [...new Set(minutes)];
  if (unique.length !== 1) return '';
  const m = unique[0];
  return m % 60 === 0 ? ` (${m / 60} hour${m === 60 ? '' : 's'})` : ` (${m} minutes)`;
}

class OverdueResultService {
  async closingNow(now = new Date()) {
    const day = await appointmentService.resolveDay(localDateStr(now));
    return closingWindow(day, now.getHours() * 60 + now.getMinutes());
  }

  /**
   * Rings the bell for whoever newly went over. Safe beside other servers: each test is claimed first.
   * In the last 15 minutes it is the closing call and covers every test with no result; one that has
   * had it is not rung again that day by its own hour running out, minutes later.
   *
   * @param {{ closing?: { inWindow: boolean, closesAt: string|null } }} [options]  for a test, a clock
   * @returns {Promise<number>} how many patients were told about
   */
  async sweep({ closing = null } = {}) {
    const window = closing || await this.closingNow();
    let notified = 0;
    for (const department of DIAGNOSTIC_CATEGORIES) {
      // The department's figure stands in for a test with no result time of its own; null judges only those
      // that have one.
      const fallback = TURNAROUND_TARGET_MINUTES[department] ?? null;
      const rows = window.inWindow
        ? await resultRepository.claimBeforeClosing(department)
        : await resultRepository.claimOverdue(department, fallback);
      const byVisit = new Map();
      for (const row of rows) {
        if (!byVisit.has(row.visit_id)) byVisit.set(row.visit_id, { ...row, tests: [], minutes: [] });
        byVisit.get(row.visit_id).tests.push(row.test_name);
        if (row.result_minutes) byVisit.get(row.visit_id).minutes.push(Number(row.result_minutes));
      }
      const label = categoryLabel(department);
      // [1.172.0] Several patients in one sweep ring the bell ONCE for the department. One per patient
      // meant 100 notifications each, for the department's staff, the Admin and the Super Admin, on
      // a busy day, burying everything else in the bell. One patient still reads as before.
      if (byVisit.size > 1) {
        const visits = [...byVisit.values()];
        const named = visits.slice(0, 3).map((v) => `${v.queue_number ? `${v.queue_number} ` : ''}${v.first_name} ${v.last_name}`).join(', ');
        const more = visits.length > 3 ? `, and ${visits.length - 3} more` : '';
        await notificationService.notifyRoles([CATEGORY_TO_STAFF_ROLE[department], 'Admin', 'SuperAdmin'], {
          title: `No test result uploaded for ${visits.length} patients in ${label}`,
          target: { kind: 'worklist', departments: [department] },
          message: window.inWindow
            ? `${named}${more}. The clinic closes at ${formatTime12(window.closesAt)}.`
            : `${named}${more}. Each is past its test's result time.`,
          type: 'critical',
        });
        notified += visits.length;
        continue;
      }
      for (const visit of byVisit.values()) {
        const ticket = visit.queue_number ? `Ticket ${visit.queue_number}, ` : '';
        await notificationService.notifyRoles([CATEGORY_TO_STAFF_ROLE[department], 'Admin', 'SuperAdmin'], {
          title: `No test result uploaded for: ${ticket}${visit.first_name} ${visit.last_name}`,
          target: { kind: 'worklist', departments: [department], find: `${visit.first_name} ${visit.last_name}` },
          message: window.inWindow
            ? `${visit.tests.join(', ')} (${label}). The clinic closes at ${formatTime12(window.closesAt)}.`
            : `${visit.tests.join(', ')} (${label}). Past the result time${resultTimeWords(visit.minutes)}.`,
          type: 'critical',
        });
        notified += 1;
      }
    }
    return notified;
  }

  /**
   * What this person answers for, on the banner: their own departments, or all of them for an Admin. Each
   * test carries its own result time and how far past it is [1.202.0]; in the last 15 minutes before closing
   * every test with no result is listed (`closesAt`), whatever its own time says.
   */
  async list(user) {
    const departments = user.departments ?? departmentsForUser(user);
    const window = await this.closingNow();
    const out = [];
    for (const department of DIAGNOSTIC_CATEGORIES) {
      if (!userCoversCategory(departments, department)) continue;
      const fallback = TURNAROUND_TARGET_MINUTES[department] ?? null;
      const rows = await resultRepository.findOverdue(department, fallback, { closing: window.inWindow });
      if (rows.length === 0) continue;
      out.push({
        department,
        label: categoryLabel(department),
        closesAt: window.inWindow ? formatTime12(window.closesAt) : null,
        patients: rows.map((r) => ({
          visitTestId: r.visit_test_id,
          ticket: r.queue_number,
          name: `${r.first_name} ${r.last_name}`,
          test: r.test_name,
          waited: r.waited_minutes,
          resultMinutes: r.result_minutes ?? null,
          // How long past its result time; null when it has none (listed only because the clinic closes soon).
          past: r.result_minutes ? Math.max(0, r.waited_minutes - r.result_minutes) : null,
        })),
      });
    }
    return out;
  }
}

module.exports = new OverdueResultService();

const reportRepository = require('../repositories/reportRepository');
const { departmentsForUser } = require('../constants/modality');
const cashCountService = require('./cashCountService');
const auditService = require('./auditService');
const { describeForLog } = require('../utils/cashCountReport');

const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/;

// Turnaround targets: config/turnaroundTargets.js, which explains why there is no default.
const { TURNAROUND_TARGET_MINUTES } = require('../config/turnaroundTargets');

function assertValidRange(startDate, endDate) {
  if (!startDate || !endDate) {
    const error = new Error('startDate and endDate are both required (YYYY-MM-DD).');
    error.statusCode = 400;
    throw error;
  }
  if (!DATE_FORMAT.test(startDate) || !DATE_FORMAT.test(endDate)) {
    const error = new Error('startDate and endDate must be in YYYY-MM-DD format.');
    error.statusCode = 400;
    throw error;
  }
  if (startDate > endDate) {
    const error = new Error('startDate must not be after endDate.');
    error.statusCode = 400;
    throw error;
  }
}

class ReportService {
  async getSummaryReport(startDate, endDate) {
    assertValidRange(startDate, endDate);

    const [revenueTrend, serviceVolume, visitStatusBreakdown, paymentMethodBreakdown, hourlyArrivals] = await Promise.all([
      reportRepository.getRevenueTrend(startDate, endDate),
      reportRepository.getServiceVolume(startDate, endDate),
      reportRepository.getVisitStatusBreakdown(startDate, endDate),
      reportRepository.getPaymentMethodBreakdown(startDate, endDate),
      // [1.111.0] Moved here from the Analytics tab, which is gone: when patients arrive is a
      // volume question, and Trends is where volume is read. The same query Today reads.
      reportRepository.getHourlyPatientArrivals(startDate, endDate),
    ]);

    return { revenueTrend, serviceVolume, visitStatusBreakdown, paymentMethodBreakdown, hourlyArrivals };
  }

  /**
   * HMO claim value per provider for a date range, and which tests it was. [1.127.0]
   *
   * Returns the providers plus a `totals` row the caller does not have to re-derive, and a
   * `note` naming the one thing a reader can get wrong: `approved` is billable to the insurer,
   * not money the clinic holds. The figure travels with its own caveat because a number this
   * shape WILL be copied into a summary, and the caveat has to survive the copy.
   */
  async getHmoClaims(startDate, endDate) {
    assertValidRange(startDate, endDate);

    const [providers, tests] = await Promise.all([
      reportRepository.getHmoClaimTotals(startDate, endDate),
      reportRepository.getHmoClaimTests(startDate, endDate),
    ]);

    const sum = (key) => providers.reduce((n, p) => n + Number(p[key] || 0), 0);
    const totals = {
      testsClaimed: providers.reduce((n, p) => n + Number(p.tests_claimed || 0), 0),
      visits: providers.reduce((n, p) => n + Number(p.visits || 0), 0),
      approved: Number(sum('approved').toFixed(2)),
      refused: Number(sum('refused').toFixed(2)),
      pending: Number(sum('pending').toFixed(2)),
      collected: Number(sum('collected').toFixed(2)),
    };

    return {
      providers,
      tests,
      totals,
      note: 'Approved is billable to the insurer and is not part of counter takings.',
    };
  }

  async getStaffWorkload(startDate, endDate) {
    assertValidRange(startDate, endDate);

    const [receptionWorkload, diagnosticWorkload] = await Promise.all([
      reportRepository.getReceptionWorkload(startDate, endDate),
      reportRepository.getDiagnosticWorkload(startDate, endDate)
    ]);

    return { receptionWorkload, diagnosticWorkload };
  }

  /**
   * Per-department operating metrics, in one call. [1.22.0]
   *
   * Each role has had a KPI strip counting what is in front of it right now — the cashier's
   * collections today, the receptionist's queue length — and none of them measured how the
   * department is *performing*. There was no answer anywhere to "which service earns the most",
   * "how long does a patient wait to be billed", or "is X-Ray slower this week than last".
   *
   * One endpoint rather than three, because the Admin dashboard needs all of it at once and the
   * per-role screens each take the slice they own. Three endpoints would mean the roll-up firing
   * three requests to build one page, and three chances for the numbers on it to come from
   * different moments.
   *
   * The caller's permissions decide which slices come back. That is not cosmetic: `billing` here
   * is the day's takings, and a diagnostic account holding `results:read` but not `billing:read`
   * should not receive the clinic's revenue merely because it asked for its own turnaround
   * figures. Absent rather than zeroed — a zero would read as "no money taken today".
   */
  async getOperationsReport(startDate, endDate, requestingUser, { withCash = false } = {}) {
    assertValidRange(startDate, endDate);

    const permissions = requestingUser?.permissions || [];
    const isSuperAdmin = (requestingUser?.roles || []).includes('SuperAdmin');
    const may = (permission) => isSuperAdmin || permissions.includes(permission);

    // Holding none of the three is a refusal, not an empty report. This route carries no
    // authorizePermissions of its own precisely because the slices are the gate — so the gate has
    // to be able to say no, or the route would be reachable by any staff account for nothing.
    if (!may('billing:read') && !may('visits:read') && !may('results:read')) {
      const error = new Error('Access forbidden. You hold no permission that this report covers.');
      error.statusCode = 403;
      throw error;
    }

    const report = { startDate, endDate };

    const work = [];
    if (may('billing:read')) {
      work.push(
        Promise.all([
          reportRepository.getBillingTotals(startDate, endDate),
          reportRepository.getSalesByService(startDate, endDate),
          reportRepository.getPaymentMethodBreakdown(startDate, endDate),
        ]).then(([totals, byService, byMethod]) => {
          report.billing = { totals, byService, byMethod };
        })
      );
      // [1.177.0] The drawer over the period: regular days and every irregular one, with the counts
      // a recount replaced. Asked for by the Departments tab and its print and export only: Today
      // reads this report too, and does not need it.
      if (withCash) {
        work.push(cashCountService.periodReport(startDate, endDate).then((cash) => { report.cashCount = cash; }));
      }
    }
    if (may('visits:read')) {
      work.push(
        reportRepository.getReceptionThroughput(startDate, endDate).then((throughput) => {
          report.reception = throughput;
        })
      );
    }
    if (may('results:read')) {
      // Department-scoped for the same reason the patient roster is [1.21.0]: a lab account has
      // no business reading X-Ray's throughput. `null` from departmentsForUser means unrestricted
      // (oversight), and is deliberately not the same as an empty list.
      const departments = departmentsForUser(requestingUser);
      work.push(
        Promise.all([
          reportRepository.getDiagnosticThroughput(startDate, endDate),
          reportRepository.getOutstandingWork(),
        ]).then(([byCategory, outstanding]) => {
          const visible = (rows) =>
            departments === null ? rows : rows.filter((r) => departments.includes(r.category_name));
          report.diagnostics = {
            byCategory: visible(byCategory),
            outstanding: visible(outstanding),
            scope: departments,
          };
        })
      );
    }

    await Promise.all(work);
    return report;
  }

  /**
   * The Departments report printed or exported, in the Activity Log. [1.177.0] With the period and
   * what its cash count said (days short, over, not counted, recounted, and each irregular day), so
   * the record shows who took the report out of the system, when, and what it told them.
   *
   * @param {{startDate: string, endDate: string, how: 'printed'|'exported', format?: string, cashCount?: object|null}} what
   */
  async recordOperationsOutput({ startDate, endDate, how, format = null, cashCount }, requestingUser) {
    assertValidRange(startDate, endDate);
    const permissions = requestingUser?.permissions || [];
    const isSuperAdmin = (requestingUser?.roles || []).includes('SuperAdmin');
    const mayBilling = isSuperAdmin || permissions.includes('billing:read');
    if (!mayBilling && !permissions.includes('visits:read') && !permissions.includes('results:read')) {
      const error = new Error('Access forbidden. You hold no permission that this report covers.');
      error.statusCode = 403;
      throw error;
    }
    const cash = cashCount !== undefined ? cashCount : (mayBilling ? await cashCountService.periodReport(startDate, endDate) : null);
    await auditService.log({
      actorId: requestingUser?.userId,
      action: how === 'printed' ? 'report.printed' : 'report.exported',
      entityType: 'report',
      entityId: null,
      description: `${how === 'printed' ? 'Printed' : `Exported (${String(format).toUpperCase()})`} the Departments report for ${startDate} to ${endDate}. ${describeForLog(cash)}`,
    });
    return { recorded: true };
  }

  /**
   * Turnaround against target, and arrivals by hour. [1.62.0]
   *
   * [1.111.0] The Reports screen's Analytics tab is gone; the Today screen is what reads this now,
   * for its departments' turnaround and the day's arrivals. The previous-period revenue overlay
   * went with the tab, as nothing else drew it.
   *
   * Gated the same way `getOperationsReport` is, and for the same reason: this route carries no
   * `authorizePermissions` of its own, so the SLICES are the gate, and a caller holding neither
   * permission is REFUSED rather than handed an empty object. An empty analytics payload reads as
   * "the clinic did nothing this period", which is a different and much worse statement than
   * "you may not see this".
   *
   * Turnaround is department-scoped for the reason the patient roster is: a lab account has no
   * business reading X-Ray's performance. `departmentsForUser` returning `null` means oversight
   * and is deliberately not the same as an empty list.
   */
  async getAnalytics(startDate, endDate, requestingUser) {
    assertValidRange(startDate, endDate);

    const permissions = requestingUser?.permissions || [];
    const isSuperAdmin = (requestingUser?.roles || []).includes('SuperAdmin');
    const may = (permission) => isSuperAdmin || permissions.includes(permission);

    if (!may('results:read') && !may('visits:read')) {
      const error = new Error('Access forbidden. You hold no permission that this report covers.');
      error.statusCode = 403;
      throw error;
    }

    const report = { startDate, endDate, targets: TURNAROUND_TARGET_MINUTES };
    const work = [];

    if (may('results:read')) {
      const departments = departmentsForUser(requestingUser);
      work.push(
        reportRepository
          .getDepartmentTurnaroundPerformance(startDate, endDate, TURNAROUND_TARGET_MINUTES)
          .then((rows) => {
            report.turnaroundSla =
              departments === null ? rows : rows.filter((r) => departments.includes(r.category_name));
          })
      );
    }

    if (may('visits:read')) {
      work.push(
        reportRepository.getHourlyPatientArrivals(startDate, endDate).then((rows) => {
          report.hourlyArrivals = rows;
        })
      );
    }

    await Promise.all(work);
    return report;
  }

  /**
   * [1.197.0] Tests performed by service and month for a year, one section per department. Built from
   * the clinic's own records only; it is not an official DOH form.
   */
  async getTestsPerformedByMonth(year) {
    const y = Number(year);
    if (!Number.isInteger(y) || y < 2000 || y > 2100) {
      const error = new Error('Choose a year, as four digits.');
      error.statusCode = 400;
      throw error;
    }
    const rows = await reportRepository.findTestsPerformedByMonth(y);
    const byDept = new Map();
    for (const r of rows) {
      if (!byDept.has(r.category)) byDept.set(r.category, new Map());
      const tests = byDept.get(r.category);
      if (!tests.has(r.test)) tests.set(r.test, Array(12).fill(0));
      tests.get(r.test)[r.month - 1] += r.n;
    }
    const departments = [...byDept.entries()].map(([department, tests]) => {
      const list = [...tests.entries()].map(([test, months]) => ({ test, months, total: months.reduce((a, b) => a + b, 0) }))
        .sort((a, b) => a.test.localeCompare(b.test));
      const months = Array.from({ length: 12 }, (_, i) => list.reduce((s, t) => s + t.months[i], 0));
      return { department, tests: list, months, total: months.reduce((a, b) => a + b, 0) };
    }).sort((a, b) => a.department.localeCompare(b.department));
    return {
      year: y,
      departments,
      note: 'Each test counted once, at its first released report (or, for an X-ray exam marked done with no report here, when it was marked done). Built from the clinic\'s own records; not an official DOH form.',
    };
  }

  /** [1.197.0] The licensed staff roster with expiry dates, from Staff Accounts' licences. */
  async getLicenceRoster() {
    const licences = await require('../repositories/staffLicenseRepository').findAll();
    const today = new Date();
    const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    return {
      licences: licences.map((l) => ({
        holder: l.holder_name,
        profession: l.profession,
        licenseNumber: l.license_number,
        expiresOn: l.expires_on,
        signsFor: l.signs_for || [],
        account: l.account_name || null,
        state: l.expires_on < ymd ? 'expired' : 'valid',
      })),
      note: 'From the licences recorded on Staff Accounts, each expiry typed from the card. Not an official DOH form.',
    };
  }
}

module.exports = new ReportService();

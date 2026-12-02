const reportService = require('../services/reportService');
const reportExport = require('../services/export/reportExportFactory');
const reportCsv = require('../utils/reportCsv');
const reportXlsx = require('../utils/reportXlsx');
const logbookService = require('../services/logbookService');

/**
 * Reports, in whichever format the caller asked for. [1.62.0 export, 1.63.0 factory]
 *
 * ── The controller no longer knows about formats ────────────────────────────────────────────
 *
 * Each handler now does exactly what a controller should: read the request, call one service, hand
 * the result to something that shapes a response. The `if (wantsCsv(req))` branch that appeared
 * five times — with the filename, the CSV renderer and the JSON envelope repeated alongside it —
 * is one call to `reportExport.respond`.
 *
 * ── Three properties this preserves, and they are the important part ────────────────────────
 *
 *   1. **The JSON path is untouched.** Anything that is not `format=csv` — a missing parameter, an
 *      empty one, `format=json`, a typo — returns byte-identical responses. Every dashboard and
 *      most of the E2E suite reads these endpoints without a format.
 *
 *   2. **An export can never see figures the JSON could not.** The service runs FIRST and in full;
 *      the serializer is chosen afterwards and never receives `req.user`. So the operations
 *      report's per-slice permission gating applies identically to both formats, and a Laboratory
 *      account's CSV omits Takings rather than zeroing it.
 *
 *   3. **Validation precedes any header.** A bad date range throws inside the service, before
 *      `Content-Disposition` is written — a response that has begun as a file download cannot then
 *      become an error page.
 */
class ReportController {
  /**
   * GET /reports/summary — revenue trend, service volume, visit status, payment-method split.
   *
   * @param {import('express').Request} req  `startDate`, `endDate` (YYYY-MM-DD); optional `format`.
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   * @returns {Promise<void>}
   */
  async getSummary(req, res, next) {
    try {
      const { startDate, endDate } = req.query;
      const report = await reportService.getSummaryReport(startDate, endDate);

      return reportExport.respond(req, res, report, {
        name: 'clinic-summary',
        xlsxName: 'trends-report',
        startDate,
        endDate,
        toCsv: reportCsv.summaryCsv,
        toXlsx: reportXlsx.summaryXlsx,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /reports/hmo-claims — claim value per provider.
   *
   * The response carries its own `note` stating that an approved claim is a receivable and not
   * counter takings, and `reportCsv.hmoClaimsCsv` writes that note into the file's header block:
   * the caveat has to survive being copied out of either format.
   *
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   * @returns {Promise<void>}
   */
  async getHmoClaims(req, res, next) {
    try {
      const { startDate, endDate } = req.query;
      const report = await reportService.getHmoClaims(startDate, endDate);

      return reportExport.respond(req, res, report, {
        name: 'hmo-claims',
        xlsxName: 'hmo-claims-report',
        startDate,
        endDate,
        toCsv: reportCsv.hmoClaimsCsv,
        toXlsx: reportXlsx.hmoClaimsXlsx,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /reports/operations — per-department operating metrics for a date range.
   *
   * Gated on staff membership at the route, but the SLICES it returns are decided inside the
   * service by the caller's own permissions: a diagnostic account gets its turnaround figures and
   * no revenue. `req.user` is passed rather than filtered here so that decision sits next to the
   * queries it governs, and a caller holding none of the covered permissions is refused outright
   * rather than handed an empty object.
   *
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   * @returns {Promise<void>}
   */
  async getOperations(req, res, next) {
    try {
      const { startDate, endDate, format } = req.query;
      // [1.177.0] The cash count section: asked for by the Departments tab, and always in an export.
      const exporting = format === 'csv' || format === 'xlsx';
      const report = await reportService.getOperationsReport(startDate, endDate, req.user, {
        withCash: exporting || req.query.cash === '1',
      });
      // An export leaves the system, so it is recorded, with what its cash count said.
      if (exporting) {
        await reportService.recordOperationsOutput(
          { startDate, endDate, how: 'exported', format, cashCount: report.cashCount ?? null }, req.user
        );
      }

      return reportExport.respond(req, res, report, {
        name: 'operations',
        xlsxName: 'departments-report',
        startDate,
        endDate,
        toCsv: reportCsv.operationsCsv,
        toXlsx: reportXlsx.operationsXlsx,
      });
    } catch (err) {
      next(err);
    }
  }

  /** POST /reports/operations/printed: the Departments report was printed. [1.177.0] Recorded. */
  async recordOperationsPrinted(req, res, next) {
    try {
      const { startDate, endDate } = req.body || {};
      const result = await reportService.recordOperationsOutput({ startDate, endDate, how: 'printed' }, req.user);
      return res.status(201).json({ status: 'success', data: result });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /reports/staff-workload — check-ins per reception staff, reports released per clinician.
   *
   * Note the envelope key: this endpoint answers with `data: { workload }`, not `data: { report }`.
   * That asymmetry predates the export factory, the frontend reads it and the suite asserts it, so
   * it is declared explicitly here rather than quietly normalised.
   *
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   * @returns {Promise<void>}
   */
  async getStaffWorkload(req, res, next) {
    try {
      const { startDate, endDate } = req.query;
      const workload = await reportService.getStaffWorkload(startDate, endDate);

      return reportExport.respond(req, res, workload, {
        name: 'staff-workload',
        xlsxName: 'staff-workload-report',
        startDate,
        endDate,
        key: 'workload',
        toCsv: reportCsv.staffWorkloadCsv,
        toXlsx: reportXlsx.staffWorkloadXlsx,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /reports/analytics — turnaround against target, arrivals by hour, period-over-period revenue.
   *
   * Separate from `/operations` rather than folded into it because the two answer different
   * questions and are read on different screens — and because folding them in would make every
   * existing caller of `/operations` pay for two more aggregate queries it does not render.
   *
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   * @returns {Promise<void>}
   */
  async getAnalytics(req, res, next) {
    try {
      const { startDate, endDate } = req.query;
      const report = await reportService.getAnalytics(startDate, endDate, req.user);

      return reportExport.respond(req, res, report, {
        name: 'clinic-analytics',
        startDate,
        endDate,
        toCsv: reportCsv.analyticsCsv,
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * [1.203.0] GET /reports/logbook?from&to&department&page&limit: one server page, for whoever reads results
   * (their own departments). With `format=xlsx|csv`: every line, Admin and Super Admin, logged.
   */
  async getLogbook(req, res, next) {
    try {
      const { from, to, department = null, page, limit, format } = req.query;
      const exporting = format === 'csv' || format === 'xlsx';
      if (!exporting) {
        const data = await logbookService.page({ from, to, department, page, limit }, req.user);
        return res.status(200).json({ status: 'success', data });
      }
      const report = await logbookService.all({ from, to, department }, req.user);
      // [1.209.0] The foot of the file says who generated it, with a line to sign on.
      report.exportedBy = await logbookService.exporter(req.user);
      report.exportedAt = new Date();
      await logbookService.recordOutput({ from, to, department, how: 'exported', format, lines: report.lines.length }, req.user);
      return reportExport.respond(req, res, report, {
        name: 'logbook', xlsxName: 'logbook', startDate: from, endDate: to,
        toXlsx: reportXlsx.logbookXlsx,
        toCsv: reportCsv.logbookCsv,
      });
    } catch (err) {
      next(err);
    }
  }

  /** [1.203.0] GET /reports/logbook/all?from&to&department: every line, for the printed logbook. Admin, Super Admin. */
  async getLogbookAll(req, res, next) {
    try {
      const { from, to, department = null } = req.query;
      const data = await logbookService.all({ from, to, department }, req.user);
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  /** [1.203.0] GET /reports/logbook/patient/:patientId: one patient's finished visits, the logbook's lines. */
  async getPatientLogbook(req, res, next) {
    try {
      const data = await logbookService.forPatient(parseInt(req.params.patientId, 10), req.user);
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  /** [1.203.0] POST /reports/logbook/printed { from, to, department, patientId, lines }: logged as report.printed. */
  async recordLogbookPrinted(req, res, next) {
    try {
      const { from = null, to = null, department = null, patientId = null, lines = 0 } = req.body || {};
      await logbookService.recordOutput({
        from, to, department, patientId: patientId ? parseInt(patientId, 10) : null, how: 'printed', lines: Number(lines) || 0,
      }, req.user);
      return res.status(200).json({ status: 'success', data: { recorded: true } });
    } catch (err) {
      next(err);
    }
  }

  /** [1.197.0] GET /reports/regulatory/tests?year=YYYY[&format=xlsx]. SuperAdmin. */
  async getRegulatoryTests(req, res, next) {
    try {
      const year = req.query.year || String(new Date().getFullYear());
      const report = await reportService.getTestsPerformedByMonth(year);
      return reportExport.respond(req, res, report, {
        name: 'tests-performed', xlsxName: `tests-performed-${report.year}`,
        startDate: `${report.year}-01-01`, endDate: `${report.year}-12-31`,
        toXlsx: reportXlsx.testsPerformedXlsx,
        toCsv: reportCsv.testsPerformedCsv,
      });
    } catch (err) {
      next(err);
    }
  }

  /** [1.197.0] GET /reports/regulatory/licences[?format=xlsx]. SuperAdmin. */
  async getLicenceRoster(req, res, next) {
    try {
      const report = await reportService.getLicenceRoster();
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return reportExport.respond(req, res, report, {
        name: 'licensed-staff', xlsxName: 'licensed-staff-roster', startDate: today, endDate: today,
        toXlsx: reportXlsx.licenceRosterXlsx,
        toCsv: reportCsv.licenceRosterCsv,
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new ReportController();

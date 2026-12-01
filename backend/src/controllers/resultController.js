const fs = require('fs');
const resultService = require('../services/resultService');
const accountHolderGuard = require('../services/accountHolderGuard');
const patientService = require('../services/patientService');
const auditService = require('../services/auditService');
const logger = require('../config/logger');
const { servesInline } = require('../constants/reportFileTypes');
const overdueResultService = require('../services/overdueResultService');

class ResultController {
  async getOverdue(req, res, next) {
    try {
      return res.status(200).json({ status: 'success', data: { overdue: await overdueResultService.list(req.user) } });
    } catch (err) {
      return next(err);
    }
  }

  async getPending(req, res, next) {
    try {
      const { category } = req.params;
      const pending = await resultService.getPendingByCategory(category, req.user);
      return res.status(200).json({
        status: 'success',
        data: { pending }
      });
    } catch (err) {
      next(err);
    }
  }

  async getReleased(req, res, next) {
    try {
      const { category } = req.params;
      // days/limit/offset are optional; the service clamps them. Defaults to the last 90 days,
      // which is what the screen actually shows — this list used to return every completed test
      // in the clinic's history, findings text included, on every load.
      // `page` opts into server paging [1.128.0]: the answer then carries total and totalPages.
      const { days, limit, offset, delivery, search, page } = req.query;
      const data = await resultService.getReleasedByCategory(category, req.user, {
        days,
        delivery,
        search,
        limit,
        offset,
        page,
      });
      return res.status(200).json({
        status: 'success',
        data
      });
    } catch (err) {
      next(err);
    }
  }

  async updateTestStatus(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({
          status: 'error',
          message: 'Status is required.'
        });
      }

      const updated = await resultService.updateTestStatus(visitTestId, status, req.user);
      return res.status(200).json({
        status: 'success',
        message: `Test status updated to ${status}.`,
        data: { visitTest: updated }
      });
    } catch (err) {
      next(err);
    }
  }

  async uploadResult(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const { findings, remarks, amendmentReason } = req.body;
      const releasedBy = req.user.userId;

      // Typed values are no longer recorded: the report file is the result. [1.109.0] Refused rather
      // than ignored, so a caller still sending them learns they were not stored instead of
      // believing they were.
      if (req.body.measurements !== undefined) {
        const error = new Error('Typed result values are no longer recorded. Attach the report file instead.');
        error.statusCode = 400;
        throw error;
      }

      const result = await resultService.uploadResult({
        visitTestId,
        file: req.file,
        findings,
        remarks,
        releasedBy,
        amendmentReason,
      }, req.user);

      return res.status(201).json({
        status: 'success',
        message: 'Result uploaded successfully.',
        data: { result }
      });
    } catch (err) {
      // multer runs as route middleware, so by the time this handler executes the file is
      // already on disk — including for requests that are about to be refused. Without this,
      // every rejected upload (wrong department, ticket not released yet, a validation failure,
      // a rolled-back transaction) left a PHI-bearing file on the clinic's disk with no database
      // row pointing at it and nothing that would ever delete it. Unlinking here keeps that set
      // empty rather than letting it grow with every mis-click.
      if (req.file?.path) {
        fs.unlink(req.file.path, (unlinkErr) => {
          if (unlinkErr) {
            // Reported, never thrown: failing to tidy up must not replace the real error the
            // caller needs to see.
            logger.warn(`Could not remove orphaned upload ${req.file.path}: ${unlinkErr.message}`);
          }
        });
      }
      next(err);
    }
  }

  async getVersionHistory(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const versions = await resultService.getVersionHistory(visitTestId, req.user);
      return res.status(200).json({ status: 'success', data: { versions } });
    } catch (err) {
      next(err);
    }
  }

  async downloadResultFile(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const { absolutePath, buffer, originalName, mimeType, patientId, testName, patientName } = await resultService.getResultFile(
        visitTestId, req.user, { authorisedOnly: req.query.version === 'authorised' }
      );

      // Downloading the report itself is the most concrete PHI access there is — the file leaves
      // the building. Logged before the stream starts, so a failed send still leaves a record of
      // the attempt. Client self-access is not logged (see patientController).
      if (!req.user.roles.includes('Client')) {
        await auditService.logPhiRead({
          actorId: req.user.userId,
          patientId,
          resource: 'result_file',
          // "Opened": this fetch is what viewing does. Printing and saving the copy are logged
          // separately, by recordReportCopy. [1.108.0]
          description: `Opened the ${testName} report of ${patientName} (PT-${patientId})`,
        });
      }

      // PDFs and images open in the browser; Word, Excel and CSV reports are sent as downloads,
      // because no browser renders them and a CSV shown inline is a page of raw text. [1.96.0]
      const disposition = servesInline(mimeType) ? 'inline' : 'attachment';
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `${disposition}; filename="${originalName.replace(/"/g, '')}"`);
      // A patient's digital copy is made in memory [1.114.0]; staff are sent the stored original.
      if (buffer) return res.send(buffer);
      return res.sendFile(absolutePath);
    } catch (err) {
      next(err);
    }
  }

  async withdrawResult(req, res, next) {
    try {
      const data = await resultService.withdrawResult({ visitTestId: req.params.visitTestId, reason: req.body?.reason }, req.user);
      return res.status(200).json({ status: 'success', message: 'Report withdrawn. The patient can no longer read it, and it is back on the worklist.', data });
    } catch (err) {
      next(err);
    }
  }

  async releaseResult(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const releasedBy = req.user.userId;

      const result = await resultService.releaseResult({ visitTestId, releasedBy }, req.user);

      // [1.113.0] Releasing no longer emails; the patient reads it in the portal, and staff send it
      // by email only when asked (POST /results/:visitTestId/email).
      return res.status(200).json({
        status: 'success',
        message: "Result released. It is in the patient's portal; it has not been emailed.",
        data: { result }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Email a released report to the patient, when somebody chooses to. [1.59.0] [1.113.0]
   *
   * Separate from release on purpose: releasing is a clinical authorisation that happens once, and
   * sending is the patient's choice, made any number of times — never a reason to re-authorise.
   */
  /** [1.202.0] POST /results/:visitTestId/collected { byPatient, name, receiptShown } */
  async recordCollection(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const { byPatient, name, receiptShown } = req.body || {};
      const result = await resultService.recordCollection({ visitTestId, byPatient, name, receiptShown }, req.user);
      return res.status(200).json({
        status: 'success',
        message: `Recorded: collected by ${result.collected_by_patient ? 'the patient' : result.collected_by_name}.`,
        data: { result },
      });
    } catch (err) {
      next(err);
    }
  }

  /** [1.204.0] PUT /results/:visitTestId/collected { byPatient, name, receiptShown, reason, was } */
  async correctCollection(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const { byPatient, name, receiptShown, reason, was } = req.body || {};
      const result = await resultService.correctCollection({ visitTestId, byPatient, name, receiptShown, reason, was }, req.user);
      return res.status(200).json({
        status: 'success',
        message: `Corrected: collected by ${result.collected_by_patient ? 'the patient' : result.collected_by_name}. The earlier entry is in the Activity Log.`,
        data: { result },
      });
    } catch (err) {
      next(err);
    }
  }

  async emailResult(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const sent = await resultService.emailResult({ visitTestId }, req.user);

      return res.status(200).json({
        status: 'success',
        // Names the address. A patient who has changed their email needs whoever is on the phone
        // to be able to say where it actually went.
        message: `Report sent to ${sent.emailedTo}.`,
        data: { delivery: sent },
      });
    } catch (err) {
      next(err);
    }
  }

  async getResult(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const result = await resultService.getResultByVisitTestId(visitTestId, req.user);
      return res.status(200).json({
        status: 'success',
        data: { result: result || null }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /results/:visitTestId/copies — a report was printed or saved. [1.108.0]
   * See resultService.describeReportCopy for why the browser has to say so.
   */
  async recordReportCopy(req, res, next) {
    try {
      const { visitTestId } = req.params;
      const kind = req.body?.kind;
      const { patientId, testName, patientName } = await resultService.describeReportCopy(visitTestId, kind, req.user);
      await auditService.logPhiRead({
        actorId: req.user.userId,
        patientId,
        resource: kind === 'print' ? 'result_print' : 'result_download',
        description: `${kind === 'print' ? 'Printed' : 'Downloaded'} the ${testName} report of ${patientName} (PT-${patientId})`,
      });
      return res.status(204).end();
    } catch (err) {
      next(err);
    }
  }

  async getPatientHistory(req, res, next) {
    try {
      const { patientId } = req.params;

      // Security Check: If client, verify patient belongs to them.
      //
      // The 404 that getPatientById throws for an unknown id is converted to the same 403 a
      // Client gets for somebody else's record. Otherwise the pair is an existence oracle: walk
      // the id space, count the 403s, and you know how many patients the clinic has and which
      // ids are real. Staff still get a genuine 404 — they are entitled to know. [1.29.0]
      if (req.user.roles.includes('Client')) {
        const forbidden = {
          status: 'error',
          message: 'Access forbidden. This patient record does not belong to your account.'
        };
        let patient;
        try {
          patient = await patientService.getPatientById(patientId);
        } catch (err) {
          if (err?.statusCode === 404) return res.status(403).json(forbidden);
          throw err;
        }
        if (patient.user_id !== req.user.userId) {
          return res.status(403).json(forbidden);
        }
        // [1.187.0] From their 18th birthday an adult's results are not the account's to read.
        await accountHolderGuard.assertMayActFor(patient, req.user);
      }

      // requestingUser drives the department scoping in the service — a diagnostic role sees only
      // its own categories here, matching every other result route. `released=true` is Patient
      // Records asking for the final record only. [1.108.0]
      const releasedOnly = req.query.released === 'true';
      const results = await resultService.getPatientHistory(patientId, req.user, { releasedOnly });

      // Clinical findings are the most sensitive thing this system holds, so a staff member
      // pulling one patient's whole diagnostic history is exactly the access a breach
      // investigation asks about. Client self-access is not logged — see patientController.
      if (!req.user.roles.includes('Client')) {
        await auditService.logPhiRead({
          actorId: req.user.userId,
          patientId,
          resource: 'result_history',
          description: releasedOnly
            ? `Opened the records of patient PT-${patientId} (${results.length} released result(s))`
            : `Viewed the diagnostic history of patient PT-${patientId} (${results.length} result(s))`,
        });
      }
      return res.status(200).json({
        status: 'success',
        data: { results }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new ResultController();

const visitService = require('../services/visitService');
const patientService = require('../services/patientService');
const accountHolderGuard = require('../services/accountHolderGuard');

class VisitController {
  async registerVisit(req, res, next) {
    try {
      const {
        patientId, patient, confirmNewPatient, visitType, notes, referringPhysician, referringPhysicianPrc,
        testIds, packageIds, confirmRepeatTests, sexLimitReason,
      } = req.body;
      const createdBy = req.user.userId;

      // A visit is for a patient on file (`patientId`) or a new record registered with it
      // (`patient`) [1.129.0], and carries its tests from the start.
      if ((!patientId && !patient) || !visitType) {
        return res.status(400).json({
          status: 'error',
          message: 'A patient and a visit type are required.'
        });
      }

      const visit = await visitService.registerVisit({
        patientId,
        patient,
        confirmNewPatient: confirmNewPatient === true || confirmNewPatient === 'true',
        visitType,
        notes,
        createdBy,
        // Optional here; visitService decides whether this patient's type makes it mandatory.
        referringPhysician,
        referringPhysicianPrc,
        testIds,
        packageIds,
        confirmRepeatTests: confirmRepeatTests === true,
        sexLimitReason,
        // [1.194.0] The desk records a female patient as pregnant (a priority) when registering.
        pregnant: req.body.pregnant === true || req.body.pregnant === 'true',
        requestingUser: req.user,
      });

      return res.status(201).json({
        status: 'success',
        message: `Visit registered. Queue number: ${visit.queue_number}`,
        data: { visit }
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /visits/queue-status — how busy the clinic is, for the public site. [1.63.0]
   *
   * Unauthenticated by design and aggregate-only: two counts and an estimate, with nothing that
   * identifies a patient. See visitService.getPublicQueueStatus for why that is publishable and
   * where the line is.
   *
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   * @returns {Promise<void>}
   */
  async getPublicQueueStatus(req, res, next) {
    try {
      const status = await visitService.getPublicQueueStatus();
      return res.status(200).json({ status: 'success', data: { queue: status } });
    } catch (err) {
      next(err);
    }
  }

  /** GET /visits/carried-over: earlier days' visits still with a department. [1.130.0] */
  async getCarriedOver(req, res, next) {
    try {
      const { visits, missedBookings } = await visitService.getCarriedOver();
      return res.status(200).json({ status: 'success', data: { visits, missedBookings } });
    } catch (err) {
      next(err);
    }
  }

  async getActiveVisits(req, res, next) {
    try {
      const { search, status, page, limit } = req.query;
      const data = await visitService.getActiveVisits({ search, status, page, limit });
      return res.status(200).json({
        status: 'success',
        data
      });
    } catch (err) {
      next(err);
    }
  }

  async getVisitsByDateRange(req, res, next) {
    try {
      const { startDate, endDate, search, visitType, status, page, limit } = req.query;
      const result = await visitService.getVisitHistoryByDateRange({
        startDate, endDate, search, visitType, status, page, limit,
      });
      return res.status(200).json({
        status: 'success',
        // `visits` stays the key it always was so nothing that reads it has to change; the paging
        // fields ride alongside and are simply absent when the caller did not ask for a page.
        data: {
          visits: result.visits,
          total: result.total,
          ...(result.page ? { page: result.page, limit: result.limit, totalPages: result.totalPages } : {}),
        }
      });
    } catch (err) {
      next(err);
    }
  }

  async getVisitById(req, res, next) {
    try {
      const { id } = req.params;
      const visit = await visitService.getVisitById(id);
      return res.status(200).json({
        status: 'success',
        data: { visit }
      });
    } catch (err) {
      next(err);
    }
  }

  // [1.146.0] The photo of a Senior Citizen / PWD ID declared with a booking.
  async downloadDiscountId(req, res, next) {
    try {
      const { absolutePath, mimeType } = await visitService.getDiscountIdFile(Number(req.params.id), req.user);
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', 'inline; filename="discount-id"');
      return res.sendFile(absolutePath);
    } catch (err) {
      next(err);
    }
  }

  // [1.106.0] The doctor's signed request, served the way an HMO card is.
  async downloadDoctorRequest(req, res, next) {
    try {
      const { absolutePath, originalName, mimeType } = await visitService.getDoctorRequestFile(
        Number(req.params.id),
        req.user
      );
      res.setHeader('Content-Type', mimeType);
      res.setHeader('Content-Disposition', `inline; filename="${originalName.replace(/"/g, '')}"`);
      return res.sendFile(absolutePath);
    } catch (err) {
      next(err);
    }
  }

  /** [1.194.0] PUT /visits/:id/pregnant { pregnant }: the desk records it (female patients only). */
  async recordPregnant(req, res, next) {
    try {
      const pregnant = req.body?.pregnant === true || req.body?.pregnant === 'true';
      const visit = await visitService.recordPregnant(parseInt(req.params.id, 10), pregnant, req.user);
      return res.status(200).json({ status: 'success', message: pregnant ? 'Recorded as pregnant: a priority in the queue.' : 'No longer recorded as pregnant.', data: { visit } });
    } catch (err) {
      next(err);
    }
  }

  /**
   * [1.202.0] PUT /visits/:id/asap { reason }: the desk marks the visit ASAP (a reason of at least 10
   * characters). DELETE /visits/:id/asap { reason }: takes it off, with a reason. Both logged.
   */
  async setAsap(req, res, next) {
    try {
      const asap = req.method !== 'DELETE';
      const visit = await visitService.setAsap(parseInt(req.params.id, 10), { asap, reason: req.body?.reason }, req.user);
      return res.status(200).json({
        status: 'success',
        message: asap ? 'Marked ASAP: a priority in the queue.' : 'ASAP taken off.',
        data: { visit },
      });
    } catch (err) {
      next(err);
    }
  }

  /** [1.202.0] GET /visits/asap-today: how many visits were marked ASAP today, and the latest few. */
  async getAsapToday(req, res, next) {
    try {
      const data = await visitService.getAsapToday();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  async updateStatus(req, res, next) {
    try {
      const { id } = req.params;
      const { status } = req.body;

      if (!status) {
        return res.status(400).json({
          status: 'error',
          message: 'Status is required.'
        });
      }

      const visit = await visitService.updateStatus(id, status, req.user);
      return res.status(200).json({
        status: 'success',
        message: `Visit status updated to ${status}.`,
        data: { visit }
      });
    } catch (err) {
      next(err);
    }
  }

  async getVisitHistory(req, res, next) {
    try {
      const { patientId } = req.params;

      // Security Check: If client, verify patient belongs to them. An unknown id answers the same
      // 403 as somebody else's [1.136.0], so a patient cannot count which ids are real.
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
        if (patient.user_id !== req.user.userId) return res.status(403).json(forbidden);
        await accountHolderGuard.assertMayActFor(patient, req.user); // [1.187.0]
      }

      const visits = await visitService.getVisitHistory(patientId, req.user);
      return res.status(200).json({
        status: 'success',
        data: { visits }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new VisitController();

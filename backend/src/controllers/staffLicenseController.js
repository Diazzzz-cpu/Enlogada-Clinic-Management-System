const staffLicenseService = require('../services/staffLicenseService');

/** PRC licences. [1.184.0] Managed on Staff Accounts; read before a release. */
class StaffLicenseController {
  async list(req, res, next) {
    try {
      return res.status(200).json({ status: 'success', data: await staffLicenseService.list() });
    } catch (err) {
      next(err);
    }
  }

  async create(req, res, next) {
    try {
      const license = await staffLicenseService.save(null, req.body, req.user);
      return res.status(201).json({ status: 'success', message: `${license.holderName}'s licence is recorded.`, data: { license } });
    } catch (err) {
      next(err);
    }
  }

  async update(req, res, next) {
    try {
      const license = await staffLicenseService.save(req.params.id, req.body, req.user);
      return res.status(200).json({ status: 'success', message: `${license.holderName}'s licence is updated.`, data: { license } });
    } catch (err) {
      next(err);
    }
  }

  async remove(req, res, next) {
    try {
      const removed = await staffLicenseService.remove(req.params.id, req.user);
      return res.status(200).json({ status: 'success', message: `${removed.holder_name}'s licence is removed.` });
    } catch (err) {
      next(err);
    }
  }

  async forRelease(req, res, next) {
    try {
      return res.status(200).json({ status: 'success', data: await staffLicenseService.forRelease(req.params.category, req.user) });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new StaffLicenseController();

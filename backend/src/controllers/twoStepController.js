const twoStepService = require('../services/twoStepService');

/**
 * Two-step sign-in, as staff manage it. [1.198.0] Resetting a lost phone (an Admin for a front-line
 * account, a different Super Admin for an Admin or a Super Admin), and the per-role switch (Super
 * Admin only). Every change is logged by the service.
 */
class TwoStepController {
  async reset(req, res, next) {
    try {
      const result = await twoStepService.resetFor(req.params.id, req.user);
      return res.status(200).json({
        status: 'success',
        message: `Two-step sign-in was reset for ${result.email}. They set it up again at their next sign-in.`,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  async listRoles(req, res, next) {
    try {
      return res.status(200).json({ status: 'success', data: { roles: await twoStepService.listRoles() } });
    } catch (err) {
      next(err);
    }
  }

  async setRole(req, res, next) {
    try {
      const roles = await twoStepService.setRoleRequired(req.params.role, req.body?.required, req.user);
      return res.status(200).json({ status: 'success', data: { roles } });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new TwoStepController();

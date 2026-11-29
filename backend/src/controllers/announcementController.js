const announcementService = require('../services/announcementService');

/** Announcements on the public home page. [1.176.0] */
class AnnouncementController {
  /** What the home page shows now. Public. */
  async getShowing(req, res, next) {
    try {
      const announcements = await announcementService.showing();
      return res.status(200).json({ status: 'success', data: { announcements } });
    } catch (err) {
      next(err);
    }
  }

  async list(req, res, next) {
    try {
      const data = await announcementService.listForManagement();
      return res.status(200).json({ status: 'success', data });
    } catch (err) {
      next(err);
    }
  }

  async create(req, res, next) {
    try {
      const { message, days, startsAt } = req.body || {};
      const announcement = await announcementService.create({ message, days, startsAt }, req.user);
      return res.status(201).json({
        status: 'success',
        message: announcement.status === 'showing' ? 'Announcement posted. It is on the home page now.' : 'Announcement scheduled.',
        data: { announcement },
      });
    } catch (err) {
      next(err);
    }
  }

  async update(req, res, next) {
    try {
      const { message, days, startsAt } = req.body || {};
      const announcement = await announcementService.update(Number(req.params.id), { message, days, startsAt }, req.user);
      return res.status(200).json({ status: 'success', message: 'Announcement updated.', data: { announcement } });
    } catch (err) {
      next(err);
    }
  }

  async endNow(req, res, next) {
    try {
      const announcement = await announcementService.endNow(Number(req.params.id), req.user);
      return res.status(200).json({ status: 'success', message: 'Announcement taken off the home page.', data: { announcement } });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new AnnouncementController();

const db = require('../config/database');
const announcementRepository = require('../repositories/announcementRepository');
const auditService = require('./auditService');
const { normaliseAnnouncement, statusOf } = require('../utils/announcementWindow');
const { NotFoundError, ConflictError } = require('../errors');

/**
 * Announcements on the public home page. [1.176.0]
 *
 * An Admin or SuperAdmin posts a message and how many days it lasts, from now or a later moment; the
 * home page shows it at the top of its hero until then, and it goes by itself. It can be edited
 * until it has ended, and ended early. Each of those is in the Activity Log, with the words: this is
 * the clinic speaking to the public, and "who put that on the website, and when" gets asked.
 */
const when = (d) => new Date(d).toLocaleString('en-PH', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const quote = (message) => (message.length > 160 ? `"${message.slice(0, 157)}…"` : `"${message}"`);
const withStatus = (row, now) => ({ ...row, status: statusOf(row, now) });

class AnnouncementService {
  /** What the home page shows now. Public: no sign-in, no names. */
  async showing() {
    return announcementRepository.findShowing();
  }

  async listForManagement() {
    const now = new Date();
    const { current, ended } = await announcementRepository.findForManagement();
    return { current: current.map((r) => withStatus(r, now)), ended: ended.map((r) => withStatus(r, now)) };
  }

  async create(input, actor) {
    const a = normaliseAnnouncement(input, new Date());
    const created = await db.withTransaction(async () => {
      const row = await announcementRepository.create({ ...a, createdBy: actor?.userId });
      await auditService.log({
        actorId: actor?.userId,
        action: 'announcement.posted',
        entityType: 'announcement',
        entityId: row.id,
        description: `Posted an announcement for the home page, ${when(row.starts_at)} to ${when(row.ends_at)} (${a.days} day${a.days === 1 ? '' : 's'}): ${quote(row.message)}`,
      });
      return row;
    });
    return withStatus(created, new Date());
  }

  /** Changes the words or the window of one that has not ended. Its days count from its (new) start. */
  async update(id, input, actor) {
    const updated = await db.withTransaction(async () => {
      const before = await announcementRepository.lockById(id);
      if (!before) throw new NotFoundError('Announcement not found.');
      const now = new Date();
      if (statusOf(before, now) === 'ended') throw new ConflictError('This announcement has ended, so it can no longer change. Post a new one.');
      const a = normaliseAnnouncement(input, now);
      // One already showing keeps its own start unless a new one is given; its days count from there.
      const start = statusOf(before, now) === 'showing' && !input.startsAt ? new Date(before.starts_at) : a.startsAt;
      const end = new Date(start.getTime() + a.days * 24 * 60 * 60 * 1000);
      if (end.getTime() <= now.getTime()) {
        throw new ConflictError('With that many days it would already have ended. Give it more days, or end it now.');
      }
      const row = await announcementRepository.update(id, { message: a.message, startsAt: start, endsAt: end });
      await auditService.log({
        actorId: actor?.userId,
        action: 'announcement.edited',
        entityType: 'announcement',
        entityId: row.id,
        description: `Edited an announcement, now ${when(row.starts_at)} to ${when(row.ends_at)}: ${quote(row.message)}`
          + (before.message !== row.message ? ` (was ${quote(before.message)})` : ''),
      });
      return row;
    });
    return withStatus(updated, new Date());
  }

  async endNow(id, actor) {
    const ended = await db.withTransaction(async () => {
      const before = await announcementRepository.lockById(id);
      if (!before) throw new NotFoundError('Announcement not found.');
      const row = await announcementRepository.endNow(id, actor?.userId);
      if (!row) throw new ConflictError('This announcement has already ended.');
      await auditService.log({
        actorId: actor?.userId,
        action: 'announcement.ended',
        entityType: 'announcement',
        entityId: row.id,
        description: `Took an announcement off the home page early (it was to run until ${when(before.ends_at)}): ${quote(row.message)}`,
      });
      return row;
    });
    return withStatus(ended, new Date());
  }
}

module.exports = new AnnouncementService();

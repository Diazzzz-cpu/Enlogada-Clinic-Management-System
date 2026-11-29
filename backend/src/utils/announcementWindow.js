/**
 * What an announcement may say, and when it shows. [1.176.0] Pure, so the rules are unit-tested;
 * `now` is passed in for the same reason.
 *
 * An Admin or SuperAdmin posts a message for the public home page and says how long it lasts, in
 * days, from now or from a later moment: "The clinic will be offline from December 25th to January
 * 1st…", lasting 13 days, is on the home page for 13 days and then gone, by itself.
 */
const { ValidationError } = require('../errors');

const MESSAGE_MAX = 500;
const MAX_DAYS = 365;
/** How far ahead a start may be: a year, the same horizon as a booking. */
const MAX_START_AHEAD_DAYS = 365;
/** A start "now" typed a little in the past (the form open for a minute) is still now. */
const PAST_GRACE_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 'YYYY-MM-DDTHH:mm' (a datetime-local field, clinic time) as a Date, or null if it is not one. */
function parseLocal(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((part) => Number(part || 0));
  const date = new Date(y, mo - 1, d, h, mi, s);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? date : null;
}

/**
 * Checks and tidies an announcement as posted or edited.
 *
 * @param {{message: string, days: number|string, startsAt?: string|null}} input  `startsAt` blank
 *   or omitted means now.
 * @param {Date} now
 * @returns {{message: string, days: number, startsAt: Date, endsAt: Date}}
 */
function normaliseAnnouncement({ message, days, startsAt = null }, now) {
  const text = String(message ?? '').replace(/\r\n/g, '\n').trim();
  if (!text) throw new ValidationError('Write the announcement.');
  if (text.length > MESSAGE_MAX) throw new ValidationError(`An announcement is at most ${MESSAGE_MAX} characters.`);

  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS) {
    throw new ValidationError(`Say how many days it lasts: a whole number from 1 to ${MAX_DAYS}.`);
  }

  let start = now;
  if (startsAt !== null && startsAt !== undefined && String(startsAt).trim() !== '') {
    start = parseLocal(startsAt);
    if (!start) throw new ValidationError('The start is not a real date and time.');
    if (start.getTime() < now.getTime() - PAST_GRACE_MS) {
      throw new ValidationError('The start has already passed. Choose "Now", or a later date and time.');
    }
    if (start.getTime() > now.getTime() + MAX_START_AHEAD_DAYS * DAY_MS) {
      throw new ValidationError('An announcement can start at most a year ahead.');
    }
    if (start.getTime() < now.getTime()) start = now;
  }
  return { message: text, days: n, startsAt: start, endsAt: new Date(start.getTime() + n * DAY_MS) };
}

/** 'scheduled', 'showing' or 'ended', for one announcement at `now`. */
function statusOf({ starts_at: startsAt, ends_at: endsAt }, now) {
  if (new Date(endsAt).getTime() <= now.getTime()) return 'ended';
  if (new Date(startsAt).getTime() > now.getTime()) return 'scheduled';
  return 'showing';
}

module.exports = { normaliseAnnouncement, statusOf, parseLocal, MESSAGE_MAX, MAX_DAYS };

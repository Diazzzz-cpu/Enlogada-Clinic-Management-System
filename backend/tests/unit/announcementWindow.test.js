const test = require('node:test');
const assert = require('node:assert/strict');
const { normaliseAnnouncement, statusOf, MESSAGE_MAX } = require('../../src/utils/announcementWindow');

/* [1.176.0] What an announcement may say, and when it shows. */
const NOW = new Date(2026, 11, 12, 9, 0, 0); // Dec 12, 2026, 9:00 AM, clinic time
const HOLIDAY = 'The clinic will be offline from December 25th to January 1st to celebrate the holidays. Thank you for your patience. Happy holidays';

test('posted now for 13 days: shown from now, gone 13 days later by itself', () => {
  const a = normaliseAnnouncement({ message: HOLIDAY, days: 13 }, NOW);
  assert.equal(a.startsAt.getTime(), NOW.getTime());
  assert.equal(a.endsAt.getTime(), new Date(2026, 11, 25, 9, 0, 0).getTime());
  assert.equal(statusOf({ starts_at: a.startsAt, ends_at: a.endsAt }, new Date(2026, 11, 24, 23, 59)), 'showing');
  assert.equal(statusOf({ starts_at: a.startsAt, ends_at: a.endsAt }, new Date(2026, 11, 25, 9, 0)), 'ended');
});

test('a later start is scheduled until it comes', () => {
  const a = normaliseAnnouncement({ message: HOLIDAY, days: 8, startsAt: '2026-12-25T00:00' }, NOW);
  assert.equal(a.endsAt.getTime(), new Date(2027, 0, 2, 0, 0).getTime());
  assert.equal(statusOf({ starts_at: a.startsAt, ends_at: a.endsAt }, NOW), 'scheduled');
});

test('the message is required, tidied, and at most 500 characters', () => {
  assert.equal(normaliseAnnouncement({ message: '  Closed Monday.  ', days: 1 }, NOW).message, 'Closed Monday.');
  for (const message of ['', '   ', null, 'x'.repeat(MESSAGE_MAX + 1)]) {
    assert.throws(() => normaliseAnnouncement({ message, days: 1 }, NOW), { statusCode: 400 }, String(message).slice(0, 10));
  }
});

test('days is a whole number from 1 to 365', () => {
  for (const days of [0, -1, 1.5, 366, 'abc', null]) {
    assert.throws(() => normaliseAnnouncement({ message: 'x', days }, NOW), { statusCode: 400 }, String(days));
  }
  assert.equal(normaliseAnnouncement({ message: 'x', days: '13' }, NOW).days, 13);
});

test('a start in the past, more than a year ahead, or not a date is refused; a minute ago is now', () => {
  for (const startsAt of ['2026-12-11T09:00', '2028-01-01T00:00', '2026-02-30T09:00', 'tomorrow']) {
    assert.throws(() => normaliseAnnouncement({ message: 'x', days: 1, startsAt }, NOW), { statusCode: 400 }, startsAt);
  }
  const justNow = normaliseAnnouncement({ message: 'x', days: 1, startsAt: '2026-12-12T08:59' }, NOW);
  assert.equal(justNow.startsAt.getTime(), NOW.getTime());
});

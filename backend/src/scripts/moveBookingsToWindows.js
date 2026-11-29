/**
 * [1.192.0] Moves every booking from today on that was made at an exact time onto the start of its
 * arrival window (answer 6), leaving its held_until and every deadline as they were. Dry run by
 * default: it counts them and lists each move.
 *
 *   node src/scripts/moveBookingsToWindows.js             # dry run: how many, and where each goes
 *   node src/scripts/moveBookingsToWindows.js --confirm   # moves them; one Activity Log line each
 *   node src/scripts/moveBookingsToWindows.js --rollback  # puts each back at the time it was booked for
 *
 * Which window: the one holding the booked time; a time in the lunch gap goes to the next window, a
 * time after the last window to the last one (utils/arrivalWindows.js windowFor). A booking on a day the
 * clinic now has closed is left where it is and listed. So is one whose patient already has a booking
 * in that window: two would become one booking in practice, and that is the desk's call, not a script's.
 * Each move writes `appointment.moved_to_window` to the Activity Log with the old time, which is what
 * --rollback reads. Refuses NODE_ENV=production without --confirm-production.
 */

require('dotenv').config();
const db = require('../config/database');
const arrivalWindowRepository = require('../repositories/arrivalWindowRepository');
const arrivalWindowService = require('../services/arrivalWindowService');
const auditService = require('../services/auditService');
const { resolveDay } = require('../services/appointmentService');
const { windowFor, minuteOf, hhmm } = require('../utils/arrivalWindows');

const ACTOR = 'System (arrival windows)';

async function plan() {
  const bookings = await arrivalWindowRepository.findUpcomingBookings();
  const days = new Map();
  const moves = [];
  const left = [];
  const already = new Set();
  for (const b of bookings) {
    if (!days.has(b.date)) days.set(b.date, (await arrivalWindowService.windowsFor(await resolveDay(b.date))).windows);
    const windows = days.get(b.date);
    if (!windows.length) { left.push({ ...b, why: 'the clinic is closed that day' }); continue; }
    const target = windowFor(windows, minuteOf(b.time));
    const to = hhmm(target.start);
    const key = `${b.patient_id}|${b.date}|${to}`;
    if (to === b.time) { already.add(key); continue; }
    if (already.has(key)) { left.push({ ...b, to, why: 'the patient already has a booking in that window' }); continue; }
    already.add(key);
    moves.push({ ...b, to });
  }
  return { total: bookings.length, moves, left };
}

(async () => {
  try {
    if (process.env.NODE_ENV === 'production' && !process.argv.includes('--confirm-production')) {
      throw new Error('NODE_ENV=production: add --confirm-production as well, after reading the dry run.');
    }

    if (process.argv.includes('--rollback')) {
      const records = await arrivalWindowRepository.findMoveRecords();
      let restored = 0;
      await db.withTransaction(async () => {
        for (const r of records) {
          const from = /from (\d{2}:\d{2}) to/.exec(r.description || '');
          if (!from || !r.entity_id) continue;
          if (await arrivalWindowRepository.moveToWindowStart(r.entity_id, from[1])) restored += 1;
        }
        if (restored) {
          await auditService.log({
            actorName: ACTOR, action: 'appointment.window_move_rolled_back', entityType: 'appointment', entityId: null,
            description: `Put ${restored} booking(s) back at the time each was made for`,
          });
        }
      });
      console.log(`\n  Rolled back: ${restored} booking(s) back at their booked time.\n`);
      process.exit(0);
    }

    const confirm = process.argv.includes('--confirm');
    const { total, moves, left } = await plan();
    console.log(`\n  Arrival windows, ${confirm ? 'APPLIED' : 'DRY RUN (pass --confirm to apply)'}`);
    console.log(`  Bookings from today on: ${total}. To move onto their window's start: ${moves.length}. Left as they are: ${left.length}.`);
    for (const m of moves) console.log(`    ${m.appointment_reference}  ${m.date}  ${m.time} -> ${m.to}`);
    for (const l of left) console.log(`    LEFT ${l.appointment_reference}  ${l.date}  ${l.time}${l.to ? ` (window ${l.to})` : ''}: ${l.why}`);
    if (confirm && moves.length) {
      await db.withTransaction(async () => {
        for (const m of moves) {
          await arrivalWindowRepository.moveToWindowStart(m.id, m.to);
          await auditService.log({
            actorName: ACTOR, action: 'appointment.moved_to_window', entityType: 'appointment', entityId: Number(m.id),
            description: `${m.appointment_reference} on ${m.date}: from ${m.time} to ${m.to}, the start of its arrival window. Its time to pay and deadlines are unchanged.`,
          });
        }
      });
      console.log(`  Moved ${moves.length}.`);
    }
    console.log('');
    process.exit(0);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
})();

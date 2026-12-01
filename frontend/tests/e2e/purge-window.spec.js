// @ts-check
import { test, expect, request } from 'playwright/test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loginAs } from './helpers/ticketRelease.js';
import { selfPayProfile, patientTypeId } from './helpers/patients.js';
import { appointmentForm, bookableTestId, dayWithNoBooking, removeUnpaid } from './helpers/booking.js';
import { fixturePerson } from './helpers/people.js';
import { signInApi } from './helpers/twoStep.js';
import { COMPLETE_MARK, stillPending } from './purgeOutcome.js';
import { retryPending, writePending } from './globalTeardown.js';

/**
 * A run's window is cleaned even when that run's own purge did not finish. [1.204.0]
 *
 * One batch of reruns left three unpaid, HMO-held bookings on the SEEDED patient, two walk-ins with no
 * fixture number and its whole Activity Log: its purge stopped after its first line, the teardown read
 * that line as success, and the next run's window began later. Everything else that run made had
 * another handle (a test email, the fixture number) and went with the next run; these had only the
 * window. The teardown now keeps an unfinished window and cleans it next time with `--until`, which
 * bounds the purge to that window and nothing outside it. This spec makes exactly such rows, records
 * their window as owed (as the teardown does when a purge does not finish), and cleans it with the
 * teardown's own retryPending / writePending, on a file of its own rather than the real one.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();

/** The purge, as the teardown runs it. */
function purge(args) {
  const r = spawnSync(process.execPath, [path.join('src', 'scripts', 'purgeE2eData.js'), ...args], {
    cwd: path.resolve(process.cwd(), '..', 'backend'), encoding: 'utf8',
  });
  return { status: r.status, output: `${r.stdout || ''}${r.stderr || ''}` };
}

let ctx;
let client;
let desk;
let patientId;
let providerId;

test.beforeAll(async () => {
  ctx = await request.newContext();
  client = await loginAs(ctx, API, { email: 'client@enlogada.com', password: 'Password123!' });
  desk = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'receptionist@enlogada.com', password: 'Password123!' } })).json()).data.token;
  patientId = selfPayProfile((await (await ctx.get(`${API}/patients/my-profiles`, { headers: auth(client) })).json()).data.patients).id;
  providerId = (await (await ctx.get(`${API}/hmo/providers`, { headers: auth(client) })).json()).data.providers[0].id;
});
test.afterAll(async () => { await ctx.dispose(); });

async function book({ date, hmo }) {
  const testId = await bookableTestId(ctx);
  const slots = (await (await ctx.get(`${API}/appointments/availability?date=${date}&testIds=${testId}`, { headers: auth(client) })).json()).data.slots;
  const slot = slots.find((s) => s.available);
  expect(slot, `a window free on ${date}`).toBeTruthy();
  const res = await ctx.post(`${API}/appointments`, {
    headers: auth(client),
    multipart: appointmentForm(
      { patientId, scheduledDate: date, scheduledTime: slot.time, testIds: [testId], ...(hmo ? { hmo: { providerId, approvalCode: 'LOA-E2E' } } : {}) },
      { hmoCard: hmo }
    ),
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).data.appointment;
}

async function bookingExists(reference) {
  const list = (await (await ctx.get(`${API}/appointments/my-bookings`, { headers: auth(client) })).json()).data.bookings;
  return list.some((b) => b.appointment_reference === reference);
}

test("a past run's window is purged, the seeded patient's HMO-held booking included, and nothing outside it", async () => {
  // Made BEFORE the window: it must survive the window's purge.
  const before = await book({ date: await dayWithNoBooking(ctx, client, 240), hmo: false });
  await pause(1100);

  const since = now();
  await pause(1100);
  // Inside the window: what only the window can find.
  const held = await book({ date: await dayWithNoBooking(ctx, client, 290), hmo: true });
  expect(held.held_until, 'an HMO booking is held until its own start').toBeTruthy();
  const typeId = await patientTypeId(ctx, API, desk, 'Self Pay');
  const labTest = await bookableTestId(ctx);
  const walkIn = await ctx.post(`${API}/visits`, {
    headers: auth(desk),
    data: {
      visitType: 'Walk in', testIds: [labTest], confirmRepeatTests: true,
      // No contact number: the fixture number is the other handle, and these leftovers had none.
      patient: { ...fixturePerson(), birthdate: '1991-06-21', sex: 'Female', patientTypeId: typeId },
    },
  });
  expect(walkIn.status(), await walkIn.text()).toBe(201);
  const walkInVisit = (await walkIn.json()).data.visit;
  await pause(1100);
  const until = now();
  await pause(1100);

  // The bug's shape: a LATER window (the next run's) does not find them.
  const later = purge([`--since=${now()}`, `--until=${new Date(Date.now() + 60_000).toISOString()}`]);
  expect(later.status).toBe(0);
  expect(later.output, 'and says it finished: missing it is not the reason').toContain(COMPLETE_MARK);
  expect(await bookingExists(held.appointment_reference), 'a later window leaves it').toBe(true);

  // The fix: the window is owed, and the next teardown cleans it first, bounded to it.
  const pendingFile = test.info().outputPath('e2e-purge-pending.json');
  fs.writeFileSync(pendingFile, JSON.stringify([{ since, until }]));
  const retried = retryPending(pendingFile);
  expect(retried, 'the owed window was cleaned, and its purge finished').toEqual([{ since, until, finished: true }]);
  writePending(stillPending(retried, { finished: true }), pendingFile);
  expect(fs.existsSync(pendingFile), 'nothing is owed any more').toBe(false);
  expect(await bookingExists(held.appointment_reference), 'the unpaid HMO-held booking on the seeded patient is gone').toBe(false);
  expect((await ctx.get(`${API}/visits/${walkInVisit.id}`, { headers: auth(desk) })).status(), 'the walk-in with no fixture number is gone').toBe(404);

  // Nothing outside the window: the booking made before it is still there.
  expect(await bookingExists(before.appointment_reference), 'a booking from before the window is untouched').toBe(true);
  removeUnpaid(before.id);
});

import { runScript } from './backendScript.js';

/**
 * A patient's booking, as the API now requires it. [1.106.0]
 *
 * A patient's HMO booking carries the doctor's signed request, so it is a multipart body with a
 * file. [1.107.0] made it optional for self-pay, and this still attaches it by default, so the
 * specs that go through here book exactly as they did before; pass `doctorRequest: false` to
 * book without it. Ten
 * specs booked as a patient with `data: {...}`; they all go through here, so the next change to
 * what a booking must carry is made once.
 *
 * Staff bookings are exempt and may stay JSON.
 *
 *   ctx.post(`${API}/appointments`, { headers, multipart: appointmentForm({ patientId, ... }) })
 *
 * Arrays become `name[]` (one test still arrives as an array), an object becomes `name[key]`
 * (`hmo[providerId]`), and null/undefined is left out — the same shapes BookingDialog sends.
 */

const API_BASE = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
let bookableCache;
// From a different place each run, so two spec files do not begin on the same test.
let nextBookable = Date.now() % 997;

/**
 * An active Laboratory test to put on a booking. [1.124.0] A booking with no tests is refused
 * now, as the booking screen always required; specs that only need "a booking" book this one.
 *
 * A different one each call. [1.157.0] A patient cannot book the same test twice on one day, and
 * these specs book the seeded client many times a day, each claiming its own slot.
 *
 * @param {import('playwright/test').APIRequestContext} ctx
 * @returns {Promise<number>}
 */
export async function bookableTestId(ctx) {
  if (!bookableCache) {
    const tests = (await (await ctx.get(`${API_BASE}/tests`)).json()).data.tests;
    // [1.192.0] Bookable in any arrival window: a fasting test is morning only, OGTT the first window only.
    bookableCache = tests.filter((t) => t.category_name === 'Laboratory' && t.is_active && !t.window_limit).map((t) => t.id);
  }
  const id = bookableCache[nextBookable % bookableCache.length];
  nextBookable += 1;
  return id;
}

/**
 * A far-off full weekday on which this account has no booking. [1.157.0] The seeded client books many
 * times a run, and a test already booked that day is refused, so a spec booking a package or a chosen
 * test as that client picks a day of its own rather than a random one.
 *
 * @param {import('playwright/test').APIRequestContext} ctx
 * @param {string} token
 * @param {number} daysAhead  where to start looking
 * @returns {Promise<string>} 'YYYY-MM-DD'
 */
export async function dayWithNoBooking(ctx, token, daysAhead = 200) {
  const local = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const bookings = (await (await ctx.get(`${API_BASE}/appointments/my-bookings`, {
    headers: { Authorization: `Bearer ${token}` },
  })).json()).data.bookings || [];
  const taken = new Set(bookings.map((b) => local(new Date(b.scheduled_date))));
  const day = new Date();
  day.setDate(day.getDate() + daysAhead);
  while (day.getDay() === 0 || day.getDay() === 6 || taken.has(local(day))) day.setDate(day.getDate() + 1);
  return local(day);
}

/** A 1x1 PNG: genuinely an image, so the server's mime filter sees a real one. */
export const DOCTOR_REQUEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

/**
 * @param {object} body  the booking's fields, as they used to be sent as JSON
 * @param {object} [options]
 * @param {boolean} [options.doctorRequest=true]  false to leave the file off, for a refusal test
 * @param {boolean} [options.hmoCard=false]       true to attach a card for an HMO claim
 */
export function appointmentForm(body, { doctorRequest = true, hmoCard = false } = {}) {
  const form = new FormData();
  // [1.202.0] A patient's booking carries their tick that they will be there by the window's time (a
  // booking holds no place in line). Sent on every booking: staff are exempt and the server ignores it for
  // them. A spec checking the refusal passes `arrivalAcknowledged: false`, which is then left out.
  const withTick = body.arrivalAcknowledged === false
    ? Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'arrivalAcknowledged'))
    : { arrivalAcknowledged: true, ...body };
  for (const [key, value] of Object.entries(withTick)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      value.forEach((v) => form.append(`${key}[]`, String(v)));
    } else if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        if (v !== undefined && v !== null) form.append(`${key}[${k}]`, String(v));
      }
    } else {
      form.append(key, String(value));
    }
  }
  if (doctorRequest) {
    form.append('doctorRequest', new Blob([DOCTOR_REQUEST_PNG], { type: 'image/png' }), 'doctor-request.png');
  }
  if (hmoCard) {
    form.append('hmoCard', new Blob([DOCTOR_REQUEST_PNG], { type: 'image/png' }), 'card.png');
  }
  return form;
}

/**
 * Removes an unpaid booking (or, with `{ visit: true }`, an unpaid visit) now. [1.131.0]
 *
 * Nothing is cancelled any more: unpaid is temporary, and the server removes it once its time is
 * up. A spec cannot wait for that, and must free its slot (or its patient) for the specs after it,
 * so it removes its own. The script refuses anything ever paid.
 */
export function removeUnpaid(id, { visit = false } = {}) {
  runScript('e2eRemoveUnpaid.js', [visit ? `--visit=${id}` : `--appointment=${id}`], 'remove unpaid');
}

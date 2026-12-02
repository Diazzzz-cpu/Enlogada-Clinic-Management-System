// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInTo } from './helpers/auth.js';
import { registerClient } from './helpers/accounts.js';
import { fixturePerson, fixtureEmail, FIXTURE_CONTACT } from './helpers/people.js';
import { patientTypeId } from './helpers/patients.js';
import { appointmentForm, removeUnpaid } from './helpers/booking.js';
import { nthWorkingDay } from './helpers/dates.js';
import { signInApi } from './helpers/twoStep.js';
import { postProfile } from './helpers/patients.js';

/**
 * A test longer than a window's booking minutes can be booked online. [1.199.0]
 *
 * Ultrasound's default is 48 booking minutes a window (120 × 40%), and BPS w/ NST takes 50, so every
 * window read "full" to a patient looking at an empty day. A department with nothing booked in a
 * window now takes one booking however long, up to the window's own length; the next is measured as
 * before. A test longer than the window itself is refused with a sentence saying it is booked at the
 * clinic, never that the window is full. Services Catalog says so beside such a test.
 */

const API = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
const PASSWORD = 'Password123!';
const auth = (t) => ({ Authorization: `Bearer ${t}` });

test.describe('Long tests, booked online', () => {
  let ctx;
  let admin, client, patientId, bps, shortUltrasound;
  const made = [];
  const windows = async (date, testIds) => (await (await ctx.get(
    `${API}/appointments/availability?date=${date}&testIds=${testIds.join(',')}`, { headers: auth(client) },
  )).json()).data.slots;

  test.beforeAll(async () => {
    ctx = await request.newContext();
    admin = (await (await signInApi(ctx, `${API}/auth/login`, { data: { email: 'clinicadmin@enlogada.com', password: PASSWORD } })).json()).data.token;
    const person = fixturePerson();
    ({ token: client } = await registerClient(ctx, { ...person, email: fixtureEmail(person), password: PASSWORD }));
    const own = await postProfile(ctx,`${API}/patients`, {
      headers: auth(client),
      data: { thisIsMe: true, patientTypeId: await patientTypeId(ctx, API, client), ...person, birthdate: '1990-03-03', sex: 'Female', contactNumber: FIXTURE_CONTACT },
    });
    expect(own.status(), await own.text()).toBe(201);
    patientId = (await own.json()).data.patient.id;
    const tests = (await (await ctx.get(`${API}/tests`)).json()).data.tests;
    bps = tests.find((t) => t.name === 'BPS w/ NST');
    shortUltrasound = tests.find((t) => t.category_name === 'Ultrasound' && t.is_active && !t.sex_limit && !t.window_limit && Number(t.estimated_minutes || 15) <= 20);
    expect(bps, 'BPS w/ NST is in the catalogue').toBeTruthy();
    expect(Number(bps.estimated_minutes), 'longer than 48 booking minutes').toBeGreaterThan(48);
    // [1.202.0] The default share is 80% now (96 minutes a window): pin Ultrasound to the 48 this spec measures.
    const pinned = await ctx.put(`${API}/schedule/booking-minutes/Ultrasound`, { headers: auth(admin), data: { minutesPerWindow: 48 } });
    expect(pinned.status(), await pinned.text()).toBe(200);
  });

  test.afterAll(async () => {
    for (const id of made) removeUnpaid(id);
    await ctx?.put(`${API}/schedule/booking-minutes/Ultrasound`, { headers: auth(admin), data: { minutesPerWindow: null } });
    await ctx?.dispose();
  });

  test('BPS w/ NST books into an empty window as a patient, and the window is then full for more ultrasound', async () => {
    // A far day of this run's own; a window with nothing booked for Ultrasound is offered.
    const date = nthWorkingDay(230 + (Date.now() % 20));
    const offered = (await windows(date, [bps.id])).filter((s) => s.available);
    expect(offered.length, 'an empty window is offered, not "full"').toBeGreaterThan(0);

    const res = await ctx.post(`${API}/appointments`, {
      headers: auth(client),
      multipart: appointmentForm({ patientId, scheduledDate: date, scheduledTime: offered[0].time, testIds: [bps.id] }),
    });
    expect(res.status(), await res.text()).toBe(201);
    const body = (await res.json()).data;
    made.push((body.appointment || body).id);

    // The next booking for Ultrasound in that window is measured as before: 50 + more > 48.
    if (shortUltrasound) {
      const after = (await windows(date, [shortUltrasound.id])).find((s) => s.time === offered[0].time);
      expect(after.status, 'the long booking took the window').toBe('full');
    }
  });

  test('a test longer than the window itself is refused as booked at the clinic, not as full', async () => {
    const categories = (await (await ctx.get(`${API}/tests/categories`, { headers: auth(admin) })).json()).data.categories;
    const ultrasound = categories.find((c) => c.name === 'Ultrasound');
    const created = await ctx.post(`${API}/tests`, {
      headers: auth(admin),
      // [1.202.0] Longer than the longest window (1:00 to 3:30 PM, 150 minutes).
      data: { categoryId: ultrasound.id, name: `E2E Long Scan ${Date.now()}`, price: 900, estimatedMinutes: 160 },
    });
    expect(created.status(), await created.text()).toBe(201);
    const long = (await created.json()).data.test;
    try {
      const date = nthWorkingDay(232 + (Date.now() % 20));
      const slots = await windows(date, [long.id]);
      expect(slots.every((s) => !s.available), 'no window holds it').toBe(true);
      const why = slots.find((s) => s.reason === 'too_long');
      expect(why?.message).toMatch(/longer than an arrival window, so it is booked at the clinic, not online/);
      expect(why.message).not.toMatch(/full/i);

      const res = await ctx.post(`${API}/appointments`, {
        headers: auth(client),
        multipart: appointmentForm({ patientId, scheduledDate: date, scheduledTime: slots[0].time, testIds: [long.id] }),
      });
      expect(res.status()).toBe(409);
      const message = (await res.json()).message;
      expect(message).toMatch(/booked at the clinic/);
      expect(message).not.toMatch(/full/i);
    } finally {
      await ctx.put(`${API}/tests/${long.id}`, { headers: auth(admin), data: { isActive: false } });
    }
  });

  test('Services Catalog says so beside a test longer than its department\'s booking minutes', async ({ page }) => {
    await signInTo(page, 'clinicadmin@enlogada.com', 'Services Catalog');
    // The catalogue filters by department and pages; the row is found the way a person finds it.
    await page.locator('button', { hasText: /^Ultrasound\s*\d+$/ }).first().click();
    const row = page.locator('tbody tr', { hasText: 'BPS w/ NST' }).first();
    for (let i = 0; i < 6 && !(await row.isVisible().catch(() => false)); i += 1) {
      const next = page.getByRole('button', { name: 'Next page' });
      if (!(await next.isEnabled().catch(() => false))) break;
      await next.click();
    }
    await expect(row.getByTestId('test-window-note')).toContainText(/more than Ultrasound's 48 booking minutes per window/, { timeout: 15000 });
  });
});

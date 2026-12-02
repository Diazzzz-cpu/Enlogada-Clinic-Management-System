// @ts-check
import { test, expect, request } from 'playwright/test';
import { signInApi } from './helpers/twoStep.js';
import { signIn } from './helpers/auth.js';
import { openBooking, BOOKING_STEP_TWO } from './helpers/portal.js';
import { bookableTestId, removeUnpaid } from './helpers/booking.js';
import { nthWorkingDay } from './helpers/dates.js';
import { fixturePerson, fixtureEmail } from './helpers/people.js';
import { registerClient } from './helpers/accounts.js';
import { PNG } from './helpers/payments.js';
import { postProfile } from './helpers/patients.js';

// Statutory discounts (Senior Citizen / PWD).
//
// RA 9994 and RA 10754 mandate 20% off medical and diagnostic services, itemised on the receipt,
// with the holder's ID recorded and a separate register kept for BIR. Before this the system had
// no discount concept at all, so the clinic could not lawfully bill a senior — and the practical
// consequence was worse than a missing feature: cashiers work around it by editing the catalogue
// price or taking the difference in cash, which destroys the receipt trail that every other
// control in this codebase depends on.
//
// These assert the parts that must not silently regress: the arithmetic, the ID requirement, who
// may grant one, and that what was deducted actually reaches the register.

const BACKEND_URL = process.env.E2E_API_URL || 'http://localhost:5000';
const API = `${BACKEND_URL}/api`;
const PASSWORD = 'Password123!';

// Local date, matching the server. Deliberately NOT toISOString(), which is UTC and returns
// yesterday for the first eight hours of every Philippine day — the bug this would otherwise
// reproduce rather than catch.
const todayLocal = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

test.describe('Statutory discounts (Senior Citizen / PWD)', () => {
  let apiContext;
  let cashier, reception, lab, admin;
  let visitId, senior, testPrice;

  const login = async (email) => {
    const res = await signInApi(apiContext, `${API}/auth/login`, { data: { email, password: PASSWORD } });
    expect(res.ok()).toBeTruthy();
    return (await res.json()).data.token;
  };
  const auth = (token) => ({ Authorization: `Bearer ${token}` });

  test.beforeAll(async () => {
    apiContext = await request.newContext();
    cashier = await login('cashier@enlogada.com');
    reception = await login('receptionist@enlogada.com');
    lab = await login('lab@enlogada.com');
    admin = await login('admin@enlogada.com');

    const catalogue = await (await apiContext.get(`${API}/discounts`, { headers: auth(cashier) })).json();
    senior = catalogue.data.discounts.find((d) => d.name === 'Senior Citizen');

    // Own throwaway visit, so nothing here depends on demo data a purge may have removed.
    const types = (await (await apiContext.get(`${API}/patients/types`, { headers: auth(reception) })).json())
      .data.patientTypes;
    // Self Pay: this spec is about statutory discounts, and the patient type is incidental to
    // that. 'Private' now means physician-referred and would demand a doctor the spec never sets.
    const priv = types.find((t) => /self.?pay/i.test(t.name)) || types[0];

    const patient = await (await postProfile(apiContext,`${API}/patients`, {
      headers: auth(reception),
      data: {
        patientTypeId: priv.id,
        firstName: 'Teresita',
        lastName: 'Salcedo',
        birthdate: '1950-01-01',
        sex: 'Female',
      },
    })).json();

    const tests = (await (await apiContext.get(`${API}/tests`)).json()).data.tests;
    const chosen = tests.find((t) => parseFloat(t.price) > 0);
    testPrice = parseFloat(chosen.price);

    // [1.129.0] A visit is opened with its tests.
    const visit = await (await apiContext.post(`${API}/visits`, {
      headers: auth(reception),
      data: { patientId: patient.data.patient.id, visitType: 'Walk in', confirmRepeatTests: true, notes: 'e2e discount', testIds: [chosen.id] },
    })).json();
    visitId = visit.data.visit.id;
  });

  test.afterAll(async () => {
    await apiContext.dispose();
  });

  test('both statutory discounts are seeded and marked as such', async () => {
    const res = await apiContext.get(`${API}/discounts`, { headers: auth(cashier) });
    expect(res.status()).toBe(200);
    const discounts = (await res.json()).data.discounts;

    for (const required of ['Senior Citizen', 'PWD']) {
      const d = discounts.find((x) => x.name === required);
      expect(d, `${required} must exist in the discount catalogue`).toBeTruthy();
      expect(parseFloat(d.percentage)).toBe(20);
      expect(d.is_statutory).toBe(true);
      // Without the holder's ID on record a statutory discount is an unsupported deduction.
      expect(d.requires_id).toBe(true);
    }
  });

  test('a statutory discount is refused without the holder ID', async () => {
    const res = await apiContext.post(`${API}/discounts/visit/${visitId}`, {
      headers: auth(cashier),
      data: { discountTypeId: senior.id },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).message).toMatch(/ID number/i);
  });

  test('VAT comes off before the discount does, and the sale reconciles', async () => {
    const applied = await apiContext.post(`${API}/discounts/visit/${visitId}`, {
      headers: auth(cashier),
      data: { discountTypeId: senior.id, idNumber: 'OSCA-E2E-001' },
    });
    expect(applied.status()).toBe(200);

    const bill = (await (await apiContext.get(`${API}/payments/bill/${visitId}`, { headers: auth(cashier) })).json())
      .data.bill;

    // The order is fixed by RA 9994 / RA 10754, and which order applies depends on whether the
    // clinic is VAT-registered — so this reads the clinic's actual status rather than assuming
    // one. Asserting the VAT-registered arithmetic unconditionally is how this spec came to fail
    // the moment the clinic was correctly configured as NON-VAT: the code was right and the test
    // was wrong.
    //
    //   VAT-registered : strip the 12% first, then 20% off the VAT-exempt base -> 714.29/1,000
    //   non-VAT        : no VAT to strip, a plain 20% off the price            -> 800.00/1,000
    //
    // Enlogada is non-VAT ("Non VAT Reg. TIN" on its BIR-registered invoice booklet). Charging
    // the VAT-registered way would hand back 85.71 per 1,000 the clinic never collected VAT on.
    const identity = (await (await apiContext.get(`${API}/clinic`)).json()).data.clinic;
    const vatRegistered = identity.vatRegistered !== 'false';

    const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
    const expectedVat = vatRegistered ? round2(testPrice - testPrice / 1.12) : 0;
    const expectedBase = round2(testPrice - expectedVat);
    const expectedDiscount = round2(expectedBase * 0.2);
    const expectedDue = round2(expectedBase - expectedDiscount);

    expect(bill.vatDeducted).toBe(expectedVat.toFixed(2));
    expect(bill.vatExemptSale).toBe(expectedBase.toFixed(2));
    expect(bill.discountAmount).toBe(expectedDiscount.toFixed(2));
    expect(bill.totalAmount).toBe(expectedDue.toFixed(2));

    // Every centavo has to be accounted for, or the receipt cannot be reconciled to the price the
    // patient was quoted — and processPayment rejects an amount off by more than a centavo.
    const reconciled = round2(
      parseFloat(bill.totalAmount) + parseFloat(bill.discountAmount) + parseFloat(bill.vatDeducted)
    );
    expect(reconciled).toBe(round2(testPrice));

    // On a VAT-registered clinic the flat calculation must NOT be what we charge; on a non-VAT
    // one it is exactly what we charge, and asserting otherwise would be asserting a bug.
    if (vatRegistered) {
      expect(bill.totalAmount).not.toBe(round2(testPrice * 0.8).toFixed(2));
    } else {
      expect(bill.totalAmount).toBe(round2(testPrice * 0.8).toFixed(2));
    }

    expect(bill.discount.name).toBe('Senior Citizen');
    expect(bill.discount.idNumber).toBe('OSCA-E2E-001');
    expect(bill.discount.isStatutory).toBe(true);
  });

  test('diagnostic staff cannot grant a discount; the front desk can', async () => {
    const asLab = await apiContext.post(`${API}/discounts/visit/${visitId}`, {
      headers: auth(lab),
      data: { discountTypeId: senior.id, idNumber: 'X' },
    });
    expect(asLab.status()).toBe(403);

    const asReception = await apiContext.post(`${API}/discounts/visit/${visitId}`, {
      headers: auth(reception),
      data: { discountTypeId: senior.id, idNumber: 'OSCA-E2E-001' },
    });
    expect(asReception.status()).toBe(200);
  });

  test('the undiscounted amount is rejected, and the discount lands on the receipt', async () => {
    const bill = (await (await apiContext.get(`${API}/payments/bill/${visitId}`, { headers: auth(cashier) })).json())
      .data.bill;

    // The server recomputes the authoritative total, so the pre-discount figure cannot be charged
    // — by mistake or otherwise.
    const wrong = await apiContext.post(`${API}/payments`, {
      headers: auth(cashier),
      data: { patientVisitId: visitId, paymentMethod: 'Cash', amount: parseFloat(bill.subtotal) },
    });
    expect(wrong.status()).toBe(400);

    const paid = await apiContext.post(`${API}/payments`, {
      headers: auth(cashier),
      data: { patientVisitId: visitId, paymentMethod: 'Cash', amount: parseFloat(bill.totalAmount) },
    });
    expect(paid.status()).toBe(201);
    const payment = (await paid.json()).data.payment;

    // Snapshotted onto the payment rather than referenced, so a reprint survives catalogue edits.
    expect(parseFloat(payment.discount_amount)).toBe(parseFloat(bill.discountAmount));
    expect(parseFloat(payment.vat_amount)).toBe(parseFloat(bill.vatDeducted));
    expect(payment.discount_type_name).toBe('Senior Citizen');
    expect(payment.discount_id_number).toBe('OSCA-E2E-001');
    // The receipt number carries the server's local date, not a UTC one.
    expect(payment.receipt_number).toContain(todayLocal().replace(/-/g, ''));
  });

  test('the discount cannot be changed once the visit is paid', async () => {
    const res = await apiContext.post(`${API}/discounts/visit/${visitId}`, {
      headers: auth(cashier),
      data: { discountTypeId: senior.id, idNumber: 'OSCA-CHANGED' },
    });
    expect(res.status()).toBe(409);
  });

  test('the BIR statutory register is admin-only and balances', async () => {
    const asCashier = await apiContext.get(`${API}/discounts/register`, { headers: auth(cashier) });
    expect(asCashier.status()).toBe(403);

    const today = todayLocal();
    const res = await apiContext.get(`${API}/discounts/register?startDate=${today}&endDate=${today}`, {
      headers: auth(admin),
    });
    expect(res.status()).toBe(200);
    const register = (await res.json()).data.register;

    const entry = register.entries.find((e) => e.discount_id_number === 'OSCA-E2E-001');
    expect(entry, 'the payment must appear in the statutory register').toBeTruthy();

    // The register reports the VAT-EXEMPT sale, which is what the 20% was taken off — not the
    // shelf price. Gross adds the VAT back so the row ties to what the patient was quoted.
    expect(
      (parseFloat(entry.vat_exempt_sale) - parseFloat(entry.discount_amount)).toFixed(2)
    ).toBe(parseFloat(entry.amount_paid).toFixed(2));
    expect(
      (parseFloat(entry.vat_exempt_sale) + parseFloat(entry.vat_amount)).toFixed(2)
    ).toBe(parseFloat(entry.gross_amount).toFixed(2));

    expect(parseFloat(register.summary.discountTotal)).toBeGreaterThan(0);
    expect(parseFloat(register.summary.vatExemptSalesTotal)).toBeGreaterThan(0);

    // A non-VAT clinic deducts no VAT, so a zero here is the CORRECT figure rather than a missing
    // one — the register still has to balance and still has to show the discount, which the two
    // assertions above check unconditionally.
    const identity = (await (await apiContext.get(`${API}/clinic`)).json()).data.clinic;
    if (identity.vatRegistered !== 'false') {
      expect(parseFloat(register.summary.vatTotal)).toBeGreaterThan(0);
    } else {
      expect(parseFloat(register.summary.vatTotal)).toBe(0);
    }
  });
});


// [1.203.0] The Senior Citizen discount when booking online. It used to be hidden for a profile under 60,
// which read as broken. It is always shown now: disabled under 60, with the reason beside it in words (and
// to a screen reader); choosable at 60 and over, and the bill is discounted. The server's rule is unchanged.
test.describe('Senior Citizen discount in the booking dialog', () => {
  const API_URL = `${process.env.E2E_API_URL || 'http://localhost:5000'}/api`;
  const PASSWORD = 'Password123!';
  const bearer = (t) => ({ Authorization: `Bearer ${t}` });
  let api;
  test.beforeAll(async () => { api = await request.newContext(); });
  test.afterAll(async () => { await api.dispose(); });

  async function patientAged(birthdate) {
    const person = fixturePerson();
    const email = fixtureEmail(person);
    const { token } = await registerClient(api, { ...person, email, password: PASSWORD });
    const own = (await (await postProfile(api,`${API_URL}/patients`, {
      headers: bearer(token),
      data: { thisIsMe: true, firstName: person.firstName, lastName: person.lastName, birthdate, sex: 'Male' },
    })).json()).data.patient;
    return { email, token, own };
  }

  async function freeWindow(token, testId) {
    for (let n = 140; n < 200; n += 1) {
      const date = nthWorkingDay(n);
      const slots = (await (await api.get(`${API_URL}/appointments/availability`, { headers: bearer(token), params: { date, testIds: testId } })).json()).data.slots;
      const open = slots.find((x) => x.available);
      if (open) return { date, time: open.time };
    }
    throw new Error('no free window');
  }

  async function toStepTwo(page, token) {
    const testId = await bookableTestId(api);
    const slot = await freeWindow(token, testId);
    const dialog = await openBooking(page);
    await dialog.locator('#slotpicker-label').fill(slot.date);
    await dialog.locator(`[data-testid="slot-${slot.time}"]`).click();
    await dialog.locator('input[type="checkbox"]:enabled:visible').first().check();
    await dialog.getByRole('button', { name: BOOKING_STEP_TWO }).click();
    return dialog;
  }

  test('under 60: shown, disabled, the reason in words beside it, and it cannot be chosen', async ({ page }) => {
    const young = await patientAged('1998-01-15');
    const age = new Date().getFullYear() - 1998 - (new Date() < new Date(new Date().getFullYear(), 0, 15) ? 1 : 0);
    await signIn(page, young.email, PASSWORD);
    const dialog = await toStepTwo(page, young.token);
    const senior = dialog.getByRole('radio', { name: /senior citizen/i });
    await expect(senior).toBeVisible();
    await expect(senior).toBeDisabled();
    const reason = dialog.getByTestId('booking-senior-reason');
    await expect(reason).toHaveText(`The Senior Citizen discount is for patients 60 and over (RA 9994). This profile is ${age}.`);
    // Read out with the choice, not only seen.
    await expect(senior).toHaveAttribute('aria-describedby', 'booking-senior-reason');
    await senior.check({ force: true }).catch(() => {});
    await expect(senior).not.toBeChecked();
    // The server's rule is unchanged: a declared Senior discount for this patient is refused.
    const testId = await bookableTestId(api);
    const slot = await freeWindow(young.token, testId);
    const refused = await api.post(`${API_URL}/appointments`, {
      headers: bearer(young.token),
      multipart: (() => {
        const f = new FormData();
        f.append('patientId', String(young.own.id));
        f.append('scheduledDate', slot.date);
        f.append('scheduledTime', slot.time);
        f.append('testIds[]', String(testId));
        f.append('arrivalAcknowledged', 'true');
        f.append('discountKind', 'senior');
        f.append('discountIdNumber', 'OSCA-0001');
        f.append('discountId', new Blob([PNG], { type: 'image/png' }), 'id.png');
        return f;
      })(),
    });
    expect([400, 409]).toContain(refused.status());
    expect((await refused.json()).message).toMatch(/60 and over/);
  });

  test('60 and over: can declare it, and the booking is billed with the discount', async ({ page }) => {
    const senior = await patientAged('1950-06-06');
    await signIn(page, senior.email, PASSWORD);
    const dialog = await toStepTwo(page, senior.token);
    await expect(dialog.getByTestId('booking-senior-reason')).toHaveCount(0);
    await dialog.getByRole('radio', { name: /senior citizen/i }).check();
    await dialog.locator('#booking-discount-id-number').fill('OSCA-E2E-7788');
    await dialog.locator('#booking-discount-id').setInputFiles({ name: 'osca.png', mimeType: 'image/png', buffer: PNG });
    await dialog.getByTestId('arrival-acknowledgement').locator('input').check();
    await dialog.getByRole('button', { name: 'Submit Schedule Request' }).click();
    await expect(page.getByText(/Slot reserved|Your appointment is booked/).first()).toBeVisible({ timeout: 20000 });

    const bookings = (await (await api.get(`${API_URL}/appointments/my-bookings`, { headers: bearer(senior.token) })).json()).data.bookings;
    const booked = bookings.find((b) => String(b.patient_id) === String(senior.own.id));
    expect(booked, 'the booking was made').toBeTruthy();
    try {
      const list = (booked.booked_tests || []).reduce((n, t) => n + Number(t.price), 0);
      expect(Number(booked.amount_due), 'billed with the 20% off').toBeCloseTo(list * 0.8, 2);
    } finally {
      removeUnpaid(booked.id);
    }
  });
});

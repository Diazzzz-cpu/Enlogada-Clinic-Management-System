const { buildXlsx } = require('./xlsxWriter');
// [1.177.0] The cash count rows, built once for the CSV and the workbook.
const { cashDayRows, cashReplacedRows } = require('./reportCsv');

/**
 * What each report puts in its Excel file. [1.119.0]
 *
 * Laid out like the printed report (frontend/src/components/reports/ReportPrints.jsx): the same
 * sections, in the same order, under the same names, so the file and the sheet of paper can be
 * read against each other. Presentation only, like reportCsv.js: the service has already decided
 * what the caller may see, and a slice it left out is left out here too.
 *
 * Departments is takings and sales only. [1.119.0] Front desk throughput and turnaround were in it;
 * Steven: a department report does not need them, and every section printed is paper. They are
 * still measured, on Today (turnaround) and Visit History (the front desk).
 */

const DEFAULT_CLINIC = 'Enlogada Ultrasound & Diagnostic Clinic';
const clinicName = () => (process.env.CLINIC_NAME || '').trim() || DEFAULT_CLINIC;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];

/** "2026-10-09" -> "October 9, 2026", as written, never through UTC. */
const dayLabel = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}` : String(value || '');
};
const periodLabel = (start, end) => (start === end ? dayLabel(start) : `${dayLabel(start)} to ${dayLabel(end)}`);
const shortDay = (value) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  return m ? `${MONTHS[Number(m[2]) - 1].slice(0, 3)} ${Number(m[3])}, ${m[1]}` : String(value || '');
};

const generated = () => new Date().toLocaleString('en-US', {
  year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

const hourLabel = (hour) => {
  const h = Number(hour);
  if (!Number.isFinite(h)) return '';
  return `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
};

const num = (v) => Number(v) || 0;

/** The workbook every report shares: clinic, title, period, generated, then its sections. */
function workbook(title, startDate, endDate, sections, extraMeta = [], options = {}) {
  const clinic = clinicName();
  const blocks = [];
  sections.forEach((section, i) => {
    blocks.push({ type: 'section', title: `${i + 1}. ${section.title}` });
    if (section.note) blocks.push({ type: 'note', text: section.note });
    blocks.push(...section.blocks);
  });
  // [1.209.0] A sign-off after the last section, and the sheet's print setup.
  if (options.trailer) blocks.push(...options.trailer);
  return buildXlsx({
    clinic,
    title,
    sheetName: title.replace(/ Report$/, ''),
    meta: [
      ['Period', periodLabel(startDate, endDate)],
      ['Generated', generated()],
      ...extraMeta,
    ],
    blocks,
    footer: [clinic, title, `${shortDay(startDate)} to ${shortDay(endDate)}`, 'Confidential'].join('  ·  '),
    orientation: options.orientation,
    repeatHeader: options.repeatHeader,
  });
}

/** Departments: what was taken, and what was sold. */
function operationsXlsx(report, startDate, endDate) {
  const sections = [];
  if (report.billing) {
    const t = report.billing.totals || {};
    const receipts = num(t.receipts);
    const items = [
      { label: 'Collected', value: t.collected, kind: 'money' },
      { label: 'Receipts', value: receipts, kind: 'int' },
      { label: 'Average receipt', value: receipts > 0 ? num(t.collected) / receipts : 0, kind: 'money' },
      { label: 'Discounts given', value: t.discounts, kind: 'money' },
      { label: 'VAT exempted', value: t.vat_exempted, kind: 'money' },
    ];
    if (num(t.refunded) > 0) {
      items.push({ label: 'Refunded', value: t.refunded, kind: 'money' });
      items.push({ label: 'Reversals', value: t.refunds, kind: 'int' });
    }
    sections.push({ title: 'Takings', blocks: [{ type: 'pairs', items }] });
    sections.push({
      title: 'Sales by service',
      note: 'Net is after discounts.',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'test_name', header: 'Service', kind: 'text' },
          { key: 'category_name', header: 'Department', kind: 'text' },
          { key: 'sold', header: 'Sold', kind: 'int' },
          { key: 'gross', header: 'Gross', kind: 'money' },
          { key: 'net', header: 'Net', kind: 'money' },
        ],
        rows: report.billing.byService || [],
        total: { label: 'Total', sum: ['sold', 'gross', 'net'] },
        empty: 'Nothing was sold in this period.',
      }],
    });
  }
  // [1.177.0] The drawer over the period: regular days and every irregular one.
  if (report.cashCount) {
    const { summary: s, days } = report.cashCount;
    sections.push({
      title: 'Cash count',
      note: 'Every day that took cash. Irregular: short, over, not counted, recounted, or cash taken after the count.',
      blocks: [
        { type: 'pairs', items: [
          { label: 'Days with cash', value: s.days, kind: 'int' },
          { label: 'Balanced', value: s.balanced, kind: 'int' },
          { label: 'Short days', value: s.shortDays, kind: 'int' },
          { label: 'Short', value: s.shortAmount, kind: 'money' },
          { label: 'Over days', value: s.overDays, kind: 'int' },
          { label: 'Over', value: s.overAmount, kind: 'money' },
          { label: 'Net difference', value: s.netDifference, kind: 'money' },
          { label: 'Not counted', value: s.notCounted, kind: 'int' },
          { label: 'Recounted days', value: s.recountedDays, kind: 'int' },
          { label: 'Cash taken after a count', value: s.takenAfterDays, kind: 'int' },
          { label: 'Overpayments handed back', value: s.overpaymentsHandedBack, kind: 'money' },
        ] },
        {
          type: 'table',
          columns: [
            { key: 'date', header: 'Date', kind: 'text' },
            { key: 'drawer', header: 'Drawer', kind: 'text' },
            { key: 'cash', header: 'Cash taken', kind: 'money' },
            { key: 'expected', header: 'Should be in drawer', kind: 'money' },
            { key: 'counted', header: 'Counted', kind: 'money' },
            { key: 'difference', header: 'Difference', kind: 'money' },
            { key: 'result', header: 'Result', kind: 'text' },
            { key: 'irregular', header: 'Irregular', kind: 'text' },
            { key: 'note', header: 'Note', kind: 'text' },
            { key: 'counted_by', header: 'Counted by', kind: 'text' },
          ],
          rows: cashDayRows(days),
          empty: 'No cash was taken in this period.',
        },
      ],
    });
    const replaced = cashReplacedRows(days);
    if (replaced.length) {
      sections.push({
        title: 'Cash counts replaced by a recount',
        note: 'Kept for the record: a recount never erases the count before it.',
        blocks: [{
          type: 'table',
          columns: [
            { key: 'date', header: 'Date', kind: 'text' },
            { key: 'drawer', header: 'Drawer', kind: 'text' },
            { key: 'counted_by', header: 'Counted by', kind: 'text' },
            { key: 'counted', header: 'Counted', kind: 'money' },
            { key: 'difference', header: 'Difference', kind: 'money' },
            { key: 'note', header: 'Note', kind: 'text' },
          ],
          rows: replaced,
        }],
      });
    }
  }
  if (!sections.length) {
    sections.push({ title: 'Takings', blocks: [{ type: 'note', text: 'This account may not see the takings.' }] });
  }
  return workbook('Departments Report', startDate, endDate, sections);
}

/** Trends: takings by day and by method, tests by department, visits by status, arrivals, in the printed order. */
function summaryXlsx(report, startDate, endDate) {
  const statuses = report.visitStatusBreakdown || [];
  const totalVisits = statuses.reduce((s, r) => s + num(r.visit_count), 0);
  const sections = [
    {
      title: 'Takings by day',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'day', header: 'Day', kind: 'date' },
          { key: 'total', header: 'Collected', kind: 'money' },
        ],
        rows: report.revenueTrend || [],
        total: { label: 'Total', sum: ['total'] },
        empty: 'No payment was taken in this period.',
      }],
    },
    {
      title: 'Payments by method',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'payment_method', header: 'Method', kind: 'text' },
          { key: 'payment_count', header: 'Payments', kind: 'int' },
          { key: 'total', header: 'Amount', kind: 'money' },
        ],
        rows: report.paymentMethodBreakdown || [],
        total: { label: 'Total', sum: ['payment_count', 'total'] },
        empty: 'No payment in this period.',
      }],
    },
    {
      title: 'Tests by department',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'category_name', header: 'Department', kind: 'text' },
          { key: 'test_count', header: 'Tests', kind: 'int' },
        ],
        rows: report.serviceVolume || [],
        total: { label: 'Total', sum: ['test_count'] },
        empty: 'No test was recorded in this period.',
      }],
    },
    {
      title: 'Visits by status',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'status', header: 'Status', kind: 'text' },
          { key: 'visit_count', header: 'Visits', kind: 'int' },
          { key: 'share', header: 'Share', kind: 'percent', value: (r) => (totalVisits > 0 ? num(r.visit_count) / totalVisits : null) },
        ],
        rows: statuses,
        total: { label: 'Total', sum: ['visit_count'], values: { share: totalVisits > 0 ? 1 : null } },
        empty: 'No visit in this period.',
      }],
    },
  ];
  if (report.hourlyArrivals) {
    sections.push({
      title: 'Arrivals by hour',
      note: 'When patients arrived, walk-in against booked, over the whole period.',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'hour', header: 'Hour', kind: 'text', value: (r) => hourLabel(r.hour) },
          { key: 'walk_in', header: 'Walk-in', kind: 'int' },
          { key: 'online', header: 'Booked', kind: 'int' },
          { key: 'total', header: 'Total', kind: 'int' },
        ],
        rows: report.hourlyArrivals,
        total: { label: 'Total', sum: ['walk_in', 'online', 'total'] },
        empty: 'No arrival in this period.',
      }],
    });
  }
  return workbook('Trends Report', startDate, endDate, sections);
}

/** HMO Claims: what is owed, by provider, never added to the takings. */
function hmoClaimsXlsx(report, startDate, endDate) {
  const t = report.totals || {};
  return workbook('HMO Claims Report', startDate, endDate, [
    {
      title: 'Summary',
      note: report.note || 'Approved is money still owed to the clinic, billed to the provider and settled outside this system. Only Paid at the counter is in the cash-up. Do not add the two together.',
      blocks: [{
        type: 'pairs',
        items: [
          { label: 'Approved (receivable)', value: t.approved, kind: 'money' },
          { label: 'Awaiting decision', value: t.pending, kind: 'money' },
          { label: 'Refused', value: t.refused, kind: 'money' },
          { label: 'Paid at the counter', value: t.collected, kind: 'money' },
        ],
      }],
    },
    {
      title: 'By provider',
      note: 'Counted on the date of the visit the claim was raised on.',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'provider_name', header: 'Provider', kind: 'text' },
          { key: 'visits', header: 'Visits', kind: 'int' },
          { key: 'tests_claimed', header: 'Tests', kind: 'int' },
          { key: 'approved', header: 'Approved', kind: 'money' },
          { key: 'pending', header: 'Pending', kind: 'money' },
          { key: 'refused', header: 'Refused', kind: 'money' },
          { key: 'collected', header: 'At counter', kind: 'money' },
        ],
        rows: report.providers || [],
        total: { label: 'Total', sum: ['visits', 'tests_claimed', 'approved', 'pending', 'refused', 'collected'] },
        empty: 'No HMO claim in this period.',
      }],
    },
    {
      title: 'By test',
      note: 'Which tests the claims were for. A provider\'s rows add up to its row above.',
      blocks: [{
        type: 'table',
        columns: [
          { key: 'provider_name', header: 'Provider', kind: 'text' },
          { key: 'test_name', header: 'Test', kind: 'text' },
          { key: 'category_name', header: 'Department', kind: 'text' },
          { key: 'tests_claimed', header: 'Claimed', kind: 'int' },
          { key: 'approved', header: 'Approved', kind: 'money' },
          { key: 'pending', header: 'Pending', kind: 'money' },
          { key: 'refused', header: 'Refused', kind: 'money' },
        ],
        rows: report.tests || [],
        total: { label: 'Total', sum: ['tests_claimed', 'approved', 'pending', 'refused'] },
        empty: 'No HMO claim in this period.',
      }],
    },
  ]);
}

/** Staff Workload: visits opened at the desk, and reports released, per person. */
function staffWorkloadXlsx(report, startDate, endDate) {
  const name = (r) => `${r.first_name || ''} ${r.last_name || ''}`.trim();
  const released = [...(report.diagnosticWorkload || [])]
    .sort((a, b) => name(a).localeCompare(name(b)) || String(a.category_name).localeCompare(String(b.category_name)));
  return workbook('Staff Workload Report', startDate, endDate, [
    {
      title: 'Front desk: visits opened',
      note: "Walk-ins and bookings made at the desk. A patient's own online booking is not counted.",
      blocks: [{
        type: 'table',
        columns: [
          { key: 'name', header: 'Staff', kind: 'text', value: name },
          { key: 'visit_count', header: 'Visits', kind: 'int' },
        ],
        rows: report.receptionWorkload || [],
        total: { label: 'Total', sum: ['visit_count'] },
        empty: 'No visit was opened in this period.',
      }],
    },
    {
      title: 'Departments: reports released',
      note: "Each test's report counted once, credited to who released it.",
      blocks: [{
        type: 'table',
        columns: [
          { key: 'name', header: 'Staff', kind: 'text', value: name },
          { key: 'category_name', header: 'Department', kind: 'text' },
          { key: 'result_count', header: 'Released', kind: 'int' },
        ],
        rows: released,
        total: { label: 'Total', sum: ['result_count'] },
        empty: 'No report was released in this period.',
      }],
    },
  ]);
}

/** [1.197.0] Tests performed by service and month: one section per department. */
function testsPerformedXlsx(report, startDate, endDate) {
  const SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthCols = SHORT.map((m, i) => ({ key: `m${i}`, header: m, kind: 'int', value: (r) => r.months[i] }));
  return workbook(`Tests performed, ${report.year}`, startDate, endDate, (report.departments.length ? report.departments : [{ department: 'All departments', tests: [] }]).map((d) => ({
    title: d.department === 'Xray' ? 'X-Ray' : d.department,
    note: report.note,
    blocks: [{
      type: 'table',
      columns: [{ key: 'test', header: 'Service', kind: 'text' }, ...monthCols, { key: 'total', header: 'Total', kind: 'int' }],
      rows: d.tests,
      total: { label: 'Total', sum: [...monthCols.map((c) => c.key), 'total'] },
      empty: 'No test performed in this year.',
    }],
  })));
}

/** [1.197.0] The licensed staff roster with expiry dates. */
function licenceRosterXlsx(report, startDate, endDate) {
  return workbook('Licensed staff roster', startDate, endDate, [{
    title: 'PRC licences',
    note: report.note,
    blocks: [{
      type: 'table',
      columns: [
        { key: 'holder', header: 'Name', kind: 'text' },
        { key: 'profession', header: 'Profession', kind: 'text' },
        { key: 'licenseNumber', header: 'Licence number', kind: 'text' },
        { key: 'expiresOn', header: 'Expires', kind: 'text' },
        { key: 'signsFor', header: 'Signs for', kind: 'text', value: (r) => (r.signsFor || []).join(', ') },
        { key: 'state', header: 'State', kind: 'text', value: (r) => (r.state === 'expired' ? 'Expired' : 'Valid') },
      ],
      rows: report.licences,
      empty: 'No licence is recorded on Staff Accounts.',
    }],
  }]);
}


/** [1.203.0] A logbook line in words, for the exports: the same words the screen uses. */
const CAME_IN_WORDS = { walk_in: 'Walk-in', online: 'Booked online', clinic: 'Booked at the clinic' };
const stamp = (v) => {
  if (!v) return '';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
function logbookRow(l) {
  return {
    when: stamp(l.visitAt),
    ticket: l.ticket || '',
    patient: l.patientName,
    ageSex: `${l.age ?? ''}${l.age !== null && l.age !== undefined && l.sex ? ' / ' : ''}${l.sex || ''}`,
    test: l.test,
    department: l.departmentLabel,
    doctor: [l.doctor, l.doctorPrc ? `PRC ${l.doctorPrc}` : null].filter(Boolean).join(', '),
    cameIn: CAME_IN_WORDS[l.cameInAs] || '',
    released: l.releasedAt ? `${l.markedDone ? 'Marked done' : 'Released'} ${stamp(l.releasedAt)}` : '',
    releasedBy: l.releasedBy || '',
    collected: l.collectedAt ? `${l.collectedBy}, ${stamp(l.collectedAt)}${l.receiptShown ? ', receipt shown' : ', no receipt shown'}` : '',
  };
}

/** [1.203.0] The logbook: one line per test performed. Not an official DOH form, and it says so. */
function logbookXlsx(report, startDate, endDate) {
  return workbook(report.title || 'Logbook', startDate, endDate, [{
    title: report.department ? `Tests performed: ${report.departmentLabel}` : 'Tests performed: all departments',
    note: report.note,
    blocks: [{
      type: 'table',
      columns: [
        { key: 'when', header: 'Date and time', kind: 'text' },
        { key: 'ticket', header: 'Ticket', kind: 'text' },
        { key: 'patient', header: 'Patient', kind: 'text' },
        { key: 'ageSex', header: 'Age / sex', kind: 'text' },
        { key: 'test', header: 'Test', kind: 'text' },
        { key: 'department', header: 'Department', kind: 'text' },
        { key: 'doctor', header: 'Requesting doctor', kind: 'text' },
        { key: 'cameIn', header: 'Walk-in or booked', kind: 'text' },
        { key: 'released', header: 'Report released', kind: 'text' },
        { key: 'releasedBy', header: 'Released by', kind: 'text' },
        { key: 'collected', header: 'Collected by', kind: 'text' },
      ],
      rows: report.lines.map(logbookRow),
      empty: 'No test was performed in this period.',
    }],
  }], [], {
    // [1.209.0] Eleven columns print landscape, one page wide, the header row on every page; and the file
    // ends with who generated it and a line to sign on.
    orientation: 'landscape',
    repeatHeader: true,
    trailer: exportSignOff(report),
  });
}

/** [1.209.0] "Export generated by", when, and a line to sign on: the foot of a logbook export. */
const SIGN_LINE = '______________________________';
function exportSignOff(report) {
  if (!report.exportedBy) return [];
  const by = report.exportedBy;
  return [{
    type: 'sign',
    items: [
      { label: 'Export generated by', value: by.role ? `${by.name} (${by.role})` : by.name },
      { label: 'Generated', value: generatedAt(report.exportedAt) },
      { label: 'Signature', value: SIGN_LINE },
    ],
  }];
}
const generatedAt = (when) => (when ? new Date(when) : new Date()).toLocaleString('en-US', {
  year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

module.exports = { operationsXlsx, summaryXlsx, hmoClaimsXlsx, staffWorkloadXlsx, testsPerformedXlsx, licenceRosterXlsx, logbookXlsx, logbookRow, exportSignOff, SIGN_LINE, dayLabel, hourLabel };

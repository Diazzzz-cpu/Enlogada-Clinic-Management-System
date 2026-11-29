import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Printer, RefreshCw } from 'lucide-react';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import { Button } from '../ui/button';
import EmptyState from '../ui/empty-state';
import LoadingState from '../ui/loading-state';
import ExportButton from '../ui/export-button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { ReportDocument, ReportSection, ReportTable } from '../reports/ReportDocument';
import { printReport } from '../../lib/reportPrint';
import api from '../../config/api';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DEPT = { Xray: 'X-Ray' };
const deptName = (d) => DEPT[d] || d;

/**
 * Super Admin → Regulatory reports. [1.197.0]
 *
 * Two reports built only from data the clinic holds: tests performed by service and month for a
 * chosen year, one section (and one printed A4 page) per department; and the licensed staff roster
 * with expiry dates. Print and Excel like the other reports. Neither is labelled an official DOH form:
 * the clinic's forms are not in hand yet.
 */
export default function RegulatoryReportsPanel() {
  const thisYear = new Date().getFullYear();
  const years = useMemo(() => Array.from({ length: 6 }, (_, i) => String(thisYear - i)), [thisYear]);
  const [year, setYear] = useState(String(thisYear));
  const [tests, setTests] = useState(null);
  const [roster, setRoster] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const testsRef = useRef(null);
  const rosterRef = useRef(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [t, r] = await Promise.all([
        api.get('/reports/regulatory/tests', { params: { year } }),
        api.get('/reports/regulatory/licences'),
      ]);
      setTests(t.data.data.report);
      setRoster(r.data.data.report);
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't load the regulatory reports.");
    } finally {
      setLoading(false);
    }
  }, [year]);
  useEffect(() => { load(); }, [load]);

  const monthColumns = MONTHS.map((m, i) => ({ key: `m${i}`, label: m, align: 'right', render: (row) => row.months[i] }));

  return (
    <div className="space-y-5" data-testid="regulatory-reports">
      <Panel>
        <PanelHeader
          title="Tests performed by service and month"
          description="Each test counted once, at its first released report (an X-ray exam marked done with no report here, when it was marked done). From the clinic's own records; not an official DOH form."
          actions={(
            <div className="flex flex-wrap items-center gap-2">
              <Select value={year} onValueChange={setYear}>
                <SelectTrigger className="w-28" aria-label="Year"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {years.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" size="sm" onClick={load} loading={loading}>
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </Button>
              <ExportButton path="/reports/regulatory/tests" params={{ year }} fallbackName={`tests-performed-${year}.xlsx`} className="text-xs font-semibold" />
              <Button type="button" variant="outline" size="sm" disabled={!tests} onClick={() => printReport(testsRef.current)}>
                <Printer className="h-3.5 w-3.5" /> Print
              </Button>
            </div>
          )}
        />
        <PanelBody flush>
          {error ? (
            <EmptyState tone="error" title="Could not load the regulatory reports" description={error} action={<Button variant="outline" size="sm" onClick={load}>Try again</Button>} />
          ) : !tests ? (
            <LoadingState label="Loading the reports…" />
          ) : tests.departments.length === 0 ? (
            <EmptyState compact title={`No test performed in ${tests.year}`} description="Nothing was released or marked done in this year." />
          ) : (
            <div className="divide-y divide-line">
              {tests.departments.map((d) => (
                <section key={d.department} className="p-4" data-testid="regulatory-department" data-department={d.department}>
                  <h3 className="m-0 mb-2 text-sm font-bold text-slate-900">{deptName(d.department)} · {d.total} test{d.total === 1 ? '' : 's'}</h3>
                  <div className="overflow-x-auto">
                    <Table stack>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Service</TableHead>
                          {MONTHS.map((m) => <TableHead key={m} className="text-right">{m}</TableHead>)}
                          <TableHead className="text-right">Total</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {d.tests.map((t) => (
                          <TableRow key={t.test}>
                            <TableCell label="Service" className="font-semibold text-slate-900">{t.test}</TableCell>
                            {t.months.map((n, i) => <TableCell key={MONTHS[i]} label={MONTHS[i]} className="text-right tabular-nums">{n}</TableCell>)}
                            <TableCell label="Total" className="text-right font-bold tabular-nums">{t.total}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </section>
              ))}
            </div>
          )}
        </PanelBody>
      </Panel>

      <Panel>
        <PanelHeader
          title="Licensed staff roster"
          description="From the licences on Staff Accounts, each expiry typed from the card. Not an official DOH form."
          actions={(
            <div className="flex flex-wrap items-center gap-2">
              <ExportButton path="/reports/regulatory/licences" params={{}} fallbackName="licensed-staff-roster.xlsx" className="text-xs font-semibold" />
              <Button type="button" variant="outline" size="sm" disabled={!roster} onClick={() => printReport(rosterRef.current)}>
                <Printer className="h-3.5 w-3.5" /> Print
              </Button>
            </div>
          )}
        />
        <PanelBody flush>
          {!roster ? (error ? null : <LoadingState label="Loading the roster…" />) : roster.licences.length === 0 ? (
            <EmptyState compact title="No licence on record" description="Licences are recorded on Staff Accounts." />
          ) : (
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Profession</TableHead>
                  <TableHead>Licence number</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead>Signs for</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {roster.licences.map((l) => (
                  <TableRow key={`${l.licenseNumber}-${l.holder}`} data-testid="regulatory-licence" data-state={l.state}>
                    <TableCell label="Name" className="font-semibold text-slate-900">{l.holder}</TableCell>
                    <TableCell label="Profession">{l.profession}</TableCell>
                    <TableCell label="Licence number" className="tabular-nums">{l.licenseNumber}</TableCell>
                    <TableCell label="Expires" className={l.state === 'expired' ? 'font-bold text-rose-700' : ''}>{l.expiresOn}{l.state === 'expired' ? ' (expired)' : ''}</TableCell>
                    <TableCell label="Signs for">{(l.signsFor || []).map(deptName).join(', ') || '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </PanelBody>
      </Panel>

      {/* Printed: one A4 page per department (answer 9), then the roster on its own. */}
      {tests && (
        <ReportDocument ref={testsRef} title={`Tests performed, ${tests.year}`} startDate={`${tests.year}-01-01`} endDate={`${tests.year}-12-31`}>
          {tests.departments.map((d, i) => (
            <div key={d.department} className={i > 0 ? 'report-doc__page-break' : undefined}>
              <ReportSection number={i + 1} title={deptName(d.department)} note={tests.note}>
                <ReportTable
                  columns={[{ key: 'test', label: 'Service' }, ...monthColumns, { key: 'total', label: 'Total', align: 'right' }]}
                  rows={d.tests}
                  total={{ test: 'Total', total: d.total, ...Object.fromEntries(d.months.map((n, j) => [`m${j}`, n])) }}
                  empty="No test performed in this year."
                />
              </ReportSection>
            </div>
          ))}
        </ReportDocument>
      )}
      {roster && (
        <ReportDocument ref={rosterRef} title="Licensed staff roster" startDate={todayYmd()} endDate={todayYmd()}>
          <ReportSection number={1} title="PRC licences" note={roster.note}>
            <ReportTable
              columns={[
                { key: 'holder', label: 'Name' },
                { key: 'profession', label: 'Profession' },
                { key: 'licenseNumber', label: 'Licence number' },
                { key: 'expiresOn', label: 'Expires', render: (l) => `${l.expiresOn}${l.state === 'expired' ? ' (expired)' : ''}` },
                { key: 'signsFor', label: 'Signs for', render: (l) => (l.signsFor || []).map(deptName).join(', ') },
              ]}
              rows={roster.licences}
              empty="No licence is recorded on Staff Accounts."
            />
          </ReportSection>
        </ReportDocument>
      )}
    </div>
  );
}

function todayYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

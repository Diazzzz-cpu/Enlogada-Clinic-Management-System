import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Printer, RefreshCw, BookOpen } from 'lucide-react';
import { Panel, PanelBody } from '../ui/panel';
import Toolbar from '../ui/toolbar';
import { Button } from '../ui/button';
import EmptyState from '../ui/empty-state';
import { SkeletonRows } from '../ui/skeleton';
import Pagination from '../ui/pagination';
import ExportButton from '../ui/export-button';
import DataBadge from '../ui/data-badge';
import DateTime from '../ui/date-time';
import { DateField, RANGE_PRESETS } from '../ui/date-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { ReportDocument, ReportSection, ReportTable } from '../reports/ReportDocument';
import { printReport } from '../../lib/reportPrint';
import { todayStr, daysAgoStr } from '../../lib/date';
import { CAME_IN, ageSex, LOGBOOK_COLUMNS } from '../../lib/logbook';
import { useAuth } from '../../contexts/AuthContext';
import api from '../../config/api';

const PAGE_SIZE = 25;
const DEPARTMENTS = [['Laboratory', 'Laboratory'], ['Ultrasound', 'Ultrasound'], ['Xray', 'X-Ray']];
// [1.207.0] The last 30 days, not the month so far: on the 1st that was one empty day.
const monthAgo = () => daysAgoStr(29);

/**
 * Patient Records → Logbook. [1.203.0] One line per test performed, for a date range and a department,
 * from the clinic's own records: date and time, ticket, patient with age and sex, test, the requesting
 * doctor, walk-in or booked, who released the report and when, and who collected it. No findings and no
 * file. Paged at the server. A department sees its own; Admin and Super Admin see all, and print it (A4,
 * ReportDocument) or export it (Excel, CSV), each logged. It is not an official DOH form, and says so.
 */
export default function LogbookPanel() {
  const { hasRole, user } = useAuth();
  const canExport = hasRole('Admin') || hasRole('SuperAdmin');
  // [1.207.0] Only the departments this person covers are offered (null: every one, Admin and Super
  // Admin). The server already refuses any other (logbookService `scope`, 403); the list no longer offers it.
  const mine = user?.departments ?? null;
  const offered = DEPARTMENTS.filter(([value]) => mine === null || mine.includes(value));
  const allLabel = mine === null ? 'All departments' : offered.length === 1 ? offered[0][1] : 'All my departments';
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(todayStr);
  const [department, setDepartment] = useState('All');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(null);
  const printRef = useRef(null);

  const load = useCallback(async (pageNo = 1) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/reports/logbook', {
        params: { from, to, department: department === 'All' ? undefined : department, page: pageNo, limit: PAGE_SIZE },
      });
      setData(res.data.data);
      setPage(pageNo);
    } catch (err) {
      setData(null);
      setError(err.response?.data?.message || "Couldn't load the logbook.");
    } finally {
      setLoading(false);
    }
  }, [from, to, department]);
  useEffect(() => { load(1); }, [load]);

  // Printed once the full range is in hand and drawn; then the print is logged.
  useEffect(() => {
    if (!printing || !printRef.current) return;
    printReport(printRef.current);
    api.post('/reports/logbook/printed', {
      from, to, department: department === 'All' ? null : department, lines: printing.lines.length,
    }).catch(() => {});
    setPrinting(null);
  }, [printing, from, to, department]);

  const print = async () => {
    try {
      const res = await api.get('/reports/logbook/all', {
        params: { from, to, department: department === 'All' ? undefined : department },
      });
      setPrinting(res.data.data);
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't prepare the logbook for printing.");
    }
  };

  const params = { from, to, ...(department === 'All' ? {} : { department }) };
  const lines = data?.lines || [];

  return (
    <div data-testid="logbook">
      <Toolbar attached>
        <div className="grid w-full grid-cols-1 gap-1.5 sm:flex sm:w-auto sm:items-center sm:gap-2">
          <DateField presets={RANGE_PRESETS.start} value={from} onChange={(e) => setFrom(e.target.value)} containerClassName="w-full sm:w-[9.375rem]" aria-label="Logbook start date" />
          <span className="text-fine text-slate-400">to</span>
          <DateField presets={RANGE_PRESETS.end} value={to} onChange={(e) => setTo(e.target.value)} containerClassName="w-full sm:w-[9.375rem]" aria-label="Logbook end date" />
        </div>
        <Select value={department} onValueChange={setDepartment}>
          <SelectTrigger className="w-full sm:w-44" aria-label="Department"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="All">{allLabel}</SelectItem>
            {offered.length > 1 && offered.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={() => load(1)}>
          <RefreshCw className="h-3.5 w-3.5" />
          Apply
        </Button>
        {canExport && (
          <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
            <Button type="button" variant="outline" size="sm" disabled={loading || !data} onClick={print}>
              <Printer className="h-3.5 w-3.5" />
              Print
            </Button>
            <ExportButton path="/reports/logbook" params={params} fallbackName={`logbook-${from}-${to}.xlsx`} size="sm" />
            <ExportButton path="/reports/logbook" params={params} format="csv" fallbackName={`logbook-${from}-${to}.csv`} size="sm" />
          </div>
        )}
      </Toolbar>
      <Panel className="rounded-t-none border-t-0">
        <PanelBody flush>
          <p className="m-0 border-b border-line px-4 py-2 text-fine text-slate-500" data-testid="logbook-note">
            {data?.note || "From the clinic's own records. This is not an official DOH form."}
          </p>
          {loading && !data ? (
            <SkeletonRows rows={6} />
          ) : error ? (
            <EmptyState tone="error" icon={BookOpen} title="Couldn't load the logbook" description={error} action={<Button variant="outline" size="sm" onClick={() => load(page)}>Try again</Button>} />
          ) : lines.length === 0 ? (
            <EmptyState icon={BookOpen} title="No test performed in this period" description="A line appears once a test's report is released, or an X-ray is marked done." />
          ) : (
            <Table stack>
              <TableHeader>
                <TableRow>
                  <TableHead>Date and time</TableHead>
                  <TableHead>Ticket</TableHead>
                  <TableHead>Patient</TableHead>
                  <TableHead>Test</TableHead>
                  <TableHead>Requesting doctor</TableHead>
                  <TableHead>Came in</TableHead>
                  <TableHead>Released</TableHead>
                  <TableHead>Collected by</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {lines.map((l) => (
                  <TableRow key={l.visitTestId} data-testid="logbook-line">
                    <TableCell label="Date and time" className="text-fine"><DateTime value={l.visitAt} /></TableCell>
                    <TableCell label="Ticket">{l.ticket ? <DataBadge variant="queue">{l.ticket}</DataBadge> : '—'}</TableCell>
                    <TableCell label="Patient" className="text-fine">
                      <span className="font-semibold text-slate-900">{l.patientName}</span>
                      <span className="block text-meta text-slate-500">{ageSex(l)}</span>
                    </TableCell>
                    <TableCell label="Test" className="text-fine">
                      {l.test}
                      <span className="block text-meta text-slate-500">{l.departmentLabel}</span>
                    </TableCell>
                    <TableCell label="Requesting doctor" className="text-fine">{l.doctor || <span className="text-slate-400">Not on file</span>}</TableCell>
                    <TableCell label="Came in" className="text-fine">{CAME_IN[l.cameInAs] || '—'}</TableCell>
                    <TableCell label="Released" className="text-fine">
                      {l.releasedAt ? <DateTime value={l.releasedAt} /> : '—'}
                      <span className="block text-meta text-slate-500">{l.markedDone ? 'Marked done' : 'by'} {l.releasedBy || ''}</span>
                    </TableCell>
                    <TableCell label="Collected by" className="text-fine">
                      {l.collectedAt ? (
                        <>
                          {l.collectedBy}
                          <span className="block text-meta text-slate-500">{l.receiptShown ? 'Receipt shown' : 'No receipt shown'}</span>
                        </>
                      ) : <span className="text-slate-400">Not recorded</span>}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {data && data.total > 0 && (
            <Pagination page={page} totalPages={data.totalPages} total={data.total} pageSize={PAGE_SIZE} onPageChange={(p) => load(p)} />
          )}
        </PanelBody>
      </Panel>

      {printing && (
        <ReportDocument ref={printRef} title="Logbook" startDate={from} endDate={to} scope={printing.departmentLabel} preparedLabel="Export generated by">
          <ReportSection number={1} title={`Tests performed: ${printing.departmentLabel}`} note={printing.note}>
            <ReportTable columns={LOGBOOK_COLUMNS} rows={printing.lines} empty="No test was performed in this period." />
          </ReportSection>
        </ReportDocument>
      )}
    </div>
  );
}

import React, { useEffect, useRef, useState } from 'react';
import { History, Printer } from 'lucide-react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog';
import EmptyState from '../ui/empty-state';
import { SkeletonRows } from '../ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import DateTime from '../ui/date-time';
import { ReportDocument, ReportSection, ReportTable } from '../reports/ReportDocument';
import { LOGBOOK_COLUMNS, ageSex, CAME_IN } from '../../lib/logbook';
import { printReport } from '../../lib/reportPrint';
import { todayStr } from '../../lib/date';
import api from '../../config/api';


/**
 * One patient's finished visits, the logbook's way. [1.203.0] Opened from the patient's name on Patient
 * Records: every test performed, when, who asked for it, who released it and who collected it, in the
 * departments the reader covers. Printed on the same A4 document as the logbook, and the print is logged.
 */
export default function PatientVisitHistory({ patientId, patientName }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [printing, setPrinting] = useState(false);
  const printRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    let live = true;
    setError('');
    api.get(`/reports/logbook/patient/${patientId}`)
      .then((res) => { if (live) setData(res.data.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || "Couldn't load this patient's visit history."); });
    return () => { live = false; };
  }, [open, patientId]);

  useEffect(() => {
    if (!printing || !printRef.current) return;
    printReport(printRef.current);
    api.post('/reports/logbook/printed', { patientId, lines: data?.lines?.length || 0 }).catch(() => {});
    setPrinting(false);
  }, [printing, patientId, data]);

  const lines = data?.lines || [];
  const oldest = lines.length ? String(lines[lines.length - 1].visitAt || '').slice(0, 10) : todayStr();
  return (
    <>
      <Button type="button" variant="outline" size="xs" data-testid="patient-visit-history" onClick={() => setOpen(true)}>
        <History className="h-3 w-3" />
        Visit history
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Visit history: {patientName}</DialogTitle>
            <DialogDescription>{data?.note || "From the clinic's own records. This is not an official DOH form."}</DialogDescription>
          </DialogHeader>
          {error ? (
            <EmptyState tone="error" icon={History} title="Couldn't load the visit history" description={error} compact />
          ) : !data ? (
            <SkeletonRows rows={4} />
          ) : lines.length === 0 ? (
            <EmptyState icon={History} title="No finished visit yet" description="A test appears here once its report is released, or an X-ray is marked done." compact />
          ) : (
            <div className="max-h-[60vh] overflow-y-auto">
              <VisitHistoryTable lines={lines} />
            </div>
          )}
          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <Button type="button" variant="outline" disabled={lines.length === 0} onClick={() => setPrinting(true)}>
              <Printer className="h-3.5 w-3.5" />
              Print
            </Button>
            <Button type="button" onClick={() => setOpen(false)}>Close</Button>
          </div>
        </DialogContent>
      </Dialog>
      {printing && (
        <ReportDocument ref={printRef} title={`Visit history: ${patientName}`} startDate={oldest} endDate={todayStr()}>
          <ReportSection number={1} title={`${patientName}${lines[0] ? ` (${ageSex(lines[0])})` : ''}`} note={data?.note}>
            <ReportTable columns={LOGBOOK_COLUMNS.filter((c) => c.key !== 'patientName' && c.key !== 'ticket')} rows={lines} />
          </ReportSection>
        </ReportDocument>
      )}
    </>
  );
}

/** The lines themselves: tests and dates, never a finding or a file. */
function VisitHistoryTable({ lines }) {
  return (
    <Table stack>
      <TableHeader>
        <TableRow>
          <TableHead>Date and time</TableHead>
          <TableHead>Test</TableHead>
          <TableHead>Requesting doctor</TableHead>
          <TableHead>Came in</TableHead>
          <TableHead>Released</TableHead>
          <TableHead>Collected by</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((l) => (
          <TableRow key={l.visitTestId} data-testid="visit-history-line">
            <TableCell label="Date and time" className="text-fine"><DateTime value={l.visitAt} /></TableCell>
            <TableCell label="Test" className="text-fine">{l.test}<span className="block text-meta text-slate-500">{l.departmentLabel}</span></TableCell>
            <TableCell label="Requesting doctor" className="text-fine">{l.doctor || <span className="text-slate-400">Not on file</span>}</TableCell>
            <TableCell label="Came in" className="text-fine">{CAME_IN[l.cameInAs] || '—'}</TableCell>
            <TableCell label="Released" className="text-fine">
              {l.releasedAt ? <DateTime value={l.releasedAt} /> : '—'}
              <span className="block text-meta text-slate-500">{l.markedDone ? 'Marked done' : 'by'} {l.releasedBy || ''}</span>
            </TableCell>
            <TableCell label="Collected by" className="text-fine">{l.collectedAt ? l.collectedBy : <span className="text-slate-400">Not recorded</span>}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * The same lines, shown under a patient's name on Patient Records for whoever reads the logbook but
 * not visits: a department sees the tests this patient had with it, and when. No report, no file.
 */
export function PatientVisitLines({ id, patientId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setData(null);
    setError('');
    api.get(`/reports/logbook/patient/${patientId}`)
      .then((res) => { if (live) setData(res.data.data); })
      .catch((err) => { if (live) setError(err.response?.data?.message || "Couldn't load this patient's visit history."); });
    return () => { live = false; };
  }, [patientId, attempt]);

  if (error) {
    return (
      <div id={id}>
        <EmptyState
          compact
          tone="error"
          icon={History}
          title="Couldn't load the visit history"
          description={error}
          action={<Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>}
        />
      </div>
    );
  }
  if (!data) return <div id={id} className="p-4"><SkeletonRows rows={2} /></div>;
  const lines = data.lines || [];
  if (lines.length === 0) {
    return (
      <div id={id}>
        <EmptyState compact icon={History} title="No finished visit yet" description="A test appears here once it is finished." />
      </div>
    );
  }
  return (
    <div id={id} data-testid="patient-visit-lines" className="px-4 pb-3 sm:pl-10">
      <VisitHistoryTable lines={lines} />
    </div>
  );
}

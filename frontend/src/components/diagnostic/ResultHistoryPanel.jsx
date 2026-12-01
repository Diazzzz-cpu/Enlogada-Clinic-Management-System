import WithdrawReport from './WithdrawReport';
import RecordCollection from './RecordCollection';
import React from 'react';
import { categoryLabel as categoryLabelFor, issuesReports } from '../../lib/categories';
import { Eye, History, Pencil, Mail, MailCheck, MailX, WifiOff } from 'lucide-react';
import { Button } from '../ui/button';
import { Panel, PanelBody } from '../ui/panel';
import Toolbar, { ToolbarSpacer, SegmentedFilter } from '../ui/toolbar';
import EmptyState from '../ui/empty-state';
import DataBadge from '../ui/data-badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { SearchInput } from '../ui/search-input';
import Pagination from '../ui/pagination';
import { SkeletonRows } from '../ui/skeleton';
import { ConfirmDialog } from '../ui/confirm-dialog';
import { TurnaroundPanel } from '../reports/OperationsPanels';
import { useAuth } from '../../contexts/AuthContext';
import { HISTORY_PAGE_SIZE } from '../../hooks/useDiagnosticWorklist';
import DateTime from '../ui/date-time';

/**
 * Reports this department has already released, and its throughput beside them.
 *
 * Lifted out of DiagnosticDashboard, which rendered both worklist modes and four dialogs
 * from one 847-line file. The props are the hooks this piece reads.
 *
 * [1.79.0] Tidied like the worklist: the shared queue badge, the standard error state, muted ink
 * that clears AA, and a View Report button sized like the buttons beside it.
 */
export default function ResultHistoryPanel({ worklist, entry, operations, onViewResult, delivery }) {
  const categoryLabel = categoryLabelFor(worklist.category);

  // Each action is gated on the permission its own endpoint demands. [1.74.0] An Admin reads every
  // department's history (`results:read`) but holds neither `results:release` (POST /:id/email) nor
  // `results:write` (POST /:id, the amendment), and was offered both: two buttons that could only
  // answer 403. The borrowed-screen rule, CLAUDE.md [1.53.0], one screen further along.
  const { hasPermission } = useAuth();
  const canSend = hasPermission('results:release');
  const canAmend = hasPermission('results:write');

  // One page, searched and counted at the server. [1.128.0] History used to filter and page the
  // last 90 days in hand; a department's released reports are not a handful of tickets.
  const paged = worklist.released;
  const totalPages = worklist.releasedPages;
  // A department that issues no report here lists exams marked done (`NO_REPORT_CATEGORIES`).
  // None does since [1.143.0], but an X-ray marked done while X-ray did [1.129.0] is still on its
  // History: a row with `performed_at` and no `result_id`, so each row is judged by what it holds.
  const reportsHere = issuesReports(worklist.category);
  const columns = reportsHere ? 6 : 5;

  return (
      <>
      <div>
        {/* Search Bar */}
        <Toolbar attached>
          {/* Released and DELIVERED are two different facts, and "not sent" is the pile worth
              having a button for: released reports the patient was never told about. It matters
              most after a mail outage, when the failures are a contiguous block with no other way
              to find them. Filtered at the server, against a partial index. [1.59.0] */}
          {reportsHere && (
            <SegmentedFilter
              ariaLabel="Filter released results by whether the patient was sent them"
              options={[
                { value: 'all', label: 'All' },
                { value: 'unsent', label: 'Not sent' },
                { value: 'sent', label: 'Sent' },
              ]}
              value={worklist.deliveryFilter}
              onChange={worklist.setDeliveryFilter}
            />
          )}
          <ToolbarSpacer />
          <SearchInput
            placeholder="Search patient, test, queue..."
            value={worklist.search}
            onChange={e => worklist.setSearch(e.target.value)}
            containerClassName="w-full sm:w-64"
          />
        </Toolbar>

      {/* Released Results Table (read-only) */}
      <Panel className="overflow-hidden rounded-t-none">
        <PanelBody flush>
          <Table stack>
            <TableHeader sticky>
              <TableRow>
                <TableHead>Queue Ticket</TableHead>
                <TableHead>Patient Name</TableHead>
                <TableHead>Diagnostic Examination</TableHead>
                <TableHead>{reportsHere ? 'Released' : 'Done'}</TableHead>
                {/* Whether the patient was actually TOLD. Released and delivered are two different
                    facts and the screen only ever showed the first, so "has she been sent her
                    result?" had no answer anywhere in the system. [1.59.0] */}
                {reportsHere && <TableHead>Sent to patient</TableHead>}
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {worklist.historyError ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-0">
                    <EmptyState
                      compact
                      tone="error"
                      icon={WifiOff}
                      title="Couldn't load the released results"
                      description="The reports are still in the system; this screen could not read them."
                      action={<Button variant="outline" size="sm" onClick={worklist.refresh}>Try again</Button>}
                    />
                  </TableCell>
                </TableRow>
              ) : worklist.loading ? (
                <SkeletonRows rows={5} columns={columns} />
              ) : paged.length > 0 ? (
                paged.map(test => (
                  <TableRow key={test.visit_test_id} className="hover:bg-slate-50/70 transition-colors">
                    <TableCell label="Queue Ticket" className="py-3.5">
                      <DataBadge variant="queue" label="Queue ticket">{test.queue_number || `VT-${test.visit_test_id}`}</DataBadge>
                    </TableCell>

                    <TableCell label="Patient" className="py-3.5 text-fine font-bold text-slate-900">
                      {test.first_name} {test.last_name}
                    </TableCell>

                    <TableCell label="Examination" className="py-3.5 text-fine font-bold text-slate-800">
                      {test.test_name}
                      {/* A corrected report is not the same document as a first one, and this
                          screen's own description promises "including amended versions" while
                          showing nothing that distinguished them. A v2 read exactly like a v1,
                          so somebody scanning the history could not tell which reports had been
                          re-issued — which is the first thing you want to know when a patient
                          or a referring doctor rings up about one. `version` was already in the
                          payload; nothing displayed it. */}
                      {test.version > 1 && (
                        <span className="ml-1.5 inline-flex items-center rounded-md bg-amber-50 px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide text-amber-800 ring-1 ring-inset ring-amber-200">
                          Amended &middot; v{test.version}
                        </span>
                      )}
                      <span className="block text-meta font-normal text-slate-500">{test.category_name}</span>
                    </TableCell>

                    <TableCell label={reportsHere ? 'Released' : 'Done'} className="py-3.5 text-fine text-slate-600">
                      {test.performed_at ? (
                        <>
                          <DateTime value={test.performed_at} />
                          <span className="block text-meta text-slate-500">
                            {reportsHere ? 'Marked done' : ''}
                            {test.performed_by_first_name && `${reportsHere ? ' by' : 'by'} ${test.performed_by_first_name} ${test.performed_by_last_name}`}
                          </span>
                        </>
                      ) : (
                        <>
                          <DateTime value={test.released_at} />
                          {test.released_by_first_name && (
                            <span className="block text-meta text-slate-500">by {test.released_by_first_name} {test.released_by_last_name}</span>
                          )}
                        </>
                      )}
                    </TableCell>

                    {reportsHere && (
                    <TableCell label="Sent to patient" className="py-3.5 text-fine">
                      {!test.result_id ? (
                        // An X-ray marked done while its department gave results through its own
                        // system [1.129.0]: there is no report here to send.
                        <span className="text-slate-500">No report here; the result was given by the {categoryLabel} department</span>
                      ) : test.purged_at ? (
                        // [1.196.0] Past the clinic's retention period: the record stays, the file does not.
                        <span data-testid="result-purged" className="text-slate-600">
                          No longer kept online · removed <DateTime value={test.purged_at} />
                        </span>
                      ) : test.emailed_at ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-brand-700">
                          <MailCheck className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                          <span>
                            <DateTime value={test.emailed_at} />
                            <span className="block font-normal text-meta text-slate-500">
                              {test.emailed_to}
                              {test.email_count > 1 && ` · sent ${test.email_count}×`}
                            </span>
                          </span>
                        </span>
                      ) : test.release_in_person_only ? (
                        // [1.188.0] Given at the clinic only: never emailed, so not "Not sent".
                        <span data-testid="history-clinic-only" className="inline-flex items-center gap-1.5 text-slate-600">
                          <MailX className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                          Given at the clinic
                        </span>
                      ) : test.patient_email ? (
                        // Released, has an address, not emailed. Since [1.113.0] that is the
                        // normal state: releasing does not email, and the button beside this sends
                        // it when the patient asks.
                        <span className="inline-flex items-center gap-1.5 text-slate-600">
                          <Mail className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                          Not sent
                        </span>
                      ) : (
                        // Most walk-ins. Not a fault — a patient registered at the counter has no
                        // account, so there is nowhere to send. Saying so here stops a technician
                        // pressing a button that can only ever refuse.
                        <span className="inline-flex items-center gap-1.5 text-slate-500">
                          <MailX className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                          No email on file
                        </span>
                      )}
                      {/* [1.202.0] Handed over at the clinic: who collected it, and whether the receipt was shown. */}
                      {test.collected_at && (
                        <span data-testid="history-collected" className="mt-1 block text-meta text-slate-600">
                          Collected by {test.collected_by_patient ? 'the patient' : test.collected_by_name}
                          {test.collected_receipt_shown ? ', receipt shown' : ', no receipt shown'} · <DateTime value={test.collected_at} />
                          {/* [1.204.0] Corrected: the entry it replaced is in the Activity Log. */}
                          {test.collected_corrected_at && (
                            <span data-testid="history-collected-corrected"> · corrected <DateTime value={test.collected_corrected_at} /></span>
                          )}
                        </span>
                      )}
                    </TableCell>
                    )}

                    <TableCell className="py-3.5 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {test.result_id && !test.purged_at && (
                          <Button onClick={() => onViewResult(test)} variant="outline" size="xs">
                            <Eye className="h-3 w-3" />
                            <span>View Report</span>
                          </Button>
                        )}
                        {canSend && reportsHere && test.result_id && !test.purged_at && !test.release_in_person_only && (
                          <Button
                            onClick={() => delivery.requestSend(test)}
                            variant="outline"
                            size="xs"
                            loading={delivery.sendingId === test.visit_test_id}
                            disabled={!test.patient_email}
                            title={test.patient_email
                              ? `Send this report to ${test.patient_email}`
                              : 'This patient has no email address on file. Add one in Patient Records first.'}
                          >
                            <Mail className="h-3 w-3" />
                            <span>{test.emailed_at ? 'Send again' : 'Email'}</span>
                          </Button>
                        )}
                        {canAmend && reportsHere && test.result_id && (
                          <Button
                            onClick={() => entry.openForEdit(test)}
                            variant="outline"
                            size="xs"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>Edit</span>
                          </Button>
                        )}
                        {/* [1.204.0] Recorded once, then corrected with a reason (the same button, in its other mode). */}
                        {canSend && reportsHere && test.result_id && !test.purged_at && (
                          <RecordCollection test={test} onDone={worklist.refresh} />
                        )}
                        {canSend && reportsHere && test.result_id && (
                          <WithdrawReport test={test} onDone={worklist.refresh} />
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={columns} className="p-0">
                    <EmptyState
                      icon={History}
                      title={
                        worklist.search
                          ? 'Nothing matches that search'
                          : worklist.deliveryFilter === 'unsent'
                            ? 'Every released report has reached its patient'
                            : worklist.deliveryFilter === 'sent'
                              ? 'No sends recorded yet'
                              : reportsHere ? `No released ${categoryLabel} results yet` : `No ${categoryLabel} exams done yet`
                      }
                      description={
                        worklist.search
                          ? 'Try a surname, a test name, or a queue ticket number.'
                          : worklist.deliveryFilter === 'unsent'
                            ? 'Nothing is waiting to be sent.'
                            : worklist.deliveryFilter === 'sent'
                              ? 'Reports released before this was recorded show as unsent — that means unknown, not that the patient was never told.'
                              : reportsHere
                                ? 'A report appears here once it is authorized and released from the worklist.'
                                : 'An exam appears here once it has been marked done on the worklist.'
                      }
                    />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </PanelBody>
        <Pagination
          page={worklist.historyPage}
          totalPages={totalPages}
          onPageChange={worklist.setHistoryPage}
          total={worklist.releasedTotal} pageSize={HISTORY_PAGE_SIZE}
        />
      </Panel>

      {/* Turnaround for this department. The worklist counts what is waiting; this is the
          only place that says how long the waiting takes. */}
      <div className="mt-4">
        <TurnaroundPanel
          diagnostics={operations.report?.diagnostics}
          loading={operations.loading}
          error={operations.error}
          onRetry={operations.refresh}
          title="Your turnaround"
          description="From payment to released report, last 7 days"
        />
      </div>
      </div>

      {/* Asked before sending, because a report reaching a patient is not an undoable click —
          and on a re-send the patient has already had one copy, so a second arriving
          unexpectedly is its own small alarm. */}
      <ConfirmDialog
        open={Boolean(delivery.confirming)}
        onOpenChange={(open) => { if (!open) delivery.dismissSend(); }}
        title={delivery.confirming?.emailed_at ? 'Send this report again?' : 'Email this report?'}
        description={delivery.confirming
          ? `${delivery.confirming.test_name} for ${delivery.confirming.first_name} ${delivery.confirming.last_name} will be sent to ${delivery.confirming.patient_email}.`
          : ''}
        confirmLabel="Send"
        loading={Boolean(delivery.sendingId)}
        onConfirm={delivery.confirmSend}
      />
      </>
  );
}

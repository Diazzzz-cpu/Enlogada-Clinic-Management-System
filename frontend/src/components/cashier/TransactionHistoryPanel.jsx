import React from 'react';
import { ExternalLink, History, Printer, Receipt, RefreshCw } from 'lucide-react';
import { Button } from '../ui/button';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import Toolbar, { SegmentedFilter } from '../ui/toolbar';
import { SearchInput } from '../ui/search-input';
import EmptyState from '../ui/empty-state';
import { Badge } from '../ui/badge';
import { COUNTER_PAYMENT_METHODS } from '../../lib/paymentMethods';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { StatusBadge } from '../ui/status-badge';
import { SkeletonRows } from '../ui/skeleton';
import Pagination from '../ui/pagination';
import { formatCurrency } from '../../lib/currency';
import { isCrossDayReversal } from '../../lib/collections';
import { BillingTotalsPanel, SalesByServicePanel } from '../reports/OperationsPanels';
import { HISTORY_PAGE_SIZE } from '../../hooks/useTransactionHistory';
import { DateField, RANGE_PRESETS } from '../ui/date-field';
import DataBadge from '../ui/data-badge';
import DateTime from '../ui/date-time';
import RefundAction from './RefundAction';

/**
 * Receipts issued over a chosen range, for the daily cash-up.
 *
 * Lifted out of CashierDashboard, which rendered the whole till, the queue beside it and
 * the transaction log from one 971-line file. The props are the hooks this piece reads —
 * listed rather than reached for, so its dependencies are visible at the top.
 */
export default function TransactionHistoryPanel({ history, receipt, operations }) {
  return (
      <div>
        <Toolbar attached>
          {/* The range is one unit: on a phone each date has a full-width row of its own with "to" between
              them [1.174.0]: two to a row left a date field narrower than its date, and the calendar
              button covered the year. Loose in the toolbar, "to" dangled at the end of a line. */}
          <div className="grid w-full grid-cols-1 gap-1.5 sm:flex sm:w-auto sm:items-center sm:gap-2">
            <DateField presets={RANGE_PRESETS.start} value={history.startDate} onChange={e => history.setStartDate(e.target.value)} containerClassName="w-full sm:w-[9.375rem]" aria-label="History start date" />
            <span className="text-fine text-slate-400">to</span>
            <DateField presets={RANGE_PRESETS.end} value={history.endDate} onChange={e => history.setEndDate(e.target.value)} containerClassName="w-full sm:w-[9.375rem]" aria-label="History end date" />
          </div>
          <Button variant="outline" onClick={() => history.reload()}>
            <RefreshCw className="h-3.5 w-3.5" />
            Apply
          </Button>
          {/* One box for three things — a receipt number off the printed slip, a patient's
              surname, or the GCash reference read out over the phone. Making the reader pick the
              right field first is how a lookup fails for someone who has the right information.
              Enter submits, so the keyboard path works without reaching for Apply. */}
          <SearchInput
            placeholder="Receipt, name, ref."
            value={history.search}
            onChange={(e) => history.setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') history.reload(); }}
            containerClassName="w-full sm:w-60"
            aria-label="Search receipts"
          />
        </Toolbar>

        {/* The Payment Method column has been on this table since [1.0.0] with no way to ask for
            one. Reconciling a drawer is exactly that question — "what came in as cash?" — and
            without it the cashier counts by eye down a paged list.

            The server has accepted `method` all along; nothing on screen ever sent it — and it
            already narrows the peso totals to match, which is the point. A method IS a partition
            of the drawer: "Cash collected ₱4,200" against the cash filter is the figure being
            counted. That is why `search` deliberately does not narrow the totals and this does —
            a name typed to find one receipt is a lookup, not a slice of the day. */}
        <Toolbar attached className="rounded-t-none border-t-0">
          <SegmentedFilter
            ariaLabel="Filter receipts by payment method"
            options={['All', ...COUNTER_PAYMENT_METHODS].map(m => ({
              value: m, label: m === 'All' ? 'All methods' : m,
            }))}
            value={history.method}
            onChange={history.setMethod}
          />
        </Toolbar>

        <Panel className="overflow-hidden rounded-t-none">
          {/* Deliberately not "Payment History" — that exact string is the Client's own
              payments panel, which payment.spec.js anchors on by text. Two screens sharing a
              heading is how a text-based selector starts matching the wrong thing. */}
          <PanelHeader title="Completed Transactions" description="Receipts issued in this range" icon={History} />
          <PanelBody flush>
            {/* Seven columns at the width of a laptop: the inner ones sit closer, or Reprint is cut off. */}
            <Table stack className="sm:[&_td:not(:first-child):not(:last-child)]:px-2.5 sm:[&_th:not(:first-child):not(:last-child)]:px-2.5">
              <TableHeader sticky>
                <TableRow>
                  <TableHead>Receipt #</TableHead>
                  <TableHead>Patient Name</TableHead>
                  {/* The reference number moved under the payment method it belongs to. As its
                      own column it was empty on every cash row — which is most of them — so a
                      whole column of dashes was taking the width that made the receipt number
                      and the timestamp each wrap onto two lines. A GCash reference is a
                      property of the GCash payment, not a separate fact about the receipt. */}
                  <TableHead>Payment Method</TableHead>
                  <TableHead className="text-right">Amount Paid</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Date & Time</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.error ? (
                  <TableRow>
                    <TableCell colSpan={7} className="text-center py-6 text-xs text-rose-600 font-semibold">
                      {history.error}{' '}
                      <button
                        type="button"
                        onClick={() => history.reload()}
                        className="underline font-bold border-0 bg-transparent cursor-pointer text-rose-700"
                      >
                        Retry
                      </button>
                    </TableCell>
                  </TableRow>
                ) : history.loading ? (
                  <SkeletonRows rows={6} columns={7} />
                ) : history.transactions.length > 0 ? (
                  history.transactions.map(t => (
                    <TableRow key={t.id}>
                      <TableCell label="Receipt #" className="whitespace-nowrap">
                        <DataBadge variant="receipt" label="Receipt number" copyable>{t.receipt_number || `OR-${t.id}`}</DataBadge>
                      </TableCell>
                      <TableCell label="Patient" className="font-semibold text-slate-900">{t.patient_first_name} {t.patient_last_name}</TableCell>
                      <TableCell label="Method">
                        <Badge variant="outline" className="text-slate-600">{t.payment_method}</Badge>
                        {t.reference_number && (
                          <DataBadge variant="reference" label="Payment reference" className="mt-1">{t.reference_number}</DataBadge>
                        )}
                      </TableCell>
                      <TableCell
                        label="Amount"
                        className={`text-right font-semibold tabular-nums ${
                          (t.payment_status || 'Paid') === 'Paid'
                            ? 'text-emerald-700'
                            : 'text-slate-400 line-through'
                        }`}
                      >
                        {formatCurrency(t.amount)}
                        {/* [1.155.0] Part of it went back: the receipt is still paid, for the rest. */}
                        {t.payment_status === 'Paid' && Number(t.refunded_amount) > 0 && (
                          <span data-testid="receipt-part-refunded" className="mt-0.5 block text-fine font-semibold text-rose-600">
                            {formatCurrency(t.refunded_amount)} refunded
                          </span>
                        )}
                      </TableCell>
                      <TableCell label="Status">
                        <StatusBadge status={t.payment_status || 'Paid'} />
                        {/* When it was reversed, and why. [1.30.0] The reason was required on
                            every reversal since [1.26.0] and then read back nowhere in the app —
                            written into the audit trail and invisible on the one screen where
                            somebody asks "what is this". The date is new: a reversal only got one
                            of its own in [1.30.0], and without it a row here cannot say whether
                            it belongs to this range's takings or only to its reversals. */}
                        {t.refunded_at && (
                          <span className="mt-1 block whitespace-nowrap text-fine font-semibold text-rose-600">
                            <DateTime value={t.refunded_at} />
                          </span>
                        )}
                        {t.refund_reason && (
                          <span className="mt-0.5 block max-w-[24ch] text-fine text-slate-500">
                            {t.refund_reason}
                          </span>
                        )}
                      </TableCell>
                      <TableCell label="Paid at" className="text-right text-fine text-slate-500">
                        <DateTime value={t.paid_at} />
                        {/* The case the log could not represent before this range matched on
                            either date: taken on one day, reversed on another. Flagged because
                            the two readings of such a row are opposites — it is in this range's
                            reversals but not in its takings — and nothing else on the row says
                            so. */}
                        {isCrossDayReversal(t) && (
                          <span className="mt-0.5 block text-fine text-slate-400">
                            {t.counted_in_collected === false
                              ? 'taken earlier — not in this range'
                              : 'reversed on a later day'}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {/* Two different jobs, so two buttons. Reprint opens the dialog in
                              place — fastest when the patient is standing at the counter. Open
                              gives the receipt its own tab, which is what you want when you need
                              to keep it up beside the till, or send the link to someone. */}
                          {t.receipt_number && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() => window.open(`?receipt=${encodeURIComponent(t.receipt_number)}`, '_blank', 'noopener')}
                              title="Open this receipt in a new tab"
                            >
                              <ExternalLink className="h-3 w-3" />
                              Open
                            </Button>
                          )}
                          <Button type="button" variant="outline" size="xs" onClick={() => receipt.reprint(t)}>
                            <Printer className="h-3 w-3" />
                            Reprint
                          </Button>
                          <RefundAction transaction={t} onDone={() => history.reload()} />
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                ) : (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={7} className="p-0">
                      <EmptyState
                        icon={Receipt}
                        title="No payments in this date range"
                        description="Widen the dates above."
                      />
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </PanelBody>
          <Pagination
            page={history.page}
            totalPages={history.totalPages}
            onPageChange={(next) => history.goToPage(next)}
            total={history.total}
            pageSize={HISTORY_PAGE_SIZE}
          />
        </Panel>

        {/* Sales analysis, under the receipt log rather than on the till.
            The cashier had four figures — collected, cash, e-wallet, receipts — and no way to
            answer "which service is actually earning" or "how much did we give away in
            statutory discounts this week". These are the same panels the Admin roll-up shows,
            so a question asked upward is answered from the same numbers.

            The same dates as the receipt list above. [1.74.0] They had their own fixed 7 days
            while the header said "in this range", so the two halves of one screen disagreed about
            the same day's money with nothing to say why. Pick a week above to see the week. */}
        <div className="mt-4 space-y-4">
          <BillingTotalsPanel
            billing={operations.report?.billing}
            loading={operations.loading}
            error={operations.error}
            onRetry={operations.refresh}
          />
          {/* One request feeds both panels, so a failure is shown once, on Takings above. */}
          {!operations.error && (
            <SalesByServicePanel
              billing={operations.report?.billing}
              loading={operations.loading}
              limit={10}
            />
          )}
        </div>
      </div>
  );
}

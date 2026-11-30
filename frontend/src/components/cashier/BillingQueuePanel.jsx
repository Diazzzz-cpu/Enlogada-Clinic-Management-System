import React from 'react';
import { AlertCircle, ArrowUpDown, Inbox, Receipt } from 'lucide-react';
import { Button } from '../ui/button';
import { Panel, PanelHeader } from '../ui/panel';
import EmptyState from '../ui/empty-state';
import { Badge } from '../ui/badge';
import { SearchInput } from '../ui/search-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import WaitBadge from '../ui/wait-badge';
import { SkeletonList } from '../ui/skeleton';
import DataBadge from '../ui/data-badge';
import PriorityBadge from '../ui/priority-badge';

/**
 * Below `lg` the bill is under the queue, not beside it, so picking a patient changed something
 * the cashier could not see: on a phone the bill began 1,400 px further down. Bring it into view
 * once it has loaded. Instantly for someone who asked for reduced motion. [1.174.0]
 */
function revealBillBelowQueue() {
  if (typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() => {
    document.getElementById('checkout-terminal')?.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
  });
}

/**
 * Tickets waiting to be charged, and picking one up.
 *
 * Lifted out of CashierDashboard, which rendered the whole till, the queue beside it and
 * the transaction log from one 971-line file. The props are the hooks this piece reads —
 * listed rather than reached for, so its dependencies are visible at the top.
 */
export default function BillingQueuePanel({ queue, checkout }) {
  return (
        <div className="lg:col-span-5">
          <Panel className="overflow-hidden">
            <PanelHeader
              title="Waiting to pay"
              icon={Receipt}
              actions={
                !(queue.queueError || queue.collectionsError) && (
                  <Badge variant="outline" className="border-brand-200 bg-brand-50 text-brand-700">
                    {queue.visits.length} waiting
                  </Badge>
                )
              }
            />

            {/* Filters sit in a sunken well rather than loose in the panel body, so the list
                below reads as the panel's content and these read as controls over it. */}
            <div className="space-y-2 border-b border-line bg-slate-50/70 p-3">
              <SearchInput
                placeholder="Search ticket # or name..."
                value={queue.searchQuery}
                onChange={e => queue.setSearchQuery(e.target.value)}
              />

              <div className="flex flex-wrap items-center gap-2">
                <Select value={queue.typeFilter} onValueChange={queue.setTypeFilter}>
                  <SelectTrigger className="min-w-[8rem] flex-1" aria-label="Filter the billing queue by patient type">
                    <SelectValue placeholder="Patient Type" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="All">All Types</SelectItem>
                    {queue.patientTypes.map(t => (
                      <SelectItem key={t.id} value={t.name}>{t.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => queue.setSortOrder(o => (o === 'oldest' ? 'newest' : 'oldest'))}
                  title="Toggle sort order"
                >
                  <ArrowUpDown className="h-3.5 w-3.5" />
                  {queue.sortOrder === 'oldest' ? 'Oldest first' : 'Newest first'}
                </Button>
              </div>
            </div>

            {/* Its own scroll only beside the terminal. On a phone the page already scrolls, and a list
                scrolling inside it trapped the thumb in one or the other. */}
            <div className="space-y-2 p-3 lg:max-h-[520px] lg:overflow-y-auto">
              {/* Before the empty state, not after it. [1.74.0] A failed fetch left the list empty
                  and fell through to "Nothing awaiting payment" — sending the cashier to ask the
                  front desk why nobody was coming, while the server was the one not answering.
                  A failed receipts fetch counts too: without today's receipts the list cannot tell
                  a paid ticket from an unpaid one. */}
              {queue.queueError || queue.collectionsError ? (
                <EmptyState
                  compact
                  tone="error"
                  icon={AlertCircle}
                  title="Couldn't load the billing queue"
                  description={queue.queueError || "Today's receipts didn't load, so this list can't tell who has already paid."}
                  action={
                    <Button variant="outline" size="sm" onClick={queue.refresh}>
                      Try again
                    </Button>
                  }
                />
              ) : queue.loading ? (
                <SkeletonList rows={4} />
              ) : queue.visits.length > 0 ? (
                queue.visits.map(visit => {
                  const isSelected = checkout.selectedVisit?.id === visit.id;
                  return (
                    // A button, not a div with onClick. This is how a cashier picks the visit
                    // they are about to take money for; it has to be reachable by keyboard and
                    // announce its selected state.
                    <div
                      key={visit.id}
                      className={`overflow-hidden rounded-lg border transition-colors ${
                        isSelected
                          ? 'border-brand-400 bg-brand-50 ring-1 ring-brand-400'
                          : 'border-line bg-surface hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                    <button
                      type="button"
                      onClick={async () => { if (await checkout.select(visit)) revealBillBelowQueue(); }}
                      aria-pressed={isSelected}
                      className="w-full cursor-pointer border-0 bg-transparent p-3 text-left"
                    >
                      {/* The badges go under the name on a phone. Beside it they never shrink, so
                          the name was the one cut: "Marites Dagond…". */}
                      <span className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                        <span className="min-w-0">
                          <span className="block break-words text-note font-semibold text-slate-900">{visit.first_name} {visit.last_name}</span>
                          {/* A booking has no ticket until it is checked in [1.92.0]; an internal id in its place read as test data. [1.125.0] */}
                          {visit.queue_number
                            ? <DataBadge variant="patient" label="Queue ticket" className="block">{visit.queue_number}</DataBadge>
                            : <span className="block whitespace-nowrap text-fine text-slate-500">Not checked in</span>}
                          <PriorityBadge reason={visit.priority_reason} note={visit.asap_reason} className="mt-1" />
                        </span>
                        <span className="flex flex-wrap items-center gap-1 sm:flex-shrink-0 sm:flex-col sm:items-end">
                          <span className="flex items-center gap-1">
                            <Badge variant="outline" className={visit.visit_type === 'Walk in' ? 'text-slate-600' : 'border-indigo-200 bg-indigo-50 text-indigo-700'}>
                              {visit.visit_type}
                            </Badge>
                            <Badge variant="outline" className="border-amber-200 bg-amber-50 text-amber-800">
                              {visit.patient_type_name || 'Self Pay'}
                            </Badge>
                          </span>
                          <WaitBadge since={visit.created_at} />
                        </span>
                      </span>
                      <span className="mt-2 flex items-center justify-between border-t border-line-soft pt-2 text-fine">
                        <span className="text-slate-500">{visit.tests?.length || 0} diagnostic item{visit.tests?.length === 1 ? '' : 's'}</span>
                        <span className={`font-semibold ${isSelected ? 'text-brand-700' : 'text-slate-400'}`}>
                          {isSelected ? (
                            // The bill is beside the queue only from `lg`; below it, it is under it.
                            <>
                              <span className="lg:hidden">Bill open below</span>
                              <span className="hidden lg:inline">Bill open on the right</span>
                            </>
                          ) : 'Open bill →'}
                        </span>
                      </span>
                    </button>
                    </div>
                  );
                })
              ) : (
                /* "Nothing awaiting payment" is false when seven people are waiting and the
                   search simply matched none of them — and it sends the cashier looking for
                   Reception instead of clearing their own filter. The two situations get
                   different words, as they do on every other queue in the app. */
                <EmptyState
                  compact
                  icon={Inbox}
                  title={(queue.searchQuery || queue.typeFilter !== 'All') ? 'No tickets match this filter' : 'Nothing awaiting payment'}
                  description={(queue.searchQuery || queue.typeFilter !== 'All')
                    ? 'Clear the search or choose All Types to see the whole queue.'
                    : 'A patient appears here once the front desk has added their tests.'}
                />
              )}
            </div>
          </Panel>
        </div>
  );
}

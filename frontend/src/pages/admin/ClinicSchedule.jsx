import React, { useCallback, useEffect, useMemo, useState } from 'react';
import PageHeader from '../../components/ui/page-header';
import { Panel, PanelHeader, PanelBody } from '../../components/ui/panel';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Badge } from '../../components/ui/badge';
import EmptyState from '../../components/ui/empty-state';
import LoadingState from '../../components/ui/loading-state';
import { DateField } from '../../components/ui/date-field';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import { CalendarCog, CalendarX2, RefreshCw, Plus, Trash2, AlertTriangle, Users } from 'lucide-react';
import AffectedBookingsDialog from '../../components/admin/AffectedBookingsDialog';
import BookingMinutesPanel from '../../components/admin/BookingMinutesPanel';
import { windowsForDay, minuteOf } from '../../lib/arrivalWindows';
import api from '../../config/api';
import { toastSuccess, toastError } from '../../lib/toast';
import { todayStr, formatTime12 } from '../../lib/date';

/**
 * When the clinic is open, and how many patients an hour it can take. [1.57.0]
 *
 * `clinic_operating_hours` had existed since the first release and booking had always read it, but
 * nothing could WRITE it — no route, no screen. The clinic's hours, its slot length and its
 * per-slot capacity could be changed only by someone with a database client, which in practice
 * meant they were never changed at all.
 *
 * Two panels, because there are two genuinely different questions:
 *
 *   THE USUAL WEEK   what the clinic does most weeks. Editing Thursday changes every Thursday.
 *   SPECIFIC DATES   what it does on one day instead — a holiday, a day short-staffed.
 *
 * Keeping them apart is the whole point. The mistake this screen exists to prevent is closing next
 * Thursday by editing the Thursday row, and closing every Thursday from now on.
 */

const hhmm = (t) => (t ? String(t).slice(0, 5) : '');

const draftFrom = (day) => ({
  isOpen: day.is_open,
  openTime: hhmm(day.open_time) || '08:00',
  closeTime: hhmm(day.close_time) || '17:00',
  slotIntervalMinutes: day.slot_interval_minutes,
  maxConcurrentBookings: day.max_concurrent_bookings,
});

/** One weekday, edited in place. Saved per row, so a half-finished Friday cannot ruin Monday. */
function DayRow({ day, onSave, onShowBookings, saving, settings }) {
  const [draft, setDraft] = useState(() => draftFrom(day));

  // Follow the server after a save or a reload, so the row shows what was actually stored rather
  // than what was typed — they differ whenever the server normalises something.
  useEffect(() => { setDraft(draftFrom(day)); }, [day]);

  const dirty = draft.isOpen !== day.is_open
    || (draft.isOpen && (
      draft.openTime !== hhmm(day.open_time)
      || draft.closeTime !== hhmm(day.close_time)
      || Number(draft.slotIntervalMinutes) !== Number(day.slot_interval_minutes)
      || Number(draft.maxConcurrentBookings) !== Number(day.max_concurrent_bookings)
    ));

  // [1.192.0] The arrival windows these hours give, as the server cuts them (lib/arrivalWindows.js).
  // A booking is for a window; the slot length and the per-slot count no longer decide anything.
  const windows = useMemo(() => {
    if (!draft.isOpen) return [];
    return windowsForDay({
      openMinutes: minuteOf(draft.openTime), closeMinutes: minuteOf(draft.closeTime),
      windowMinutes: settings?.windowMinutes, lunchStart: minuteOf(settings?.lunchStart), lunchEnd: minuteOf(settings?.lunchEnd),
    });
  }, [draft, settings]);
  const takesBookings = Number(draft.maxConcurrentBookings) > 0;

  return (
    <TableRow data-testid={`schedule-day-${day.day_of_week}`}>
      <TableCell label="Day" className="font-bold text-slate-900">{day.day_name}</TableCell>
      <TableCell label="Status">
        <label className="flex cursor-pointer items-center gap-2 text-fine font-semibold text-slate-600">
          <input
            type="checkbox"
            checked={draft.isOpen}
            onChange={(e) => setDraft((d) => ({ ...d, isOpen: e.target.checked }))}
            className="h-4 w-4 cursor-pointer accent-brand-500"
            aria-label={day.day_name + ' open'}
          />
          {draft.isOpen ? 'Open' : 'Closed'}
        </label>
      </TableCell>
      <TableCell label="Hours">
        {draft.isOpen ? (
          // On a phone card the pair wraps as "07:30 AM" over "to 05:00 PM": "to" stays with the
          // closing time instead of dangling after the opening one.
          <div className="flex flex-wrap items-center justify-end gap-1.5 sm:justify-start 2xl:flex-nowrap">
            <Input
              type="time" value={draft.openTime} aria-label={day.day_name + ' opening time'}
              onChange={(e) => setDraft((d) => ({ ...d, openTime: e.target.value }))}
              className="w-[8.5rem] sm:w-28"
            />
            <span className="flex items-center gap-1.5">
              <span className="text-fine text-slate-400">to</span>
              <Input
                type="time" value={draft.closeTime} aria-label={day.day_name + ' closing time'}
                onChange={(e) => setDraft((d) => ({ ...d, closeTime: e.target.value }))}
                className="w-[8.5rem] sm:w-28"
              />
            </span>
          </div>
        ) : (
          <span className="text-fine text-slate-400">&mdash;</span>
        )}
      </TableCell>
      <TableCell label="Bookings">
        {draft.isOpen ? (
          <label className="flex cursor-pointer items-center gap-2 text-fine font-semibold text-slate-600">
            <input
              type="checkbox"
              checked={takesBookings}
              onChange={(e) => setDraft((d) => ({ ...d, maxConcurrentBookings: e.target.checked ? Math.max(1, Number(day.max_concurrent_bookings) || 1) : 0 }))}
              className="h-4 w-4 cursor-pointer accent-brand-500"
              aria-label={day.day_name + ' takes bookings'}
            />
            {takesBookings ? 'Taken' : 'Walk-ins only'}
          </label>
        ) : <span className="text-fine text-slate-400">&mdash;</span>}
      </TableCell>
      <TableCell label="Arrival windows" className="text-fine tabular-nums text-slate-500" data-testid="schedule-day-windows">
        {draft.isOpen ? `${windows.length} window${windows.length === 1 ? '' : 's'}` : '—'}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex flex-wrap items-center justify-end gap-1">
          {/* Coming bookings these hours leave without a slot, to move one by one. [1.145.0] */}
          <Button
            variant="ghost" size="sm"
            onClick={() => onShowBookings({ day: day.day_of_week, name: day.day_name })}
            aria-label={'Bookings to move on ' + day.day_name + 's'}
          >
            <Users className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant={dirty ? 'default' : 'outline'}
            disabled={!dirty}
            loading={saving}
            onClick={() => onSave(day.day_of_week, draft)}
          >
            Save
          </Button>
        </div>
      </TableCell>
    </TableRow>
  );
}

const BLANK_OVERRIDE = {
  date: '', isOpen: false, openTime: '', closeTime: '',
  slotIntervalMinutes: '', maxConcurrentBookings: '', note: '',
};

export default function ClinicSchedule() {
  const [week, setWeek] = useState([]);
  const [overrides, setOverrides] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [savingDay, setSavingDay] = useState(null);
  const [form, setForm] = useState(BLANK_OVERRIDE);
  const [submitting, setSubmitting] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState(null);
  // The date whose stranded bookings are open for moving. [1.123.0]
  const [bookingsFor, setBookingsFor] = useState(null);
  // The weekday whose stranded bookings are open, after its hours changed. [1.145.0]
  const [weekdayBookings, setWeekdayBookings] = useState(null);
  // [1.192.0] The window length and the lunch gap, to count each weekday's windows.
  const [windowSettings, setWindowSettings] = useState(null);
  useEffect(() => {
    api.get('/schedule/booking-minutes').then((r) => setWindowSettings(r.data.data)).catch(() => setWindowSettings(null));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [w, o] = await Promise.all([
        api.get('/schedule/week'),
        api.get('/schedule/overrides'),
      ]);
      setWeek(w.data.data.week);
      setOverrides(o.data.data.overrides);
    } catch (err) {
      // A failed load must not read as "the clinic has no schedule" — that is a screen telling an
      // administrator something false about their own opening hours.
      setError(err.response?.data?.message || 'Could not load the schedule.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const saveDay = async (dayOfWeek, draft) => {
    setSavingDay(dayOfWeek);
    try {
      const res = await api.put('/schedule/week/' + dayOfWeek, draft);
      const { day, affectedBookings: affected, newlyAffected } = res.data.data;
      // [1.145.0] As with a date: new hours that leave coming bookings without a slot are not a
      // silent success. The newly stranded patients were emailed; the list opens to move them.
      if (affected) {
        toastError(res.data.message, newlyAffected
          ? `${newlyAffected} patient${newlyAffected > 1 ? 's' : ''} with an email on file ${newlyAffected > 1 ? 'were' : 'was'} told.`
          : 'They were outside the hours already.');
        setWeekdayBookings({ day: day.day_of_week, name: day.day_name });
      } else {
        toastSuccess(res.data.message);
      }
      await load();
    } catch (err) {
      toastError(err.response?.data?.message || 'Could not save that day.');
    } finally {
      setSavingDay(null);
    }
  };

  const submitOverride = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await api.put('/schedule/overrides', {
        date: form.date,
        isOpen: form.isOpen,
        // Blank means "keep the weekday's answer", so the field is omitted rather than sent empty.
        // Sending '' would be a request to clear it, which is a different instruction.
        ...(form.isOpen && form.openTime && form.closeTime
          ? { openTime: form.openTime, closeTime: form.closeTime } : {}),
        ...(form.isOpen && form.maxConcurrentBookings !== ''
          ? { maxConcurrentBookings: form.maxConcurrentBookings } : {}),
        note: form.note,
      });
      const affected = res.data.data.affectedBookings;
      // Bookings already on that date are why this cannot be a silent success. [1.123.0] Each
      // patient with an address has been emailed; the list opens so each booking can be moved.
      if (affected) {
        toastError(res.data.message, `${affected} booking${affected > 1 ? 's need' : ' needs'} a new time. Patients with an email on file were told.`);
        setBookingsFor(form.date);
      } else {
        toastSuccess(res.data.message);
      }
      setForm(BLANK_OVERRIDE);
      await load();
    } catch (err) {
      toastError(err.response?.data?.message || 'Could not save that date.');
    } finally {
      setSubmitting(false);
    }
  };

  const removeOverride = async () => {
    const date = pendingRemoval;
    setPendingRemoval(null);
    try {
      const res = await api.delete('/schedule/overrides/' + date);
      toastSuccess(date + ' — ' + res.data.message);
      await load();
    } catch (err) {
      toastError(err.response?.data?.message || 'Could not remove that date.');
    }
  };

  const openDays = week.filter((d) => d.is_open).length;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Clinic Schedule"
        description="When the clinic opens, which days take bookings, and how much of each arrival window is kept for them. Patients see this on the booking calendar."
        actions={
          <Button variant="outline" size="sm" onClick={load} loading={loading}>
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        }
      />

      {error && (
        <EmptyState
          tone="error"
          title="Could not load the schedule"
          description={error}
          action={<Button variant="outline" size="sm" onClick={load}>Try again</Button>}
        />
      )}

      {loading && week.length === 0 ? (
        <LoadingState label="Loading the schedule…" />
      ) : error ? null : (
        <>
          <Panel className="overflow-hidden">
            <PanelHeader
              title="The usual week"
              description={openDays + ' of 7 days open. Changing a row here changes that weekday from now on.'}
              icon={CalendarCog}
            />
            <PanelBody flush>
              {/* Stacked on a phone [1.142.0]: the week was a 1030px row of time inputs in a
                  330px scroller, so editing a day's hours meant dragging sideways past it. */}
              <div className="overflow-x-auto">
                <Table stack>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Day</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Hours</TableHead>
                      <TableHead>Bookings</TableHead>
                      <TableHead>Arrival windows</TableHead>
                      <TableHead className="text-right">&nbsp;</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {week.map((day) => (
                      <DayRow
                        key={day.day_of_week}
                        day={day}
                        saving={savingDay === day.day_of_week}
                        onSave={saveDay}
                        onShowBookings={setWeekdayBookings}
                        settings={windowSettings}
                      />
                    ))}
                  </TableBody>
                </Table>
              </div>
            </PanelBody>
          </Panel>

          <BookingMinutesPanel canEdit />

          {/* No `overflow-hidden` on this Panel, unlike the one above: the date field's calendar
              opens downward out of the form, and with nothing listed below it the card ends half
              way down that calendar and cut it off. The clipping that keeps the table's corners
              rounded lives on the table's own body instead. */}
          <Panel>
            <PanelHeader
              title="Specific dates"
              description="A holiday, or a day the clinic runs short. Overrides only the date named — the weekly pattern is untouched."
              icon={CalendarX2}
            />
            <PanelBody>
              <form onSubmit={submitOverride} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <label htmlFor="override-date" className="field-label">Date</label>
                  <DateField
                    id="override-date"
                    value={form.date}
                    min={todayStr()}
                    required
                    onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))}
                  />
                </div>

                <div className="space-y-1">
                  <span className="field-label">On this date</span>
                  <div className="flex h-10 items-center gap-4">
                    {[
                      { value: false, label: 'Closed' },
                      { value: true, label: 'Open, but different' },
                    ].map((opt) => (
                      <label
                        key={String(opt.value)}
                        className="flex cursor-pointer items-center gap-1.5 text-fine font-semibold text-slate-600"
                      >
                        <input
                          type="radio"
                          name="override-open"
                          checked={form.isOpen === opt.value}
                          onChange={() => setForm((f) => ({ ...f, isOpen: opt.value }))}
                          className="h-3.5 w-3.5 cursor-pointer accent-brand-500"
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                </div>

                {form.isOpen && (
                  <>
                    <div className="space-y-1">
                      <label htmlFor="override-hours" className="field-label">Hours (optional)</label>
                      <div className="flex items-center gap-1.5">
                        <Input
                          id="override-hours" type="time" value={form.openTime}
                          onChange={(e) => setForm((f) => ({ ...f, openTime: e.target.value }))}
                        />
                        <span className="text-fine text-slate-400">to</span>
                        <Input
                          type="time" value={form.closeTime} aria-label="Closing time on this date"
                          onChange={(e) => setForm((f) => ({ ...f, closeTime: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="override-cap" className="field-label">Bookings on this date</label>
                      <select
                        id="override-cap"
                        value={form.maxConcurrentBookings === '' ? '' : Number(form.maxConcurrentBookings) === 0 ? '0' : '1'}
                        onChange={(e) => setForm((f) => ({ ...f, maxConcurrentBookings: e.target.value }))}
                        className="flex h-10 w-full rounded-lg border border-slate-200 bg-surface px-3 text-sm"
                      >
                        <option value="">As usual</option>
                        <option value="0">Walk-ins only</option>
                        <option value="1">Taken</option>
                      </select>
                    </div>
                  </>
                )}

                <div className={form.isOpen ? 'space-y-1 lg:col-span-3' : 'space-y-1'}>
                  <label htmlFor="override-note" className="field-label">
                    {form.isOpen ? 'Reason (optional)' : 'Reason — the patient reads this'}
                  </label>
                  <Input
                    id="override-note" maxLength={200}
                    placeholder={form.isOpen ? 'e.g. One sonographer only' : 'e.g. Holy Week'}
                    value={form.note}
                    onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
                  />
                </div>

                <div className="flex items-end">
                  <Button type="submit" loading={submitting} disabled={!form.date} className="w-full sm:w-auto">
                    <Plus className="h-3.5 w-3.5" />
                    Save date
                  </Button>
                </div>
              </form>

              {!form.isOpen && (
                <p className="mt-2 mb-0 flex items-start gap-1.5 text-micro leading-relaxed text-slate-500">
                  <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" aria-hidden="true" />
                  Give a reason: patients see it on the booking calendar, and a date marked only
                  &ldquo;closed&rdquo; looks like a fault in the website.
                </p>
              )}
            </PanelBody>

            <PanelBody flush className="overflow-hidden rounded-b-xl">
              {overrides.length === 0 ? (
                <EmptyState
                  compact
                  title="No dates set aside"
                  description="Every date follows the weekly pattern above."
                />
              ) : (
                <div className="overflow-x-auto">
                  <Table stack>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Date</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Hours</TableHead>
                        <TableHead>Bookings</TableHead>
                        <TableHead>Reason shown to patients</TableHead>
                        <TableHead>Set by</TableHead>
                        <TableHead className="text-right">&nbsp;</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {overrides.map((o) => (
                        <TableRow key={o.id} data-testid={'schedule-override-' + o.override_date}>
                          <TableCell label="Date" className="font-bold tabular-nums text-slate-900">
                            {o.override_date}
                          </TableCell>
                          <TableCell label="Status">
                            <Badge variant={o.is_open ? 'default' : 'destructive'}>
                              {o.is_open ? 'Open' : 'Closed'}
                            </Badge>
                          </TableCell>
                          <TableCell label="Hours" className="text-fine text-slate-600">
                            {o.open_time
                              ? formatTime12(hhmm(o.open_time)) + ' – ' + formatTime12(hhmm(o.close_time))
                              : <span className="text-slate-400">As usual</span>}
                          </TableCell>
                          <TableCell label="Bookings" className="text-fine text-slate-600">
                            {o.max_concurrent_bookings === null
                              ? <span className="text-slate-400">As usual</span>
                              : Number(o.max_concurrent_bookings) === 0 ? 'Walk-ins only' : 'Taken'}
                          </TableCell>
                          <TableCell label="Reason" className="text-fine text-slate-600">
                            {o.note || <span className="text-slate-400">&mdash;</span>}
                          </TableCell>
                          <TableCell label="Set by" className="text-fine text-slate-500">
                            {o.created_by_first_name
                              ? (o.created_by_first_name + ' ' + (o.created_by_last_name || '')).trim()
                              : '—'}
                          </TableCell>
                          <TableCell className="text-right">
                            {/* Who this date leaves without a slot, to move one by one. [1.123.0] */}
                            {(!o.is_open || o.open_time) && (
                              <Button
                                variant="ghost" size="sm"
                                onClick={() => setBookingsFor(o.override_date)}
                                aria-label={'Bookings to move on ' + o.override_date}
                              >
                                <Users className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            <Button
                              variant="ghost" size="sm"
                              onClick={() => setPendingRemoval(o.override_date)}
                              aria-label={'Remove the override for ' + o.override_date}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </PanelBody>
          </Panel>
        </>
      )}

      <AffectedBookingsDialog date={bookingsFor} onOpenChange={(open) => { if (!open) setBookingsFor(null); }} />
      <AffectedBookingsDialog weekday={weekdayBookings} onOpenChange={(open) => { if (!open) setWeekdayBookings(null); }} />

      <ConfirmDialog
        open={Boolean(pendingRemoval)}
        onOpenChange={(open) => { if (!open) setPendingRemoval(null); }}
        title="Follow the normal schedule again?"
        description={(pendingRemoval || 'This date') + ' will go back to whatever its weekday says, and become bookable again if that weekday is open.'}
        confirmLabel="Remove"
        onConfirm={removeOverride}
      />
    </div>
  );
}

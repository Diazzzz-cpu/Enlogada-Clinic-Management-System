import React, { useCallback, useEffect, useState } from 'react';
import { Panel, PanelHeader, PanelBody } from '../ui/panel';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import EmptyState from '../ui/empty-state';
import LoadingState from '../ui/loading-state';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import api from '../../config/api';
import { toastSuccess } from '../../lib/toast';
import { clock, minuteOf } from '../../lib/arrivalWindows';

const DEPARTMENT_NAMES = { Xray: 'X-Ray' };

/** One department's row: its minutes per window, or empty for the default share. */
function DepartmentRow({ row, canEdit, onSaved }) {
  const [value, setValue] = useState(row.minutesPerWindow == null ? '' : String(row.minutesPerWindow));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setValue(row.minutesPerWindow == null ? '' : String(row.minutesPerWindow)); }, [row.minutesPerWindow]);
  const dirty = value !== (row.minutesPerWindow == null ? '' : String(row.minutesPerWindow));
  const name = DEPARTMENT_NAMES[row.department] || row.department;

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const res = await api.put(`/schedule/booking-minutes/${encodeURIComponent(row.department)}`, { minutesPerWindow: value === '' ? null : Number(value) });
      toastSuccess(value === '' ? `${name}: back to the default share.` : `${name}: ${value} booking minutes per window.`);
      onSaved(res.data.data);
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't save the booking minutes.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <TableRow data-testid="booking-minutes-row" data-department={row.department}>
      <TableCell label="Department" className="font-semibold text-slate-900">{name}</TableCell>
      <TableCell label="Minutes for bookings, per window">
        <div className="flex flex-col gap-1">
          <Input
            type="number" min={0} max={1440} step={1} inputMode="numeric"
            value={value}
            placeholder={String(row.defaultMinutes)}
            disabled={!canEdit || saving}
            aria-label={`${name} booking minutes per window`}
            onChange={(e) => setValue(e.target.value)}
            className="w-24"
          />
          {error && <p className="alert alert-error m-0 text-fine" role="alert">{error}</p>}
        </div>
      </TableCell>
      <TableCell label="In use" className="text-fine text-slate-500">
        {row.minutesPerWindow == null
          ? `Default: ${row.defaultMinutes} minutes`
          : `${row.minutesPerWindow} minutes${row.updatedBy ? `, set by ${row.updatedBy}` : ''}`}
      </TableCell>
      <TableCell className="text-right">
        {canEdit && (
          <Button type="button" size="sm" variant="outline" loading={saving} disabled={!dirty || saving} onClick={save}>Save</Button>
        )}
      </TableCell>
    </TableRow>
  );
}

/**
 * Clinic Schedule: how much of each arrival window each department keeps for bookings. [1.192.0]
 * The rest of the window is for walk-ins, who are never refused for capacity. Empty is the default
 * share of the window; 0 takes no bookings for that department.
 */
export default function BookingMinutesPanel({ canEdit = false }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    setError('');
    try {
      const res = await api.get('/schedule/booking-minutes');
      setView(res.data.data);
    } catch (err) {
      setError(err.response?.data?.message || "Couldn't load the booking minutes.");
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const lunch = view?.lunchStart && view?.lunchEnd
    ? `, with a lunch gap from ${clock(minuteOf(view.lunchStart))} to ${clock(minuteOf(view.lunchEnd))}`
    : '';

  return (
    <Panel className="overflow-hidden" data-testid="booking-minutes">
      <PanelHeader
        title="Booking minutes per arrival window"
        description={view
          ? `Patients book a ${view.windowMinutes / 60 === Math.round(view.windowMinutes / 60) ? `${view.windowMinutes / 60}-hour` : `${view.windowMinutes}-minute`} window${lunch}. Each department keeps this much of every window for bookings, and the rest for walk-ins, who are never turned away for lack of room. Empty uses ${view.bookingSharePercent}% of the window.`
          : 'How much of each window each department keeps for bookings.'}
      />
      <PanelBody flush>
        {error ? (
          <EmptyState tone="error" title="Could not load the booking minutes" description={error} action={<Button type="button" variant="outline" size="sm" onClick={load}>Try again</Button>} />
        ) : !view ? (
          <LoadingState label="Loading the booking minutes" />
        ) : (
          <Table stack>
            <TableHeader>
              <TableRow>
                <TableHead>Department</TableHead>
                <TableHead>Minutes for bookings, per window</TableHead>
                <TableHead>In use</TableHead>
                <TableHead><span className="sr-only">Save</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.departments.map((row) => (
                <DepartmentRow key={row.department} row={row} canEdit={canEdit} onSaved={setView} />
              ))}
            </TableBody>
          </Table>
        )}
      </PanelBody>
    </Panel>
  );
}

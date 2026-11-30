import React, { useCallback, useEffect, useState } from 'react';
import { DateField } from '../ui/date-field';
import api from '../../config/api';
import { todayStr, toDateInput } from '../../lib/date';
import { windowLabel, windowStatusLabel } from '../../lib/arrivalWindows';
import { CalendarX2, Clock, Info } from 'lucide-react';

/** The last date the clinic takes bookings for: 365 days ahead, the server's horizon. [1.124.0] */
const BOOKING_HORIZON_END = () => {
  const d = new Date();
  d.setDate(d.getDate() + 365);
  return toDateInput(d);
};

/** "1 hour", "2 hours", "90 minutes", as the server says it (utils/bookingNotice.js). */
const noticeLabel = (minutes) => (minutes % 60 === 0
  ? `${minutes / 60} hour${minutes === 60 ? '' : 's'}`
  : `${minutes} minutes`);

// How often today's windows are re-read while they are on screen. [1.144.0]
const TODAY_REFRESH_MS = 60 * 1000;

const STATUS_TONE = {
  available: 'text-brand-700',
  almost: 'text-amber-700',
  full: 'text-slate-500',
  not_offered: 'text-slate-500',
  too_long: 'text-slate-500',
};

/**
 * Pick a date, then an ARRIVAL WINDOW the clinic has room in. [1.192.0]
 *
 * The clinic serves patients in order of arrival, so a booking is for a two-hour window ("Come any
 * time from 8:00 AM to 10:00 AM"), not a time. Each window of the day is one large choice saying
 * Available, Almost full or Full, measured against the tests being booked (`testIds`, `packageIds`)
 * or, when moving a booking, against that booking (`appointmentId`). A window a test rules out (a
 * fasting test is morning only) says so instead of offering it.
 *
 * The value it reports is the window's start ("08:00"), which is what the API stores. One control for
 * booking and for moving a booking, so the two can never disagree about which windows are free.
 * `currentTime` marks the window the caller already holds.
 */
const SlotPicker = ({
  date,
  time,
  onDateChange,
  onTimeChange,
  currentDate = null,
  currentTime = null,
  disabled = false,
  minDate = todayStr(),
  label = 'Date',
  testIds = [],
  packageIds = [],
  appointmentId = null,
  // [1.193.0] Told the chosen window's label, for a sentence that says it ("Move to 1:00 PM to 3:00 PM").
  onWindowLabel = null,
  // [1.202.0] Told the chosen window itself (null when none), with when to be there and the tick to give.
  onWindow = null,
  // Bump to force a refetch, after a 409 on submit: the window filled while the form was open.
  refreshKey = 0,
}) => {
  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(false);
  const [dayIsOpen, setDayIsOpen] = useState(true);
  const [note, setNote] = useState('');
  const [duration, setDuration] = useState('');
  const [noticeMinutes, setNoticeMinutes] = useState(null);
  const [error, setError] = useState('');
  const [unavailable, setUnavailable] = useState({});

  const testKey = [...testIds].sort().join(',');
  const packageKey = [...packageIds].sort().join(',');

  const fetchAvailability = useCallback(async (forDate, { quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    setError('');
    try {
      const params = { date: forDate };
      if (appointmentId) params.appointmentId = appointmentId;
      else {
        if (testKey) params.testIds = testKey;
        if (packageKey) params.packageIds = packageKey;
      }
      const res = await api.get('/appointments/availability', { params });
      const data = res.data.data;
      setSlots(data.slots || []);
      setDayIsOpen(data.isOpen !== false);
      setNote(data.note || '');
      setDuration(data.duration || '');
      setNoticeMinutes(data.noticeMinutes ?? null);
    } catch {
      if (quiet) return;
      // Distinguished from "no windows": an empty list after a failed request reads as a fully
      // booked day, which is a different thing to tell a patient than "we could not check".
      setSlots([]);
      setDayIsOpen(true);
      setNote('');
      setError('Could not load the arrival windows. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, [appointmentId, testKey, packageKey]);

  useEffect(() => {
    if (!date) {
      setSlots([]);
      return;
    }
    fetchAvailability(date);
  }, [date, refreshKey, fetchAvailability]);

  const isToday = date === todayStr();
  useEffect(() => {
    if (!isToday) return undefined;
    const timer = setInterval(() => fetchAvailability(date, { quiet: true }), TODAY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [isToday, date, fetchAvailability]);
  const notice = noticeMinutes ? noticeLabel(noticeMinutes) : null;
  const tooSoonToday = isToday && slots.some((s) => s.tooSoon);

  // The clinic's published diary: closed weekdays and dates, greyed before the patient picks one.
  useEffect(() => {
    let cancelled = false;
    api.get('/schedule/public')
      .then((res) => {
        if (cancelled) return;
        const { week = [], upcoming = [] } = res.data.data || {};
        const map = {};
        const closedWeekdays = new Set(week.filter((d) => !d.isOpen).map((d) => d.dayOfWeek));
        if (closedWeekdays.size) {
          const cursor = new Date();
          for (let i = 0; i < 180; i += 1) {
            if (closedWeekdays.has(cursor.getDay())) map[toDateInput(cursor)] = 'Closed';
            cursor.setDate(cursor.getDate() + 1);
          }
        }
        upcoming.forEach((o) => {
          if (o.isOpen) delete map[o.date];
          else map[o.date] = o.note || 'Closed';
        });
        setUnavailable(map);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const chosen = slots.find((s) => s.time === time);
    onWindowLabel?.(chosen ? windowLabel(chosen) : '');
    onWindow?.(chosen || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, time]);

  // A window chosen a moment ago can fill before submit: clear it, so the form never carries a
  // choice the server will refuse.
  useEffect(() => {
    if (!time || slots.length === 0) return;
    const stillFree = slots.some((s) => s.time === time && s.available);
    const isTheOneWeAlreadyHold = date === currentDate && time === currentTime;
    if (!stillFree && !isTheOneWeAlreadyHold) onTimeChange('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slots, time, date, currentDate, currentTime]);

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <label htmlFor="slotpicker-label" className="field-label">{label}</label>
        <DateField id="slotpicker-label"
          value={date || ''}
          min={minDate}
          max={BOOKING_HORIZON_END()}
          unavailable={unavailable}
          disabled={disabled}
          onChange={(e) => onDateChange(e.target.value)}
          required
        />
      </div>

      {date && (
        <div className="space-y-1.5">
          <span className="field-label" id="slotpicker-windows-label">Arrival window</span>

          {loading ? (
            <div className="flex items-center gap-2 py-2 text-fine font-semibold text-slate-400">
              <Clock className="h-3.5 w-3.5 animate-pulse" />
              Loading the arrival windows…
            </div>
          ) : error ? (
            <div role="alert" className="alert alert-error">{error}</div>
          ) : !dayIsOpen ? (
            <div className="alert alert-warning">
              <CalendarX2 />
              <span>
                {note
                  ? `The clinic is closed on this date — ${note}. Please choose another.`
                  : 'The clinic is closed on this date. Please choose another.'}
              </span>
            </div>
          ) : slots.length === 0 ? (
            <div className="py-2 text-fine font-semibold text-slate-400">
              No arrival windows are set for this date.
            </div>
          ) : slots.every((s) => !s.available) && slots.some((s) => s.reason === 'too_long') ? (
            // [1.199.0] A test longer than an arrival window: said as it is, never "full".
            <div className="alert alert-warning" data-testid="slots-too-long">
              <CalendarX2 />
              <span>{slots.find((s) => s.reason === 'too_long').message}</span>
            </div>
          ) : slots.every((s) => !s.available && !(date === currentDate && s.time === currentTime)) ? (
            <div className="alert alert-warning" data-testid="slots-none-left">
              <CalendarX2 />
              <span>
                {tooSoonToday
                  ? `There are no more windows today${notice ? `: booking closes ${notice} before a window opens` : ''}. Please choose another day, or come in as a walk-in.`
                  : note
                    ? `Fully booked on this date — ${note}. Please choose another day, or come in as a walk-in.`
                    : 'Every window on this date is full for these tests. Please choose another day, or come in as a walk-in.'}
              </span>
            </div>
          ) : (
            <>
              {note && (
                <div className="alert alert-info">
                  <Info />
                  <span>{note}</span>
                </div>
              )}
              <div role="group" aria-labelledby="slotpicker-windows-label" className="grid gap-2 sm:grid-cols-2">
                {slots.map((slot) => {
                  const isHeldByUs = date === currentDate && slot.time === currentTime;
                  const selected = time === slot.time;
                  const selectable = slot.available || isHeldByUs;
                  const status = isHeldByUs ? 'Your current window' : windowStatusLabel(slot);
                  return (
                    <button
                      key={slot.time}
                      // The 24-hour start the API speaks, so a test can find the window without
                      // depending on how a clock is rendered. [1.36.0]
                      data-testid={`slot-${slot.time}`}
                      data-status={slot.tooSoon ? 'too_soon' : slot.status || 'available'}
                      type="button"
                      disabled={disabled || !selectable}
                      onClick={() => onTimeChange(slot.time)}
                      aria-pressed={selected}
                      className={`flex min-h-14 cursor-pointer flex-col items-start gap-0.5 rounded-xl border px-3.5 py-2.5 text-left transition-all ${
                        selected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : isHeldByUs
                            ? 'border-brand-300 bg-brand-50 text-brand-800'
                            : selectable
                              ? 'border-gray-200 bg-surface text-slate-800 hover:border-brand-500'
                              : 'cursor-not-allowed border-line bg-gray-100 text-slate-400'
                      }`}
                    >
                      <span className="text-sm font-bold">{windowLabel(slot)}</span>
                      <span className={`text-fine font-semibold ${selected ? 'text-primary-foreground' : STATUS_TONE[slot.status] || 'text-slate-500'}`}>
                        {status}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="m-0 text-micro text-slate-500" data-testid="slots-arrival-note">
                {/* [1.202.0] A booking holds no place in line: the chosen window's own sentence, the server's words. */}
                {slots.find((s) => s.time === time)?.arrivalSentence
                  || 'Booking does not hold a place in line: patients are served in the order they arrive, so coming early means a shorter wait.'}
                {' '}The queue number is given at the front desk.
                {duration ? ` Your tests take ${duration.replace(/^About/, 'about')}.` : ''}
              </p>
              {tooSoonToday && notice && (
                <p className="m-0 text-micro text-slate-500" data-testid="slots-notice">
                  Booking closes {notice} before a window opens, so earlier windows today are not offered.
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export default SlotPicker;

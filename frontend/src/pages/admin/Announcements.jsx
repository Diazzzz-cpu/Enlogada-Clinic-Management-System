import React, { useEffect, useMemo, useState } from 'react';
import { AlertCircle, CalendarClock, History, Megaphone, Pencil, Send, XCircle } from 'lucide-react';
import PageHeader from '../../components/ui/page-header';
import { Panel, PanelHeader, PanelBody } from '../../components/ui/panel';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { ConfirmDialog } from '../../components/ui/confirm-dialog';
import EmptyState from '../../components/ui/empty-state';
import LoadingState from '../../components/ui/loading-state';
import AnnouncementBanner from '../../components/public/AnnouncementBanner';
import { useAnnouncementsAdmin } from '../../hooks/useAnnouncementsAdmin';
import { MESSAGE_MAX, MAX_DAYS, endOf, daysBetween, toLocalInput } from '../../lib/announcements';
import { formatDateTime } from '../../lib/date';

/**
 * Announcements on the public home page. [1.176.0] Management → Announcement; Admin and SuperAdmin.
 *
 * Write the message, say when it starts (now, or a later date and time) and how many days it lasts.
 * The home page shows it at the top of its hero, as the preview here does, until then, and it goes
 * by itself. Posting asks first and says the exact window, as anything said to the public should.
 */
const BLANK = { id: null, message: '', startMode: 'now', startsAt: '', days: '7' };

const STATUS = {
  showing: { label: 'On the home page now', className: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  scheduled: { label: 'Scheduled', className: 'bg-azure-50 text-azure-800 ring-azure-200' },
  ended: { label: 'Ended', className: 'bg-sunken text-ink-muted ring-line' },
};

function StatusTag({ status }) {
  const s = STATUS[status] || STATUS.ended;
  return <span className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-micro font-bold uppercase tracking-wide ring-1 ring-inset ${s.className}`}>{s.label}</span>;
}

export default function Announcements() {
  const admin = useAnnouncementsAdmin();
  const [form, setForm] = useState(BLANK);
  const [formError, setFormError] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [ending, setEnding] = useState(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(tick);
  }, []);

  const editing = form.id ? admin.current.find((a) => a.id === form.id) : null;
  // An announcement already showing keeps its own start; its days count from there.
  const keepsStart = editing?.status === 'showing';
  const start = keepsStart
    ? new Date(editing.starts_at)
    : form.startMode === 'later' && form.startsAt ? new Date(form.startsAt) : now;
  const end = endOf(start, form.days);
  const message = form.message.trim();
  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const problem = useMemo(() => {
    if (!message) return 'Write the announcement.';
    if (message.length > MESSAGE_MAX) return `At most ${MESSAGE_MAX} characters.`;
    if (!end) return `Say how many days it lasts: a whole number from 1 to ${MAX_DAYS}.`;
    if (!keepsStart && form.startMode === 'later' && (!form.startsAt || new Date(form.startsAt) < now)) return 'Choose a start date and time that has not passed.';
    if (end <= now) return 'With that many days it would already have ended.';
    return '';
  }, [message, end, keepsStart, form.startMode, form.startsAt, now]);

  const startEdit = (a) => {
    setFormError('');
    setForm({
      id: a.id,
      message: a.message,
      startMode: a.status === 'scheduled' ? 'later' : 'now',
      startsAt: toLocalInput(a.starts_at),
      days: String(daysBetween(a.starts_at, a.ends_at)),
    });
    window.scrollTo?.({ top: 0, behavior: 'smooth' });
  };

  const submit = async () => {
    const result = await admin.save({
      id: form.id,
      message,
      days: form.days,
      startsAt: keepsStart || form.startMode === 'now' ? null : form.startsAt,
    });
    setConfirming(false);
    if (result.ok) {
      setForm(BLANK);
      setFormError('');
    } else {
      setFormError(result.message);
    }
  };

  const window_ = end
    ? `${keepsStart || form.startMode === 'later' ? formatDateTime(start) : 'now'} until ${formatDateTime(end)}`
    : '';

  return (
    <div className="space-y-5">
      <PageHeader
        title="Announcement"
        description="A message on the clinic's home page, for everyone who visits, for as many days as you choose. It comes off by itself when its time is up."
      />

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <Panel className="xl:col-span-7" data-testid="announcement-form">
          <PanelHeader
            icon={Megaphone}
            title={form.id ? 'Edit the announcement' : 'Post an announcement'}
            description="Shown at the top of the home page, above the headline."
          />
          <PanelBody>
            <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (!problem) setConfirming(true); }}>
              <div className="space-y-1.5">
                <label htmlFor="announcement-message" className="field-label">Message</label>
                <Textarea
                  id="announcement-message"
                  rows={4}
                  maxLength={MESSAGE_MAX}
                  value={form.message}
                  onChange={set('message')}
                  placeholder="e.g. The clinic will be closed from December 25 to January 1 for the holidays. Thank you for your patience."
                />
                <p className="m-0 text-right text-micro text-ink-muted tabular-nums">{form.message.length} / {MESSAGE_MAX}</p>
              </div>

              <fieldset className="m-0 space-y-2 border-0 p-0">
                <legend className="field-label">Starts</legend>
                {keepsStart ? (
                  <p className="m-0 text-fine text-ink-soft">On the home page since {formatDateTime(editing.starts_at)}. Its days count from then.</p>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    <label className="flex cursor-pointer items-center gap-2 text-note text-ink">
                      <input type="radio" name="announcement-start" checked={form.startMode === 'now'} onChange={() => setForm((f) => ({ ...f, startMode: 'now' }))} />
                      Now
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-note text-ink">
                      <input type="radio" name="announcement-start" checked={form.startMode === 'later'} onChange={() => setForm((f) => ({ ...f, startMode: 'later', startsAt: f.startsAt || toLocalInput(new Date(now.getTime() + 60 * 60 * 1000)) }))} />
                      Later
                    </label>
                    {form.startMode === 'later' && (
                      <Input
                        type="datetime-local"
                        aria-label="Start date and time"
                        min={toLocalInput(now)}
                        value={form.startsAt}
                        onChange={set('startsAt')}
                        className="w-auto max-w-full"
                      />
                    )}
                  </div>
                )}
              </fieldset>

              <div className="space-y-1.5">
                <label htmlFor="announcement-days" className="field-label">Lasts</label>
                <div className="flex items-center gap-2">
                  <Input
                    id="announcement-days"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={MAX_DAYS}
                    step={1}
                    value={form.days}
                    onChange={set('days')}
                    className="w-24 tabular-nums"
                  />
                  <span className="text-note text-ink-soft">days</span>
                </div>
              </div>

              {/* The exact window, said before anything is posted. */}
              {end && (
                <p data-testid="announcement-window" className="m-0 flex items-start gap-2 rounded-lg border border-line bg-sunken p-2.5 text-fine leading-relaxed text-ink">
                  <CalendarClock className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand-700" aria-hidden="true" />
                  <span>On the home page from <strong>{window_}</strong>. It comes off by itself then.</span>
                </p>
              )}

              {(formError || (problem && message)) && (
                <div role="alert" data-testid="announcement-error" className="alert alert-error">
                  <AlertCircle />
                  <span>{formError || problem}</span>
                </div>
              )}

              <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
                {form.id && (
                  <Button type="button" variant="outline" onClick={() => { setForm(BLANK); setFormError(''); }} disabled={admin.saving}>
                    Cancel edit
                  </Button>
                )}
                <Button type="submit" disabled={Boolean(problem)} loading={admin.saving}>
                  <Send className="h-4 w-4" />
                  {form.id ? 'Save changes' : 'Post announcement'}
                </Button>
              </div>
            </form>
          </PanelBody>
        </Panel>

        {/* What visitors will see, on the hero's dark ground. */}
        <Panel className="xl:col-span-5 xl:self-start">
          <PanelHeader title="Preview" description="As the home page shows it." />
          <PanelBody>
            {message ? (
              <div className="rounded-xl bg-aurora-base p-3 sm:p-4">
                <AnnouncementBanner preview items={[{ id: 'draft', message, ends_at: end }]} />
              </div>
            ) : (
              <p className="m-0 text-fine text-ink-muted">Write the message to see it here.</p>
            )}
          </PanelBody>
        </Panel>
      </div>

      <Panel>
        <PanelHeader icon={Megaphone} title="Showing and scheduled" description="On the home page now, or waiting for their start." />
        <PanelBody flush>
          {admin.error ? (
            <EmptyState tone="error" compact title="Could not load the announcements" description={admin.error}
              action={<Button variant="outline" size="sm" onClick={admin.reload}>Try again</Button>} />
          ) : admin.loading ? (
            <LoadingState label="Loading announcements…" />
          ) : admin.current.length === 0 ? (
            <EmptyState compact title="Nothing on the home page" description="Post an announcement above, and it shows here until it ends." />
          ) : (
            <ul className="m-0 list-none divide-y divide-line p-0">
              {admin.current.map((a) => (
                <li key={a.id} data-testid="announcement-row" className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <StatusTag status={a.status} />
                    <p className="m-0 mt-1.5 whitespace-pre-line text-note font-medium text-ink [overflow-wrap:anywhere]">{a.message}</p>
                    <p className="m-0 mt-1 text-fine text-ink-muted">
                      {formatDateTime(a.starts_at)} until {formatDateTime(a.ends_at)}
                      {a.created_by_name ? ` · posted by ${a.created_by_name}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={() => startEdit(a)} disabled={admin.saving}>
                      <Pencil className="h-3.5 w-3.5" />
                      Edit
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => setEnding(a)} disabled={admin.saving}>
                      <XCircle className="h-3.5 w-3.5" />
                      End now
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </PanelBody>
      </Panel>

      {admin.ended.length > 0 && (
        <Panel>
          <PanelHeader icon={History} title="Ended" description="The most recent, kept for the record." />
          <PanelBody flush>
            <ul className="m-0 list-none divide-y divide-line p-0">
              {admin.ended.map((a) => (
                <li key={a.id} className="px-4 py-3">
                  <p className="m-0 whitespace-pre-line text-note text-ink-soft [overflow-wrap:anywhere]">{a.message}</p>
                  <p className="m-0 mt-1 text-fine text-ink-muted">
                    {formatDateTime(a.starts_at)} until {formatDateTime(a.ends_at)}
                    {a.ended_early_at ? ` · ended early${a.ended_by_name ? ` by ${a.ended_by_name}` : ''}` : ''}
                    {a.created_by_name ? ` · posted by ${a.created_by_name}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          </PanelBody>
        </Panel>
      )}

      {/* Asked before it goes to the public, with the exact words and window. */}
      <ConfirmDialog
        open={confirming}
        onOpenChange={(open) => { if (!open && !admin.saving) setConfirming(false); }}
        title={form.id ? 'Save these changes?' : 'Post this announcement?'}
        description={`Everyone who opens the clinic's home page sees it, from ${window_}.`}
        confirmLabel={form.id ? 'Save changes' : 'Post announcement'}
        onConfirm={submit}
        loading={admin.saving}
      >
        <p data-testid="announcement-confirm-message" className="m-0 whitespace-pre-line rounded-lg border border-line bg-sunken p-2.5 text-note text-ink [overflow-wrap:anywhere]">{message}</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(ending)}
        onOpenChange={(open) => { if (!open && !admin.saving) setEnding(null); }}
        title="Take this announcement off the home page?"
        description={ending ? `It was to show until ${formatDateTime(ending.ends_at)}. It comes off now, and stays on record.` : ''}
        confirmLabel="End now"
        onConfirm={async () => { const ok = await admin.endNow(ending.id); if (ok) { setEnding(null); if (form.id === ending.id) setForm(BLANK); } }}
        loading={admin.saving}
      >
        <p className="m-0 whitespace-pre-line rounded-lg border border-line bg-sunken p-2.5 text-note text-ink [overflow-wrap:anywhere]">{ending?.message}</p>
      </ConfirmDialog>
    </div>
  );
}

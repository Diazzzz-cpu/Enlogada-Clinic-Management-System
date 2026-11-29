import { useEffect, useState } from 'react';
import api from '../config/api';

/**
 * Announcements on the public home page. [1.176.0] A MIRROR of backend/src/utils/announcementWindow.js
 * for what the screens show before saving; the server decides.
 */

export const MESSAGE_MAX = 500;
export const MAX_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

/** When an announcement starting at `start` and lasting `days` days stops showing, or null. */
export function endOf(start, days) {
  const n = Number(days);
  const s = start instanceof Date ? start : new Date(start);
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAYS || Number.isNaN(s.getTime())) return null;
  return new Date(s.getTime() + n * DAY_MS);
}

/** The whole days between a start and an end, at least 1: what an edit starts from. */
export function daysBetween(start, end) {
  return Math.max(1, Math.round((new Date(end).getTime() - new Date(start).getTime()) / DAY_MS));
}

/** A Date as a datetime-local value ('YYYY-MM-DDTHH:mm', local time). */
export function toLocalInput(date) {
  const d = new Date(date);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Only those still showing at `now`: the page drops one the moment it ends, without a reload. */
export const stillShowing = (items = [], now = new Date()) =>
  items.filter((a) => new Date(a.ends_at).getTime() > now.getTime() && new Date(a.starts_at).getTime() <= now.getTime());

/**
 * What the home page shows now, kept current: read on arrival and every five minutes, and an
 * announcement whose time is up is dropped at once. A failed read shows nothing (the page works
 * without it) rather than an error on the clinic's front page.
 */
export function useShowingAnnouncements() {
  const [items, setItems] = useState([]);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let live = true;
    const read = () => api.get('/announcements/showing')
      .then((res) => { if (live) setItems(res.data?.data?.announcements || []); })
      .catch(() => {});
    read();
    const refetch = setInterval(read, 5 * 60 * 1000);
    const tick = setInterval(() => setNow(new Date()), 30 * 1000);
    return () => { live = false; clearInterval(refetch); clearInterval(tick); };
  }, []);
  return stillShowing(items, now);
}

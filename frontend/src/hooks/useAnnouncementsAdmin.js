import { useCallback, useEffect, useState } from 'react';
import api from '../config/api';
import { toastSuccess, toastError } from '../lib/toast';

/**
 * Posting, editing and ending the home page's announcements. [1.176.0] Admin and SuperAdmin.
 * Every change reads the list again, so the screen shows what the server now holds.
 */
export function useAnnouncementsAdmin() {
  const [current, setCurrent] = useState([]);
  const [ended, setEnded] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/announcements');
      setCurrent(res.data.data.current || []);
      setEnded(res.data.data.ended || []);
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'The announcements could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  /** Posts a new one, or saves an edit when `id` is given. Resolves true when saved. */
  const save = async ({ id = null, message, days, startsAt }) => {
    setSaving(true);
    try {
      const body = { message, days: Number(days), startsAt: startsAt || null };
      const res = id ? await api.put(`/announcements/${id}`, body) : await api.post('/announcements', body);
      await load();
      toastSuccess(res.data.message);
      return { ok: true };
    } catch (err) {
      const message = err.response?.data?.message || 'The announcement could not be saved.';
      if (err.response?.status === 409) await load();
      return { ok: false, message };
    } finally {
      setSaving(false);
    }
  };

  const endNow = async (id) => {
    setSaving(true);
    try {
      const res = await api.post(`/announcements/${id}/end`);
      await load();
      toastSuccess(res.data.message);
      return true;
    } catch (err) {
      await load();
      toastError(err.response?.data?.message || 'The announcement could not be ended.');
      return false;
    } finally {
      setSaving(false);
    }
  };

  return { current, ended, loading, error, saving, reload: load, save, endNow };
}

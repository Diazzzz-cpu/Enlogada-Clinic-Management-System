import { useCallback, useEffect, useState } from 'react';
import api from '../config/api';
import { toastError, toastSuccess } from '../lib/toast';

const EMPTY_FORM = { holderName: '', profession: '', licenseNumber: '', expiresOn: '', userId: '', signsFor: [] };

/**
 * PRC licences on Staff Accounts. [1.184.0] The list, the form, and what each save said.
 * `GET /admin/licenses` also names the department staff with no licence on file, who are the ones
 * asked for one, and the departments a signatory may sign for.
 */
export function useStaffLicences() {
  const [licences, setLicences] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [editing, setEditing] = useState(null); // null closed, 'new', or the licence being edited
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [removeTarget, setRemoveTarget] = useState(null);
  const [removing, setRemoving] = useState(false);

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/admin/licenses');
      setLicences(res.data.data.licenses || []);
      setAccounts(res.data.data.accounts || []);
      setDepartments(res.data.data.departments || []);
    } catch (err) {
      setError(err.response?.data?.message || 'The licences could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { reload(); }, [reload]);

  /** Add, optionally for an account already named (the "asked for one" list). */
  const openNew = (account = null) => {
    setEditing('new');
    setForm({ ...EMPTY_FORM, userId: account ? String(account.id) : '', holderName: account?.name || '' });
    setFormError('');
  };

  const openEdit = (licence) => {
    setEditing(licence);
    setForm({
      holderName: licence.holderName,
      profession: licence.profession,
      licenseNumber: licence.licenseNumber,
      expiresOn: licence.expiresOn,
      userId: licence.userId ? String(licence.userId) : '',
      signsFor: licence.signsFor || [],
    });
    setFormError('');
  };

  const close = () => { if (!saving) setEditing(null); };

  const save = async (e) => {
    e?.preventDefault();
    if (saving) return;
    setSaving(true);
    setFormError('');
    const body = { ...form, userId: form.userId || null };
    try {
      const res = editing === 'new'
        ? await api.post('/admin/licenses', body)
        : await api.put(`/admin/licenses/${editing.id}`, body);
      toastSuccess(res.data.message);
      setEditing(null);
      reload();
    } catch (err) {
      setFormError(err.response?.data?.message || 'Couldn’t save the licence.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!removeTarget || removing) return;
    setRemoving(true);
    try {
      const res = await api.delete(`/admin/licenses/${removeTarget.id}`);
      toastSuccess(res.data.message);
      setRemoveTarget(null);
      reload();
    } catch (err) {
      toastError(err.response?.data?.message || 'Couldn’t remove the licence.');
      setRemoveTarget(null);
    } finally {
      setRemoving(false);
    }
  };

  return {
    licences, accounts, departments, loading, error, reload,
    editing, form, setForm, formError, saving, openNew, openEdit, close, save,
    removeTarget, setRemoveTarget, removing, remove,
  };
}

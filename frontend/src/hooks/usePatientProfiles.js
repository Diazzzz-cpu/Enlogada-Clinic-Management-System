import { useState, useCallback, useEffect } from 'react';
import api from '../config/api';
import { validatePatientProfile } from '../validations/patientValidation';
import { useAuth } from '../contexts/AuthContext';
import { calendarDate, todayStr } from '../lib/date';
import { documentKindFor } from '../lib/profileDocument';

const BLANK_PROFILE = {
  firstName: '',
  lastName: '',
  birthdate: '',
  sex: 'Male',
  address: '',
  contactNumber: '',
  emergencyContactName: '',
  emergencyContactNumber: '',
  patientTypeId: '',
  // [1.187.0] The account owner's own profile: its name is the account's.
  thisIsMe: false,
  // [1.208.0] The File of a valid ID (18 and over) or a signed guardian consent form (under 18).
  identityDoc: null,
};

/** [1.208.0] The profile and its document as one multipart body; booleans as the strings the server reads. */
export function profileFormData(draft) {
  const body = new FormData();
  for (const [key, value] of Object.entries(draft)) {
    if (key === 'identityDoc' || value === null || value === undefined) continue;
    body.append(key, typeof value === 'boolean' ? String(value) : value);
  }
  if (draft.identityDoc) body.append('identityDoc', draft.identityDoc);
  return body;
}

/** A birthdate as the calendar date an `<input type="date">` expects (lib/date.js calendarDate). [1.190.0] */
const toDateInputValue = calendarDate;

/**
 * The patient profiles one account owns, and which of them is currently being viewed.
 *
 * An account owns SEVERAL profiles — a parent booking for their children is the ordinary case,
 * which is why `GET /patients/my-profiles` is plural. Everything on the portal hangs off which
 * one is selected, so the selection lives here with the list rather than beside whatever happens
 * to read it.
 *
 * Adding and editing are two flows over the same shape, kept apart because they must not share
 * a draft: a half-typed new profile leaking into the edit dialog would offer to overwrite a real
 * patient record with it. Validation is the same `validatePatientProfile` reception uses, so a
 * patient and a receptionist cannot create records held to different standards.
 */
/**
 * What the account already knows, for its FIRST profile. [1.173.0] Sign-up asks for a name and a
 * contact number, and Google gives the name on the Google account; the first profile then asked for
 * all of it again. Only the first: an account's later profiles are family, whose names are their own.
 * Google's stand-in ("Google User", when an account has no name) fills nothing.
 */
export function accountPrefill(user) {
  if (!user) return null;
  const first = String(user.firstName || '').trim();
  const last = String(user.lastName || '').trim();
  const placeholder = first === 'Google' && last === 'User';
  const fill = {
    firstName: placeholder ? '' : first,
    lastName: placeholder ? '' : last,
    contactNumber: String(user.contactNumber || '').trim(),
  };
  return fill.firstName || fill.lastName || fill.contactNumber ? fill : null;
}

export function usePatientProfiles() {
  const { user } = useAuth();
  const [profiles, setProfiles] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);

  const [showAdd, setShowAdd] = useState(false);
  const [addDraft, setAddDraft] = useState(BLANK_PROFILE);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState('');
  const [addPrefilled, setAddPrefilled] = useState(false);

  const [showEdit, setShowEdit] = useState(false);
  const [editDraft, setEditDraft] = useState(BLANK_PROFILE);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await api.get('/patients/my-profiles');
      const list = response.data.data.patients;
      setProfiles(list);
      // Select the first profile only when nothing is chosen yet, so a reload after an edit
      // does not yank the view back to the top of the list. [1.136.0] A selection that is no
      // longer on the account (the clinic took the record back out) falls back the same way,
      // rather than every tab asking for a record it can no longer read.
      setSelectedId((current) => {
        const stillHere = current && list.some((p) => String(p.id) === String(current));
        if (stillHere) return current;
        return list.length > 0 ? list[0].id.toString() : null;
      });
      return list;
    } catch (err) {
      console.error('Failed to fetch patient profiles:', err);
      return [];
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Keep the resolved profile object in step with the id. Derived from `profiles` so an edit
  // that reloads the list is reflected here without a second fetch.
  useEffect(() => {
    if (!selectedId) {
      setSelected(null);
      return;
    }
    setSelected(profiles.find((p) => p.id === parseInt(selectedId, 10)) || null);
  }, [selectedId, profiles]);

  const openAdd = (open = true) => {
    setAddError('');
    // The first profile, opened untouched: start from what the account holds. [1.187.0] And, while the
    // account has no owner's profile, take it to be theirs ("This is me"), which the form asks.
    if (open && profiles.length === 0) {
      const fill = accountPrefill(user);
      const untouched = Object.keys(BLANK_PROFILE).every((k) => addDraft[k] === BLANK_PROFILE[k]);
      if (fill && untouched) {
        setAddDraft({ ...BLANK_PROFILE, ...fill, thisIsMe: true });
        setAddPrefilled(true);
      }
    }
    setShowAdd(open);
  };

  const add = async (e) => {
    e?.preventDefault();
    setAddError('');

    const invalid = validatePatientProfile(addDraft, { needsType: false });
    if (invalid) {
      setAddError(invalid);
      return;
    }
    // [1.208.0] The server refuses without it too, in the same words.
    if (!addDraft.identityDoc) {
      setAddError(documentKindFor(addDraft.birthdate, todayStr()) === 'guardian_consent'
        ? 'Attach the signed parent or guardian consent form for this child.'
        : 'Attach a photo of a valid ID for this person.');
      return;
    }

    setAdding(true);
    try {
      const response = await api.post('/patients', profileFormData(addDraft), { headers: { 'Content-Type': 'multipart/form-data' } });
      const created = response.data.data.patient;
      setAddDraft(BLANK_PROFILE);
      setAddPrefilled(false);
      setShowAdd(false);
      await load();
      // Jump to the profile just created — the reason someone added it is to use it.
      setSelectedId(created.id.toString());
    } catch (err) {
      setAddError(err.response?.data?.message || 'Couldn’t create patient profile');
    } finally {
      setAdding(false);
    }
  };

  /** Open the edit dialog pre-filled from the selected profile. */
  const openEdit = () => {
    if (!selected) return;
    setEditError('');
    setEditDraft({
      firstName: selected.first_name || '',
      lastName: selected.last_name || '',
      birthdate: toDateInputValue(selected.birthdate),
      sex: selected.sex || 'Male',
      address: selected.address || '',
      contactNumber: selected.contact_number || '',
      emergencyContactName: selected.emergency_contact_name || '',
      emergencyContactNumber: selected.emergency_contact_number || '',
      patientTypeId: selected.patient_type_id ? selected.patient_type_id.toString() : '',
    });
    setShowEdit(true);
  };

  const closeEdit = (open = false) => setShowEdit(open);

  const edit = async (e) => {
    e?.preventDefault();
    setEditError('');

    const invalid = validatePatientProfile(editDraft, { needsType: false });
    if (invalid) {
      setEditError(invalid);
      return;
    }

    setEditing(true);
    try {
      await api.put(`/patients/${selected.id}`, editDraft);
      setShowEdit(false);
      await load();
    } catch (err) {
      setEditError(err.response?.data?.message || 'Couldn’t update patient profile');
    } finally {
      setEditing(false);
    }
  };

  return {
    profiles, selectedId, setSelectedId, selected, loading,
    showAdd, openAdd, addDraft, setAddDraft, adding, addError, add, addPrefilled,
    // [1.187.0] Whether the account already has its owner's own profile, and the owner's name.
    hasOwner: profiles.some((p) => p.account_relationship === 'self'),
    accountName: accountPrefill(user),
    showEdit, openEdit, closeEdit, editDraft, setEditDraft, editing, editError, edit,
    reload: load,
  };
}

export default usePatientProfiles;

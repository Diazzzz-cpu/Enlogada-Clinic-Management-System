import React, { useEffect, useRef } from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { DateField, BIRTHDATE_YEAR_RANGE } from '../ui/date-field';
import { todayStr } from '../../lib/date';
import { toMobileInput } from '../../lib/phone';
import ProfileDocumentField from './ProfileDocumentField';

/**
 * Adding a patient profile, or correcting one: one form. [1.82.0]
 *
 * These were AddProfileDialog and EditProfileDialog, two copies of the same eight fields that had
 * already drifted. They shared DOM ids (`clientdashboard-first-name` in both), and the Add copy
 * swapped its button to "Saving…", which CLAUDE.md rules out: the label stays, and `loading`
 * carries the spinner. `mode` picks which half of usePatientProfiles the form reads and writes.
 *
 * No trigger of its own. The Profile tab's "Add a profile" button calls `profiles.openAdd(true)`,
 * and the pencil on the patient's card calls `profiles.openEdit()`.
 *
 * An account owns several profiles — a parent booking for a dependent is the ordinary case — which
 * is why patients are plural everywhere they appear.
 */
/** The mark on a required field. Declared outside the dialog, so it is one component type. */
const Required = () => <span className="text-rose-600">*</span>;

export default function ProfileFormDialog({ profiles, mode }) {
  const editing = mode === 'edit';
  const open = editing ? profiles.showEdit : profiles.showAdd;
  const onOpenChange = editing ? profiles.closeEdit : profiles.openAdd;
  const draft = editing ? profiles.editDraft : profiles.addDraft;
  const setDraft = editing ? profiles.setEditDraft : profiles.setAddDraft;
  const busy = editing ? profiles.editing : profiles.adding;
  const error = editing ? profiles.editError : profiles.addError;
  const onSubmit = editing ? profiles.edit : profiles.add;

  // Ids carry the mode, so the two dialogs never share one even if both are mounted.
  const id = (field) => `${mode}-profile-${field}`;
  const set = (field) => (value) => setDraft({ ...draft, [field]: value });
  // [1.152.0] A report has gone out under this name, birthdate and sex. The server refuses too.
  const identityLocked = editing && Boolean(profiles.selected?.identity_locked);
  // [1.173.0] The refusal is said beside Save and brought into view: at the top of eight fields it
  // was out of sight on a phone, and Save looked like it did nothing.
  const errorRef = useRef(null);
  useEffect(() => {
    if (!error || !errorRef.current) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    errorRef.current.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' });
  }, [error]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-lg font-bold text-slate-900">
            {editing ? 'Edit patient profile' : 'Add a patient profile'}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? `Update ${profiles.selected?.first_name || 'this patient'}'s details.`
              : "For yourself, or someone in your family you book for. Visited the clinic before? Ask the front desk to invite this email instead, so your past visits stay together."}
          </DialogDescription>
        </DialogHeader>

        {/* A flex gap, not space-y: several children carry m-0 (the prefilled note, Whose profile, the
            18-or-over note), which cancels space-y's margin and left them touching the next field. */}
        <form onSubmit={onSubmit} className="flex flex-col gap-5 pt-2">
          {!editing && profiles.addPrefilled && (
            <p data-testid="profile-prefilled" className="m-0 rounded-lg border border-line bg-sunken p-2.5 text-fine leading-relaxed text-ink-soft">
              Filled in from your account. If this profile is for someone else, change the name. Add the
              birthdate and sex, which your account doesn&apos;t have.
            </p>
          )}

          {/* [1.187.0] One adult per account: its owner. Asked while the account has no owner's own
              profile; ticked, the name is the account's (the server sets it too). */}
          {!editing && !profiles.hasOwner && (
            <fieldset data-testid="this-is-me" className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="field-label p-0">Whose profile is this?</legend>
              <label className="flex cursor-pointer items-start gap-2 text-note text-slate-800">
                <input
                  type="radio" name={id('whose')} className="mt-1" checked={Boolean(draft.thisIsMe)} disabled={busy}
                  onChange={() => setDraft({
                    ...draft, thisIsMe: true,
                    firstName: profiles.accountName?.firstName ?? draft.firstName,
                    lastName: profiles.accountName?.lastName ?? draft.lastName,
                  })}
                />
                <span>This is me</span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-note text-slate-800">
                <input
                  type="radio" name={id('whose')} className="mt-1" checked={!draft.thisIsMe} disabled={busy}
                  onChange={() => setDraft({ ...draft, thisIsMe: false })}
                />
                <span>A child I look after (under 18)</span>
              </label>
            </fieldset>
          )}
          {!editing && !draft.thisIsMe && (
            <p data-testid="own-account-rule" className="m-0 text-fine leading-relaxed text-ink-soft">
              Someone 18 or over needs their own account: their health information is theirs to share. They can sign up
              with their own email, or the clinic&apos;s front desk can help.
            </p>
          )}

          {identityLocked && (
            <p data-testid="identity-locked" className="m-0 rounded-lg border border-line bg-sunken p-2.5 text-fine leading-relaxed text-ink-soft">
              A report has been released under this name, so the name, birthdate and sex can only be
              corrected by the clinic. Please ask at the front desk or call us. You can still change
              the contact details below.
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={id('first-name')} className="field-label">First name <Required /></label>
              <Input
                id={id('first-name')}
                placeholder="Juan"
                value={draft.firstName}
                onChange={(e) => set('firstName')(e.target.value)}
                disabled={busy || identityLocked || (!editing && Boolean(draft.thisIsMe))}
                required
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={id('last-name')} className="field-label">Last name <Required /></label>
              <Input
                id={id('last-name')}
                placeholder="Dela Cruz"
                value={draft.lastName}
                onChange={(e) => set('lastName')(e.target.value)}
                disabled={busy || identityLocked || (!editing && Boolean(draft.thisIsMe))}
                required
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <label htmlFor={id('birthdate')} className="field-label">Birthdate <Required /></label>
              <DateField
                id={id('birthdate')}
                value={draft.birthdate}
                onChange={(e) => set('birthdate')(e.target.value)}
                disabled={busy || identityLocked}
                max={todayStr()}
                yearRange={BIRTHDATE_YEAR_RANGE}
                required
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={id('sex')} className="field-label">Sex <Required /></label>
              <Select value={draft.sex} onValueChange={set('sex')} disabled={busy || identityLocked}>
                <SelectTrigger id={id('sex')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Male">Male</SelectItem>
                  <SelectItem value="Female">Female</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* [1.208.0] A new profile proves who it is: a valid ID, or a child's guardian consent form. */}
          {!editing && (
            <ProfileDocumentField
              id={id('document')}
              birthdate={draft.birthdate}
              child={draft}
              file={draft.identityDoc}
              onChange={set('identityDoc')}
              disabled={busy}
            />
          )}

          <div>
            <div className="space-y-1.5">
              <label htmlFor={id('contact-number')} className="field-label">Contact number</label>
              <Input
                id={id('contact-number')}
                // [1.173.0] The number pad on a phone, as sign-up and My Account already open.
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                placeholder="09171234567"
                value={draft.contactNumber}
                onChange={(e) => set('contactNumber')(e.target.value)}
                disabled={busy}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={id('address')} className="field-label">Address</label>
            <Input
              id={id('address')}
              placeholder="Barangay, City, Province"
              value={draft.address}
              onChange={(e) => set('address')(e.target.value)}
              disabled={busy}
            />
          </div>

          {/* [1.174.0] Two fields where one box asked for "Name and contact number". */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={id('emergency-contact-name')} className="field-label">Emergency contact name</label>
              <Input
                id={id('emergency-contact-name')}
                placeholder="Maria Dela Cruz"
                autoComplete="off"
                maxLength={100}
                value={draft.emergencyContactName}
                onChange={(e) => set('emergencyContactName')(e.target.value)}
                disabled={busy}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor={id('emergency-contact-number')} className="field-label">Emergency contact number</label>
              <Input
                id={id('emergency-contact-number')}
                // Digits only, at most 11; a pasted +63 number becomes 09… (lib/phone.js).
                type="tel"
                inputMode="numeric"
                autoComplete="off"
                placeholder="09171234567"
                value={draft.emergencyContactNumber}
                onChange={(e) => set('emergencyContactNumber')(toMobileInput(e.target.value))}
                disabled={busy}
              />
            </div>
          </div>

          {error && (
            <div ref={errorRef} role="alert" className="alert alert-error">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {editing ? 'Save changes' : 'Save profile'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

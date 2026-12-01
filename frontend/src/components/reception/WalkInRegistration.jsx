import React, { useState } from 'react';
import { Panel } from '../ui/panel';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import TestPicker from '../booking/TestPicker';
import RepeatTestPrompt from './RepeatTestPrompt';
import SexLimitPrompt from './SexLimitPrompt';
import ReferringPhysicianFields from '../booking/ReferringPhysicianFields';
import api from '../../config/api';
import { useScrollIntoViewOnSet } from '../../hooks/useScrollIntoViewOnSet';
import { validatePatientProfile } from '../../validations/patientValidation';
import { UserPlus, AlertCircle, CheckCircle2 } from 'lucide-react';
import { DateField, BIRTHDATE_YEAR_RANGE } from '../ui/date-field';
import { todayStr } from '../../lib/date';
import { useAuth } from '../../contexts/AuthContext';
import PortalAccessDialog from '../patients/PortalAccessDialog';
import { useLastArrival, pastLastArrival } from '../../hooks/useLastArrival';
import { clock } from '../../lib/arrivalWindows';
import { laboratoryFirst, LAB_FIRST_SENTENCE } from '../../lib/visitAdvice';

/**
 * Registering a patient who walked in, and issuing their queue ticket.
 *
 * Extracted from ReceptionistDashboard.jsx, which stood at 1,718 lines against a documented
 * 300-500 rule. Deliberately just the registration panel, not the whole walk-in screen: the
 * "Find Existing Patient" panel above it feeds the page's check-in confirmation, so it belongs
 * to that flow and stays where it is.
 *
 * That boundary only became available once a real bug was fixed. The lookup check-in used to read
 * `visitNotes` — the notes field inside THIS form — so the two flows shared one piece of ambient
 * state and neither could be moved. See the note in confirmCheckIn.
 *
 * Everything here is registration's own: the new patient, the tests chosen in the same pass, the
 * referring doctor, and whether a submit is in flight. `onRegistered` is the only thing that
 * crosses back, so the queue behind this screen refreshes once the visit exists.
 */
/**
 * @param {boolean} [props.bare]  Rendered inside the Desk's side panel, which brings its own title
 *   and frame. [1.75.0] A second heading and a second border inside it would be the same frame
 *   drawn twice.
 */
const WalkInRegistration = ({ patientTypes, testCatalog, packages = [], onRegistered, bare = false }) => {
  // The requesting doctor, captured alongside the visit rather than the patient: a referral
  // belongs to one episode of care, not to the person forever.
  const [referringPhysician, setReferringPhysician] = useState('');
  const [referringPhysicianPrc, setReferringPhysicianPrc] = useState('');
  // Tests chosen during walk-in registration, attached in the same flow as the visit. [1.26.0]
  const [walkInTestIds, setWalkInTestIds] = useState([]);
  const [walkInPackageIds, setWalkInPackageIds] = useState([]);
  const [newPatient, setNewPatient] = useState({
    firstName: '',
    lastName: '',
    birthdate: '',
    sex: 'Male',
    address: '',
    contactNumber: '',
    emergencyContactName: '',
    emergencyContactNumber: '',
    email: '',
    patientTypeId: ''
  });
  const [visitNotes, setVisitNotes] = useState('');
  // [1.194.0] Recorded by the desk, for a female patient only, with no document: a priority.
  const [pregnant, setPregnant] = useState(false);
  const lastArrival = useLastArrival();
  const [registrationSuccess, setRegistrationSuccess] = useState('');
  // [1.136.0] Who was just registered, so the desk can invite them to the portal while they are
  // still standing there. Only for whoever may send an invitation.
  const { hasPermission } = useAuth();
  const canInvite = hasPermission('patients:invite');
  const [registered, setRegistered] = useState(null);
  const [inviting, setInviting] = useState(false);
  const [registrationError, setRegistrationError] = useState('');
  // The alert renders at the top of this form and the Register button is at the bottom of it —
  // further apart than a viewport once tests are ticked. Without this the form refuses and,
  // from where the receptionist is looking, nothing happens at all.
  const registrationErrorRef = useScrollIntoViewOnSet(registrationError);
  // The same distance applies to the ticket number once it is issued: the button that issues it is
  // at the bottom of a long form, and the number the receptionist reads out is at the top.
  const registrationSuccessRef = useScrollIntoViewOnSet(registrationSuccess);
  const [isRegistering, setIsRegistering] = useState(false);


  // A record already on file for this name and birthdate. [1.129.0] The server refuses to make a
  // second one unless told this is a different person; the form asks the receptionist which.
  const [possibleDuplicate, setPossibleDuplicate] = useState(null);
  // [1.171.0] The match is already in today's queue: usually this desk's own registration, whose
  // reply was lost before it arrived.
  const [alreadyWaiting, setAlreadyWaiting] = useState(null);
  const [repeatAsked, setRepeatAsked] = useState(null);
  const [sexLimitAsked, setSexLimitAsked] = useState(null);

  const resetForm = () => {
    setNewPatient({
      firstName: '',
      lastName: '',
      birthdate: '',
      sex: 'Male',
      address: '',
      contactNumber: '',
      emergencyContactName: '',
      emergencyContactNumber: '',
      email: '',
      patientTypeId: ''
    });
    setVisitNotes('');
    setPregnant(false);
    // Cleared with the rest of the form. A referring physician left in state would follow the
    // next patient registered, attaching a doctor to somebody they never saw.
    setReferringPhysician('');
    setReferringPhysicianPrc('');
    // Cleared with the rest: a test list left in state would follow the next patient registered.
    setWalkInTestIds([]);
    setWalkInPackageIds([]);
    setPossibleDuplicate(null);
  };

  /**
   * One request: the record, the visit, its queue ticket and its tests, all or nothing. [1.129.0]
   *
   * It was three (create the patient, open the visit, attach the tests), and the tests were
   * optional, so a walk-in could join the queue and reach the till with nothing on it. A failure
   * between the requests also left a patient record with no visit. `asRecord` starts the visit on
   * a record already on file instead; `confirmNew` says the match on file is someone else.
   */
  const register = async ({ asRecord = null, confirmNew = false, confirmRepeat = false, sexLimitReason = null } = {}) => {
    setRegistrationSuccess('');
    setRegistrationError('');
    setRegistered(null);
    setRepeatAsked(null);
    setSexLimitAsked(null);
    setIsRegistering(true);
    try {
      const vRes = await api.post('/visits', {
        visitType: 'Walk in',
        notes: visitNotes,
        referringPhysician,
        referringPhysicianPrc,
        testIds: walkInTestIds.map((id) => parseInt(id, 10)),
        packageIds: walkInPackageIds.map((id) => parseInt(id, 10)),
        ...(asRecord
          ? { patientId: asRecord.id }
          : { patient: newPatient, confirmNewPatient: confirmNew }),
        ...(confirmRepeat ? { confirmRepeatTests: true } : {}),
        ...(sexLimitReason ? { sexLimitReason } : {}),
        ...(pregnant ? { pregnant: true } : {}),
      });
      const visit = vRes.data.data.visit;
      const parts = [
        walkInPackageIds.length
          ? `${walkInPackageIds.length} package${walkInPackageIds.length === 1 ? '' : 's'}`
          : null,
        walkInTestIds.length
          ? `${walkInTestIds.length} test${walkInTestIds.length === 1 ? '' : 's'}`
          : null,
      ].filter(Boolean);
      // [1.202.0] Laboratory first, then Ultrasound, for a visit with both: advice, said with the ticket.
      const chosenTests = [
        ...walkInTestIds.map((id) => (testCatalog || []).find((t) => String(t.id) === String(id))),
        ...walkInPackageIds.flatMap((id) => (packages.find((p) => String(p.id) === String(id))?.tests || [])),
      ].filter(Boolean);
      setRegistrationSuccess(
        `Walk-in registered. Queue ticket: ${visit.queue_number}. ${parts.join(' and ')} attached.`
          + (laboratoryFirst(chosenTests) ? ` ${LAB_FIRST_SENTENCE}` : '')
      );
      const who = asRecord || newPatient;
      setRegistered({ patientId: visit.patient_id, name: `${who.first_name ?? who.firstName} ${who.last_name ?? who.lastName}` });
      resetForm();
      onRegistered?.();
    } catch (err) {
      const duplicate = err.response?.status === 409 && err.response?.data?.details?.possibleDuplicate;
      if (duplicate) {
        setPossibleDuplicate(duplicate);
        setAlreadyWaiting(err.response?.data?.details?.waitingToday || null);
      } else if (err.response?.data?.details?.repeatTests) {
        // The record on file already has one of these tests today. [1.157.0]
        setPossibleDuplicate(null);
        setRepeatAsked({ message: err.response.data.message, asRecord });
      } else if (err.response?.data?.details?.sexLimitedTests && err.response.data.details.reasonRequired) {
        // [1.183.0] A test for the other sex: the desk may go ahead with a reason. Everything already
        // answered (the record, a repeat) is kept for the second try.
        setPossibleDuplicate(null);
        setSexLimitAsked({ message: err.response.data.message, asRecord, confirmNew, confirmRepeat });
      } else if (!err.response) {
        // [1.171.0] No reply: the clinic may have registered them before the connection dropped.
        setRegistrationError('The connection dropped before the clinic answered, so this patient may already be registered. Check the connection and press Register again: if it went through, you will be told, and nothing is registered twice.');
      } else {
        setRegistrationError(err.response?.data?.message || 'Couldn’t register walk-in patient');
      }
    } finally {
      setIsRegistering(false);
    }
  };

  const handleWalkInRegister = (e) => {
    e.preventDefault();
    setRegistrationSuccess('');
    setRegistrationError('');
    setPossibleDuplicate(null);
    setAlreadyWaiting(null);

    const validationError = validatePatientProfile(newPatient);
    if (validationError) {
      setRegistrationError(validationError);
      return;
    }
    // A visit is for something. [1.129.0] Without a test there is nothing for a department to do
    // and nothing for the cashier to bill.
    if (walkInTestIds.length + walkInPackageIds.length === 0) {
      setRegistrationError('Choose at least one test or package for this visit.');
      return;
    }
    register();
  };

  const Frame = bare ? 'div' : Panel;
  // [1.202.0] After the last arrival time the desk is told, and may go on.
  const lateArrival = pastLastArrival(lastArrival);
  return (
              <Frame className={bare ? undefined : 'max-w-6xl p-6'}>
                {!bare && (
                <div className="border-b border-line pb-3 mb-4">
                  <h2 className="m-0 flex items-center gap-2 text-lead font-bold tracking-tight text-slate-900">
                    <UserPlus className="h-4 w-4 text-brand-600" />
                    <span>Register a walk-in patient and issue their queue ticket</span>
                  </h2>
                </div>
                )}

                {lateArrival && !registrationSuccess && (
                  <div data-testid="last-arrival-note" className="mb-4 alert alert-warning">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>The clinic accepts patients until {clock(lastArrival)}. You can still register this patient.</span>
                  </div>
                )}
                {registrationSuccess && (
                  <div ref={registrationSuccessRef} role="status" className="mb-4 alert alert-success">
                    <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                    <span className="flex-1">{registrationSuccess}</span>
                  </div>
                )}
                {/* Outside the status region, so a screen reader announces the ticket, not a button. */}
                {registrationSuccess && canInvite && registered && (
                  <div className="-mt-2 mb-4 flex justify-end">
                    <Button type="button" size="sm" variant="outline" data-testid="walkin-invite" onClick={() => setInviting(true)}>
                      Invite to the portal
                    </Button>
                  </div>
                )}
                {registered && (
                  <PortalAccessDialog
                    open={inviting}
                    onOpenChange={setInviting}
                    patientId={registered.patientId}
                    patientName={registered.name}
                    canInvite={canInvite}
                  />
                )}

                {repeatAsked && (
                  <div className="mb-4">
                    <RepeatTestPrompt
                      message={repeatAsked.message}
                      loading={isRegistering}
                      onConfirm={() => register({ asRecord: repeatAsked.asRecord, confirmRepeat: true })}
                      onBack={() => setRepeatAsked(null)}
                    />
                  </div>
                )}
                {sexLimitAsked && (
                  <div className="mb-4">
                    <SexLimitPrompt
                      message={sexLimitAsked.message}
                      loading={isRegistering}
                      onConfirm={(reason) => register({
                        asRecord: sexLimitAsked.asRecord,
                        confirmNew: sexLimitAsked.confirmNew,
                        confirmRepeat: sexLimitAsked.confirmRepeat,
                        sexLimitReason: reason,
                      })}
                      onBack={() => setSexLimitAsked(null)}
                    />
                  </div>
                )}

                {possibleDuplicate && alreadyWaiting && (
                  <div data-testid="already-waiting" role="alert" className="mb-4 space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5">
                    <p className="m-0 text-note font-semibold text-emerald-900">
                      {possibleDuplicate.first_name} {possibleDuplicate.last_name} is already in today&apos;s queue
                      {alreadyWaiting.queueNumber ? ` with ticket ${alreadyWaiting.queueNumber}` : ''}, waiting to pay.
                    </p>
                    <p className="m-0 text-fine leading-relaxed text-emerald-800">
                      If you just registered them and the connection dropped, it went through: send them to the cashier.
                      To add a test, use Edit Tests on their row in the queue.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" onClick={() => { setPossibleDuplicate(null); setAlreadyWaiting(null); resetForm(); onRegistered?.(); }}>
                        Done
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={isRegistering} onClick={() => register({ confirmNew: true })}>
                        No, this is someone new
                      </Button>
                    </div>
                  </div>
                )}

                {possibleDuplicate && !alreadyWaiting && (
                  <div data-testid="possible-duplicate" role="alert" className="mb-4 space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3.5">
                    <p className="m-0 text-note font-semibold text-amber-900">
                      {possibleDuplicate.first_name} {possibleDuplicate.last_name}, born{' '}
                      {String(possibleDuplicate.birthdate).slice(0, 10)}, is already on file
                      {possibleDuplicate.contact_number ? ` (${possibleDuplicate.contact_number})` : ''}.
                    </p>
                    <p className="m-0 text-fine leading-relaxed text-amber-800">
                      Is this the same person? Using the record on file keeps their visits and results together.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" loading={isRegistering} onClick={() => register({ asRecord: possibleDuplicate })}>
                        Use the record on file
                      </Button>
                      <Button type="button" size="sm" variant="outline" disabled={isRegistering} onClick={() => register({ confirmNew: true })}>
                        No, register someone new
                      </Button>
                    </div>
                  </div>
                )}

                {registrationError && (
                  <div ref={registrationErrorRef} role="alert" className="mb-4 alert alert-error">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>{registrationError}</span>
                  </div>
                )}

                <form onSubmit={handleWalkInRegister} className="@container space-y-4">
                  {/* Two columns above `@3xl`, split by QUESTION rather than by field count. [1.54.0]

                      CONTAINER queries, not viewport ones. [1.63.0] These were `sm:` and `lg:`,
                      which ask how wide the WINDOW is — the wrong question once this same form
                      also renders in the reception queue's 400px side column. At 1920 the viewport
                      breakpoints all fired, so the narrow column got a three-across field row and
                      rendered "Dela C", "S..." and "0917'". The form now asks how wide ITS OWN
                      container is, and lays out correctly in both places with no prop to thread
                      or duplicate.

                      This was one max-w-3xl column on a screen twice that wide: the right half of
                      a reception terminal sat empty while the form ran off the bottom, so the
                      person registering a patient standing at the desk was scrolling.

                      Left is WHO — the patient record, and the only fields that are required.
                      Right is WHY THEY CAME — what to run, who referred them, what to note. They
                      are answered at different moments of the same conversation, and keeping them
                      apart means the required half is complete and visible before the optional
                      half is even looked at. */}
                  <div className="grid grid-cols-1 gap-x-8 gap-y-4 @3xl:grid-cols-2">
                  <div className="space-y-4">
                  <div className="grid grid-cols-1 @md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="field-label" htmlFor="wi-first">First Name <span className="text-rose-600">*</span></label>
                      <Input
                        id="wi-first"
                        placeholder="Juan"
                        value={newPatient.firstName}
                        onChange={e => setNewPatient({...newPatient, firstName: e.target.value})}
                        disabled={isRegistering}
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="field-label" htmlFor="wi-last">Last Name <span className="text-rose-600">*</span></label>
                      <Input
                        id="wi-last"
                        placeholder="Dela Cruz"
                        value={newPatient.lastName}
                        onChange={e => setNewPatient({...newPatient, lastName: e.target.value})}
                        disabled={isRegistering}
                        required
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 @md:grid-cols-3 gap-4">
                    <div className="space-y-1 sm:col-span-2">
                      <label className="field-label" htmlFor="wi-birthdate">Birthdate <span className="text-rose-600">*</span></label>
                      <DateField
                        id="wi-birthdate"
                        value={newPatient.birthdate}
                        onChange={e => setNewPatient({...newPatient, birthdate: e.target.value})}
                        disabled={isRegistering}
                        max={todayStr()}
                        yearRange={BIRTHDATE_YEAR_RANGE}
                        required
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="field-label" htmlFor="receptionistdashboard-sex">Sex <span className="text-rose-600">*</span></label>
                      <Select
                        value={newPatient.sex}
                        onValueChange={val => setNewPatient({...newPatient, sex: val})}
                        disabled={isRegistering}
                      >
                        <SelectTrigger className="rounded-xl" id="receptionistdashboard-sex">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="Male">Male</SelectItem>
                          <SelectItem value="Female">Female</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 @md:grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <label className="field-label" htmlFor="wi-contact">Contact Number</label>
                      <Input
                        id="wi-contact"
                        type="tel"
                        inputMode="tel"
                        placeholder="09171234567"
                        value={newPatient.contactNumber}
                        onChange={e => setNewPatient({...newPatient, contactNumber: e.target.value})}
                        disabled={isRegistering}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="field-label" htmlFor="receptionistdashboard-patient-type">Patient Type <span className="text-rose-600">*</span></label>
                      <Select
                        value={newPatient.patientTypeId}
                        onValueChange={val => setNewPatient({...newPatient, patientTypeId: val})}
                        disabled={isRegistering}
                      >
                        <SelectTrigger className="rounded-xl" id="receptionistdashboard-patient-type">
                          <SelectValue placeholder="Select patient type" />
                        </SelectTrigger>
                        <SelectContent>
                          {patientTypes.map(t => (
                            <SelectItem key={t.id} value={t.id.toString()}>
                              {t.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="field-label" htmlFor="wi-address">Home Address</label>
                    <Input
                      id="wi-address"
                      placeholder="Barangay, City, Province"
                      value={newPatient.address}
                      onChange={e => setNewPatient({...newPatient, address: e.target.value})}
                      disabled={isRegistering}
                    />
                  </div>

                  {/* Where this patient's RESULTS will be sent. [1.60.0]
                      Asked HERE, at the counter, because this is the only moment the patient is
                      standing in front of somebody who can ask. A walk-in has no web account, so
                      before this there was nowhere to record an address for them at all — the
                      clinic could release a report and then have no way to send it. Measured on
                      the day it was added: 54 of 56 active patients had no address of any kind.

                      Optional, and it must stay optional: a patient entitled to their result is
                      never turned away for not having email. */}
                  <div className="space-y-1">
                    <label className="field-label" htmlFor="wi-email">Email for results</label>
                    <Input
                      id="wi-email"
                      type="email"
                      placeholder="juan.delacruz@example.com"
                      value={newPatient.email}
                      onChange={e => setNewPatient({...newPatient, email: e.target.value})}
                      disabled={isRegistering}
                    />
                    <p className="m-0 text-micro text-slate-500">
                      Released reports are sent here. Leave blank if they will collect a printed copy.
                    </p>
                  </div>

                  </div>

                  {/* ── Right: why they came ───────────────────────────────────────────────── */}
                  <div className="space-y-4">
                  {/* Tests, chosen here rather than on a second screen. [1.26.0]
                      Reception used to register the patient, then find them again in the queue to
                      attach anything — two screens for one interaction at the busiest point of the
                      day, and a visit whose second half never happened reaches the cashier as a
                      zero bill. Required since [1.129.0], and sent with the visit in one request. The picker also totals the selection, so the price can be quoted
                      across the desk, and shows any preparation while the patient is still
                      standing there. */}
                  <div className="space-y-1.5">
                    <label className="field-label">
                      Tests Requested
                      {/* Required [1.129.0]: a visit with nothing on it has nothing to do or bill. */}
                      <span className="ml-0.5 text-rose-600" aria-hidden="true">*</span>
                    </label>
                    <TestPicker
                      tests={testCatalog}
                      selectedIds={walkInTestIds}
                      onToggle={(id) => setWalkInTestIds((prev) => (
                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                      ))}
                      packages={packages}
                      selectedPackageIds={walkInPackageIds}
                      onTogglePackage={(id) => setWalkInPackageIds((prev) => (
                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                      ))}
                      disabled={isRegistering}
                      maxHeight="max-h-44"
                      patientSex={newPatient.sex}
                    />
                  </div>

                  <ReferringPhysicianFields
                    idPrefix="wi-ref"
                    physician={referringPhysician}
                    prc={referringPhysicianPrc}
                    onPhysicianChange={setReferringPhysician}
                    onPrcChange={setReferringPhysicianPrc}
                    disabled={isRegistering}
                  />

                  <div className="space-y-1">
                    <label className="field-label" htmlFor="wi-notes">Visit Notes / Referral Reason</label>
                    <Input
                      id="wi-notes"
                      placeholder="Walk-in referral for Abdominal Ultrasound..."
                      value={visitNotes}
                      onChange={e => setVisitNotes(e.target.value)}
                      disabled={isRegistering}
                    />
                  </div>
                  <label className="flex cursor-pointer items-start gap-2 text-note text-slate-700" htmlFor="wi-pregnant">
                    <input
                      id="wi-pregnant"
                      type="checkbox"
                      className="mt-1"
                      checked={pregnant}
                      disabled={isRegistering}
                      onChange={(e) => setPregnant(e.target.checked)}
                    />
                    <span>
                      {/* [1.202.0] The clinic: "we ask for the prenatal book". */}
                      <span className="font-semibold">Pregnant (prenatal book seen)</span>
                      <span className="block text-fine text-slate-500">For a female patient whose prenatal book you have seen: she is seen ahead of regular patients.</span>
                    </span>
                  </label>
                  {/* [1.202.0] The packages are for pregnant patients: asked whenever one is on the visit. */}
                  {walkInPackageIds.length > 0 && !pregnant && (
                    <div data-testid="prenatal-book-question" className="alert alert-info flex-wrap">
                      <span className="min-w-0 flex-1">This visit has a prenatal package. Was the prenatal book seen?</span>
                      <Button type="button" size="sm" variant="outline" disabled={isRegistering} onClick={() => setPregnant(true)}>
                        Yes, prenatal book seen
                      </Button>
                    </div>
                  )}

                  </div>
                  </div>

                  {/* Below sm the button takes the row and its label wraps: at 320 px with 130% text the
                      one-line label ran past the sheet. The label stays word for word; specs find it by it. */}
                  <div className="flex justify-end pt-3">
                    <Button type="submit" className="font-bold text-xs px-6 py-2 rounded-xl max-sm:h-auto max-sm:w-full max-sm:whitespace-normal max-sm:text-center" disabled={isRegistering}>
                      {isRegistering ? 'Registering…' : 'Register Walk-In & Issue Queue Ticket'}
                    </Button>
                  </div>
                </form>
              </Frame>
  );
};

export default WalkInRegistration;

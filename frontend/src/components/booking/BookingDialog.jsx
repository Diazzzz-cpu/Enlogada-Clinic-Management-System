import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '../ui/dialog';
import SlotPicker from './SlotPicker';
import TestPicker from './TestPicker';
import EvidenceUpload from './EvidenceUpload';
import BookingConfirmation from '../BookingConfirmation';
import api from '../../config/api';
import { ageFromBirthdate, formatAppointmentDate } from '../../lib/date';
import { readOnlineBooking } from '../../lib/onlineBooking';
import { beThereByLabel } from '../../lib/arrivalWindows';
import { seniorRefusal } from '../../lib/statutoryDiscount';
import { useClinic } from '../../lib/clinic';
import { DOCUMENT_MAX_EDGE } from '../../lib/cardImage';
import { useEvidenceFile } from '../../hooks/useEvidenceFile';
import { useScrollIntoViewOnSet } from '../../hooks/useScrollIntoViewOnSet';
import { PlusCircle, AlertCircle } from 'lucide-react';
import { readDraft, writeDraft, clearDraft, fileToStored, storedToFile } from '../../lib/formDraft';

const DOCTOR_REQUEST_IMAGE = { name: 'doctor-request.jpg', maxEdge: DOCUMENT_MAX_EDGE };
const DISCOUNT_ID_IMAGE = { name: 'discount-id.jpg', maxEdge: DOCUMENT_MAX_EDGE };

// [1.173.0] Where a booking in progress is kept across a reload (lib/formDraft.js).
const DRAFT_KEY = 'booking';

const EMPTY_BOOKING = {
  scheduledDate: '',
  scheduledTime: '',
  testIds: [],
  packageIds: [],
  hmoProviderId: '',
  hmoApprovalCode: '',
  // [1.146.0] A Senior Citizen or PWD discount, declared with the ID number and a photo of the ID.
  discountKind: 'none',
  discountIdNumber: '',
  // [1.202.0] The patient's tick: "I will be at the clinic by 9:40 AM. I understand patients who arrive
  // before me are served first." Cleared whenever the window changes, so it is always for the time shown.
  arrivalAcknowledged: false,
};

/**
 * Booking a diagnostic appointment, from the patient's own portal.
 *
 * Extracted from ClientDashboard.jsx, which stood at 1,878 lines against a documented 300-500
 * rule. This is the largest single thing that page did and the most self-contained: a wizard with
 * its own steps, its own error surface, its own HMO-card upload and its own submit.
 *
 * It owns its state rather than taking it as props. Passing the twenty-odd values the dialog
 * touches down from the page would have moved the lines without moving the complexity — the page
 * would still have had to reason about `bookingStep` and the card's preview while rendering a
 * results table. What crosses the boundary now is only what genuinely belongs to both: which
 * patient is selected, what the clinic sells, who it is accredited with, and a callback so the
 * page can refresh its lists once a booking exists.
 */
const BookingDialog = ({ selectedProfileId, selectedProfile, testCatalog, packages = [], hmoProviders, onBooked }) => {
  const [showBooking, setShowBooking] = useState(false);
  const [bookingStep, setBookingStep] = useState(1);
  const [isBooking, setIsBooking] = useState(false);
  // The booking's uploads. [1.106.0] The doctor's signed request names the doctor and the tests in
  // the doctor's own hand, so the patient no longer types the doctor's name or clinical notes. An
  // HMO claim needs it and the card; self-pay may attach it and does not have to [1.107.0].
  const cardPhoto = useEvidenceFile();
  const doctorRequest = useEvidenceFile(DOCTOR_REQUEST_IMAGE);
  const discountId = useEvidenceFile(DISCOUNT_ID_IMAGE);
  const [bookingData, setBookingData] = useState(EMPTY_BOOKING);

  // UI/UX Modernization Phase 10: holds the full confirmation payload (not just a success
  // string) so BookingConfirmation.jsx can render a durable QR/reference/queue-ticket card
  // instead of the old plain-text message that auto-closed after 4 seconds.
  const [bookingConfirmation, setBookingConfirmation] = useState(null);
  const [bookingError, setBookingError] = useState('');
  // [1.157.0] The error sits above the form and Submit below it: a patient refused after scrolling
  // down saw nothing happen at all.
  const bookingErrorRef = useScrollIntoViewOnSet(bookingError);

  // Slot availability lives in SlotPicker, which fetches it itself. This counter is the one thing
  // the page still needs to say about it: bump it to make the grid refetch after a 409, when the
  // slot the patient chose turned out to have gone.
  const [slotsRefreshKey, setSlotsRefreshKey] = useState(0);
  // [1.202.0] The window chosen, as availability describes it: when to be there, and the tick to give.
  const [chosenWindow, setChosenWindow] = useState(null);

  // [1.153.0] No payment account published means no online booking, so say so before the form. Read
  // each time the dialog opens. A failed read leaves it open: the server has the last word.
  const clinic = useClinic();
  const [bookingClosed, setBookingClosed] = useState(false);
  useEffect(() => {
    if (!showBooking) return undefined;
    let current = true;
    readOnlineBooking()
      .then(({ open }) => { if (current) setBookingClosed(!open); })
      .catch(() => { if (current) setBookingClosed(false); });
    return () => { current = false; };
  }, [showBooking]);

  // The card is identity evidence, so it must never outlive the context it was attached in.
  // Left in state it would follow the patient selector: attach your own card, close the dialog,
  // switch to your child's profile, and their claim is filed against your member number. The
  // doctor's request names the patient too, so it goes with it.
  const clearCard = cardPhoto.clear;
  const clearDoctorRequest = doctorRequest.clear;
  const clearDiscountId = discountId.clear;
  const clearEvidence = useCallback(() => {
    clearCard();
    clearDoctorRequest();
    clearDiscountId();
  }, [clearCard, clearDoctorRequest, clearDiscountId]);

  // Switching patient invalidates any evidence already chosen, for the same reason.
  //
  // [1.151.0] And everything else typed for the last one. Only the files used to go, so a booking
  // started for a parent reopened for a child with the parent's date, tests, HMO, and the Senior
  // discount with their OSCA number, the box blank because the child may not choose it.
  //
  // [1.173.0] Then whatever this patient had entered before the page reloaded is put back, photos and
  // step included, and the dialog reopens if it was open: choosing a photo on a phone can send the
  // browser to the background, where Android may discard the page.
  const restoreCard = cardPhoto.restore;
  const restoreDoctorRequest = doctorRequest.restore;
  const restoreDiscountId = discountId.restore;
  const hydratedFor = useRef(null);
  useEffect(() => {
    clearEvidence();
    setBookingData(EMPTY_BOOKING);
    setBookingStep(1);
    setBookingError('');
    const draft = readDraft(DRAFT_KEY);
    if (selectedProfileId && draft && String(draft.profileId) === String(selectedProfileId)) {
      setBookingData({ ...EMPTY_BOOKING, ...draft.data });
      setBookingStep(draft.step === 2 ? 2 : 1);
      restoreCard(storedToFile(draft.files?.card));
      restoreDoctorRequest(storedToFile(draft.files?.doctor));
      restoreDiscountId(storedToFile(draft.files?.discount));
      if (draft.open) setShowBooking(true);
    }
    hydratedFor.current = selectedProfileId;
  }, [selectedProfileId, clearEvidence, restoreCard, restoreDoctorRequest, restoreDiscountId]);

  // Kept as it is entered. A finished booking leaves nothing behind.
  const cardFile = cardPhoto.file;
  const doctorFile = doctorRequest.file;
  const discountFile = discountId.file;
  useEffect(() => {
    if (!selectedProfileId || hydratedFor.current !== selectedProfileId) return undefined;
    if (bookingConfirmation) {
      clearDraft(DRAFT_KEY);
      return undefined;
    }
    let current = true;
    const timer = setTimeout(async () => {
      const [card, doctor, discount] = await Promise.all([
        fileToStored(cardFile), fileToStored(doctorFile), fileToStored(discountFile),
      ]);
      if (!current) return;
      writeDraft(DRAFT_KEY, {
        profileId: selectedProfileId, open: showBooking, step: bookingStep, data: bookingData,
        files: { card, doctor, discount },
      });
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [selectedProfileId, showBooking, bookingStep, bookingData, cardFile, doctorFile, discountFile, bookingConfirmation]);

  // The Self-Pay option carries the string 'none' rather than an empty value, so a bare
  // truthiness check treated self-pay as an HMO selection. Nothing chosen is self-pay too.
  const isHmo = Boolean(bookingData.hmoProviderId) && bookingData.hmoProviderId !== 'none';
  // [1.107.0] When the doctor's request is required: referralService.referralRequirement's rule,
  // said here so the field is marked before the patient submits rather than refused after.
  const needsDoctorRequest = isHmo;
  // [1.146.0] PWD for anyone. An online booking is paid before the visit, so the discount is claimed here or
  // never. [1.203.0] Senior Citizen is ALWAYS shown: hidden for a younger profile it read as broken. Under
  // 60 it is disabled, with the reason beside it in words; an age that cannot be worked out leaves it
  // choosable, and the server decides (discountService.assertEligible, the same SENIOR_AGE).
  const profileAge = ageFromBirthdate(selectedProfile?.birthdate);
  const seniorBlocked = seniorRefusal(profileAge);
  const declaring = bookingData.discountKind === 'senior' || bookingData.discountKind === 'pwd';

  const handleBookAppointment = async (e) => {
    e.preventDefault();
    if (isBooking) return; // a second submit while the first is still in flight books twice
    setBookingError('');
    setBookingConfirmation(null);

    const { scheduledDate, scheduledTime, testIds, packageIds, hmoProviderId, hmoApprovalCode } = bookingData;
    if (!scheduledDate || !scheduledTime || (testIds.length === 0 && packageIds.length === 0)) {
      setBookingError('Date, Time, and at least one diagnostic test are required.');
      return;
    }

    const hmo = isHmo
      ? { providerId: parseInt(hmoProviderId, 10), approvalCode: hmoApprovalCode || null }
      : null;

    // The same two rules the server holds (referralService, hmoService), said before the request
    // rather than after it.
    if (needsDoctorRequest && !doctorRequest.file) {
      setBookingError("Please upload your doctor's request / notes — your HMO approves these tests against it.");
      return;
    }
    if (hmo && !cardPhoto.file) {
      setBookingError('Please attach a photo of your HMO card to claim HMO coverage.');
      return;
    }
    // [1.203.0] A restored draft cannot carry a Senior Citizen choice the profile may not make.
    if (bookingData.discountKind === 'senior' && seniorBlocked) {
      setBookingError(seniorBlocked);
      return;
    }
    if (declaring && !bookingData.discountIdNumber.trim()) {
      setBookingError(`Please give your ${bookingData.discountKind === 'senior' ? 'OSCA (Senior Citizen)' : 'PWD'} ID number.`);
      return;
    }
    if (declaring && !discountId.file) {
      setBookingError('Please attach a photo of your ID: the clinic checks it before the discount is given.');
      return;
    }
    // [1.202.0] The same rule the server holds: a booking holds no place in line, and the patient says so.
    if (!bookingData.arrivalAcknowledged) {
      setBookingError(chosenWindow?.beThereBy
        ? `Please tick that you will be at the clinic by ${beThereByLabel(chosenWindow)}, and that patients who arrive before you are served first.`
        : 'Please tick that you will be at the clinic in time, and that patients who arrive before you are served first.');
      return;
    }

    setIsBooking(true);
    try {
      // One call. The appointment, its tests and any HMO claim are written in a single
      // transaction server-side — previously these were three sequential requests, and a failure
      // after the first left a booking the patient had been told did not happen, holding a slot
      // their own retry was then refused.
      //
      // Always multipart since [1.106.0], with or without a file: one shape for every booking, so
      // attaching the optional doctor's request to a self-pay booking changes nothing else.
      const fd = new FormData();
      fd.append('patientId', String(parseInt(selectedProfileId, 10)));
      fd.append('scheduledDate', scheduledDate);
      fd.append('scheduledTime', scheduledTime);
      // The [] suffix matters: it makes a single test arrive as a one-element array rather
      // than a bare string, which a plain repeated field would not.
      fd.append('arrivalAcknowledged', 'true');
      testIds.forEach((id) => fd.append('testIds[]', String(parseInt(id, 10))));
      packageIds.forEach((id) => fd.append('packageIds[]', String(parseInt(id, 10))));
      if (doctorRequest.file) fd.append('doctorRequest', doctorRequest.file, doctorRequest.file.name);
      if (declaring) {
        fd.append('discountKind', bookingData.discountKind);
        fd.append('discountIdNumber', bookingData.discountIdNumber.trim());
        fd.append('discountId', discountId.file, discountId.file.name);
      }
      if (hmo) {
        fd.append('hmo[providerId]', String(hmo.providerId));
        if (hmo.approvalCode) fd.append('hmo[approvalCode]', hmo.approvalCode);
        fd.append('hmoCard', cardPhoto.file, cardPhoto.file.name);
      }

      // The header override is load-bearing, not decoration: the axios instance defaults to
      // application/json, and posting FormData under that header serialises the form to JSON
      // and silently drops the file. AvatarUpload.jsx does the same for the same reason.
      const response = await api.post('/appointments', fd, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });

      const appt = response.data.data.appointment;
      const { visitTests = [], hmoRequest } = response.data.data;

      // Summed from the rows the SERVER wrote, never from the prices the picker was showing. A
      // package expands into one visit_test per component with its allocated share of the fixed
      // price [1.45.0], so the picker's own figure would be the list total of the parts — higher
      // than the bill, on the one screen telling a patient what to send to a bank.
      //
      // [1.146.0] And the server's own bill when it sends one: a declared Senior Citizen / PWD
      // discount makes the amount to pay less than the sum of the tests.
      const amountDue = response.data.data.amountDue != null
        ? Number(response.data.data.amountDue)
        : visitTests.reduce((sum, t) => sum + Number(t.price_at_time || 0), 0);

      setBookingConfirmation({
        // Carried through so the confirmation can take the payment itself rather than sending the
        // patient to Appointments to find it. Present on both branches — the INSERT is
        // `RETURNING *`, and the already-booked branch returns the existing row.
        visitId: appt.patient_visit_id,
        // When the slot is released if it is not paid for. [1.123.0]
        heldUntil: appt.held_until || null,
        referenceCode: appt.appointment_reference,
        queueNumber: appt.queue_number,
        patientName: selectedProfile ? `${selectedProfile.first_name} ${selectedProfile.last_name}` : '',
        scheduledDate: formatAppointmentDate(bookingData.scheduledDate),
        scheduledTime: bookingData.scheduledTime,
        // [1.193.0] The window's end, so the confirmation says the whole window.
        windowEnd: appt.window_end || null,
        // [1.202.0] When to be there, as the server worked it out for this booking.
        beThereBy: appt.be_there_by || chosenWindow?.beThereBy || null,
        arrivalSentence: appt.arrival_sentence || chosenWindow?.arrivalSentence || null,
        amountDue,
        // What the pay panel asks the patient to confirm before paying. [1.122.0] The rows the
        // server wrote, named from the catalogue the picker showed.
        tests: visitTests.map((vt) => {
          const listed = (testCatalog || []).find((t) => String(t.id) === String(vt.test_id));
          // [1.202.0] Its result time and department, for "Results are usually ready about ..." and "Laboratory first".
          return { name: listed?.name || 'Test', price: vt.price_at_time, result_minutes: listed?.result_minutes ?? null, category_name: listed?.category_name ?? null };
        }),
        // [1.151.0] A re-sent booking files no new claim, but may be waiting on the first one.
        isHmo: !!hmoRequest || Boolean(response.data.data.hmoPending)
      });
      setBookingData(EMPTY_BOOKING);
      clearEvidence();
      onBooked?.();
    } catch (err) {
      // [1.151.0] No answer at all is a connection, not a refusal, and pressing Submit again is
      // safe: the same patient, date and time finds the booking if it did go through.
      setBookingError(err.response?.data?.message || (err.response
        ? 'Couldn’t book appointment'
        : "We couldn't reach the clinic. Check your connection and press Submit again."));
      if (err.response?.status === 409 && bookingData.scheduledDate) {
        setSlotsRefreshKey((k) => k + 1);
        // [1.151.0] To the step with the time on it: this one says "select a different time" and
        // has none to select.
        setBookingStep(1);
      }
      // The booking either happened completely or not at all, but a request that failed after
      // the server committed (dropped connection) still leaves the client unaware of it —
      // refreshing the list means a booking that does exist shows up rather than being retried.
      onBooked?.();
    } finally {
      setIsBooking(false);
    }
  };

  const handlePackageSelection = (packageId) => {
    setBookingData((prev) => ({
      ...prev,
      packageIds: prev.packageIds.includes(packageId)
        ? prev.packageIds.filter((id) => id !== packageId)
        : [...prev.packageIds, packageId],
    }));
  };

  const handleTestSelection = (testId) => {
    const isSelected = bookingData.testIds.includes(testId);
    setBookingData({
      ...bookingData,
      testIds: isSelected 
        ? bookingData.testIds.filter(id => id !== testId) 
        : [...bookingData.testIds, testId]
    });
  };

  return (
                  <Dialog open={showBooking} onOpenChange={(open) => {
                    setShowBooking(open);
                    if (!open) {
                      setBookingStep(1);
                      setBookingError('');
                      setBookingConfirmation(null);
                      clearEvidence();
                    }
                  }}>
                    <DialogTrigger asChild>
                      <Button size="lg" disabled={!selectedProfileId} data-tour="book">
                        <PlusCircle className="h-4 w-4" />
                        Book a visit
                      </Button>
                    </DialogTrigger>
                    {/* [1.167.0] On a phone the booking fills the screen and scrolls once: a dialog floating
                        over the portal, with the test list scrolling inside it, gave a thumb two
                        scrolls to choose between. From `sm` it is the dialog it was. */}
                    <DialogContent className="max-w-xl max-sm:inset-0 max-sm:left-0 max-sm:top-0 max-sm:h-[100dvh] max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:content-start max-sm:rounded-none max-sm:border-0 max-sm:p-4 max-sm:pt-5">
                      {selectedProfile?.archived_at && !bookingConfirmation ? (
                        // [1.154.0] Said before the form, as for a clinic with no payment account.
                        <div data-testid="booking-record-inactive" className="space-y-4">
                          <DialogHeader>
                            <DialogTitle className="text-lg font-bold text-slate-900">
                              This record is inactive
                            </DialogTitle>
                            <DialogDescription>
                              {selectedProfile.first_name}&apos;s record has been archived by the clinic, so it
                              cannot be booked online. Past results can still be read here. Please call{' '}
                              {clinic.phone}, and the clinic can restore it.
                            </DialogDescription>
                          </DialogHeader>
                          <div className="flex justify-end">
                            <Button type="button" variant="outline" onClick={() => setShowBooking(false)}>
                              Close
                            </Button>
                          </div>
                        </div>
                      ) : bookingClosed && !bookingConfirmation ? (
                        <div data-testid="booking-closed" className="space-y-4">
                          <DialogHeader>
                            <DialogTitle className="text-lg font-bold text-slate-900">
                              Online booking is closed for now
                            </DialogTitle>
                            <DialogDescription>
                              The clinic has no online payment account set up at the moment, and a booking
                              online is paid for online. Please call {clinic.phone}, or come to the clinic
                              as a walk-in.
                            </DialogDescription>
                          </DialogHeader>
                          <div className="flex justify-end">
                            <Button type="button" variant="outline" onClick={() => setShowBooking(false)}>
                              Close
                            </Button>
                          </div>
                        </div>
                      ) : bookingConfirmation ? (
                        <BookingConfirmation
                          {...bookingConfirmation}
                          onClose={() => setShowBooking(false)}
                          onPaymentChanged={onBooked}
                        />
                      ) : (
                        <>
                      <DialogHeader className="max-sm:pr-8 max-sm:text-left">
                        <DialogTitle className="text-lg font-bold text-slate-900 max-sm:text-base">
                          Book Diagnostic Appointment
                        </DialogTitle>
                        <DialogDescription>
                          Schedule a diagnostic test for <strong>{selectedProfile?.first_name} {selectedProfile?.last_name}</strong>.
                        </DialogDescription>
                      </DialogHeader>

                      <form onSubmit={handleBookAppointment} className="space-y-4 pt-2">
                        {bookingError && (
                          <div ref={bookingErrorRef} role="alert" className="alert alert-error">
                            <AlertCircle className="w-4 h-4 flex-shrink-0" />
                            <span>{bookingError}</span>
                          </div>
                        )}

                        {/* The steps, once. [1.80.0] A numbered progress bar in the header called them
                            "Select Tests" and "Schedule & HMO", and these pills right under it called
                            the same two steps "Schedule & Services" and "HMO / Payment Note": one
                            wizard with two sets of names. The pills stay, because they also move
                            between the steps.

                            Two equal columns, not two pills pushed apart. On a 360px phone each
                            label wraps to two lines, and a two-line rounded-full pill is a blob;
                            a grid with a real gap and rounded-xl keeps them reading as a pair of
                            tabs. The labels stay whole — the e2e helpers find step two by its
                            accessible name. */}
                        <div className="grid grid-cols-2 gap-2 border-b border-line pb-3">
                          <button
                            type="button"
                            onClick={() => setBookingStep(1)}
                            aria-current={bookingStep === 1 ? 'step' : undefined}
                            className={`text-xs font-bold leading-tight text-center px-3 py-1.5 rounded-xl border-0 cursor-pointer max-sm:px-1 max-sm:py-2 max-sm:text-micro ${bookingStep === 1 ? 'bg-primary text-primary-foreground' : 'bg-gray-100 text-gray-500'}`}
                          >
                            1. Schedule & Services
                          </button>
                          <button
                            type="button"
                            onClick={() => setBookingStep(2)}
                            aria-current={bookingStep === 2 ? 'step' : undefined}
                            className={`text-xs font-bold leading-tight text-center px-3 py-1.5 rounded-xl border-0 cursor-pointer max-sm:px-1 max-sm:py-2 max-sm:text-micro ${bookingStep === 2 ? 'bg-primary text-primary-foreground' : 'bg-gray-100 text-gray-500'}`}
                          >
                            2. HMO &amp; Doctor&apos;s Notes
                          </button>
                        </div>

                        {bookingStep === 1 && (
                          <div className="space-y-4">
                            {/* Same control the reschedule dialog uses. It owns its own availability
                                fetch, so the two cannot disagree about which slots are free. */}
                            <SlotPicker
                              date={bookingData.scheduledDate}
                              time={bookingData.scheduledTime}
                              onDateChange={(d) => setBookingData({ ...bookingData, scheduledDate: d, scheduledTime: '' })}
                              onTimeChange={(t) => setBookingData({ ...bookingData, scheduledTime: t, arrivalAcknowledged: false })}
                              onWindow={setChosenWindow}
                              refreshKey={slotsRefreshKey}
                              // [1.192.0] Each window is measured against the tests chosen.
                              testIds={bookingData.testIds}
                              packageIds={bookingData.packageIds}
                            />

                            {/* The SAME picker reception uses. [1.54.0] This dialog carried its own
                                flat list: 65 services in a 176px scroll box, ungrouped, unsearchable
                                — and it never offered the clinic's PACKAGES at all, so a patient
                                booking online could not buy the bundle that exists precisely to be
                                cheaper than its parts. Reception could; the patient could not.

                                Sharing the control fixes both at once and stops the two lists
                                drifting again, which is how one of them came to be missing a whole
                                product line. */}
                            <div className="space-y-1.5">
                              <label className="field-label">Select Diagnostic Tests</label>
                              <TestPicker
                                tests={testCatalog}
                                selectedIds={bookingData.testIds}
                                onToggle={handleTestSelection}
                                packages={packages}
                                selectedPackageIds={bookingData.packageIds}
                                onTogglePackage={handlePackageSelection}
                                disabled={isBooking}
                                audience="patient"
                                patientSex={selectedProfile?.sex}
                                patientMinor={profileAge !== null && profileAge < 18}
                                footerAction={(
                                  <Button type="button" onClick={() => setBookingStep(2)}>
                                    Next: HMO &amp; Doctor&apos;s Notes &rarr;
                                  </Button>
                                )}
                              />
                            </div>

                            {/* On a phone this button rides in the picker's pinned total bar instead. */}
                            <div className="flex justify-end pt-2 max-sm:hidden">
                              <Button type="button"  onClick={() => setBookingStep(2)}>
                                Next: HMO &amp; Doctor&apos;s Notes &rarr;
                              </Button>
                            </div>
                          </div>
                        )}

                        {bookingStep === 2 && (
                          <div className="space-y-4">
                            {/* Who pays comes first, because it decides what else is asked. [1.107.0]
                                An HMO claim needs the card and the doctor's signed request; self-pay
                                needs neither, and may still attach the request. */}
                            <div className="space-y-1.5">
                              <label className="field-label">
                                HMO Provider
                                <span className="ml-1 font-normal normal-case tracking-normal text-slate-400">(optional)</span>
                              </label>
                              <p className="m-0 text-fine text-slate-500">
                                Choose your HMO to claim coverage — you will need a photo of your HMO card and your doctor&apos;s request. Choose Self-Pay to pay for this visit yourself.
                              </p>
                              {/* [1.159.0] Said before they book, not found out at the till. */}
                              {bookingData.packageIds.length > 0 && (
                                <p data-testid="booking-package-hmo-rule" className="m-0 text-fine text-slate-500">
                                  A package price is for the whole package. If your HMO covers only part of it, each test goes back to its own price.
                                </p>
                              )}
                              <Select
                                value={bookingData.hmoProviderId}
                                onValueChange={val => setBookingData({...bookingData, hmoProviderId: val})}
                              >
                                <SelectTrigger className="rounded-xl">
                                  <SelectValue placeholder="Select HMO Provider if applicable" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none">Self-Pay / None</SelectItem>
                                  {hmoProviders.map(hmo => (
                                    <SelectItem key={hmo.id} value={hmo.id.toString()}>
                                      {hmo.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </div>

                            {isHmo && (
                              <>
                                <div className="space-y-1.5">
                                  <label htmlFor="clientdashboard-hmo-authorization-loa-code" className="field-label">HMO Authorization / LOA Code</label>
                                  <Input id="clientdashboard-hmo-authorization-loa-code"
                                    placeholder="Enter approval or card LOA number"
                                    value={bookingData.hmoApprovalCode}
                                    onChange={e => setBookingData({...bookingData, hmoApprovalCode: e.target.value})}
                                  />
                                </div>

                                <EvidenceUpload
                                  id="booking-hmo-card"
                                  label="Photo of your HMO card"
                                  hint="Take a photo of the front of your card, or choose one you already have. Make sure the member number is readable."
                                  previewAlt="The HMO card photo you attached"
                                  readCheck="Can you read your member number in this photo? If not, take another."
                                  pdfCheck="Check it shows the front of your card with the member number readable."
                                  evidence={cardPhoto}
                                  disabled={isBooking}
                                />
                              </>
                            )}

                            {/* [1.106.0] The signed request names the doctor and the tests in the
                                doctor's own hand, which is why this step no longer asks the patient
                                to type the doctor's name or their symptoms. Reception reads it at
                                check-in. "Doctor's Notes" beside it because that is what many
                                patients call the paper. [1.107.0] */}
                            <EvidenceUpload
                              id="booking-doctor-request"
                              label="Doctor's Request / Doctor's Notes"
                              hint={isHmo
                                ? "Your HMO approves these tests against it. Attach a photo or scan of the request your doctor signed — make sure the doctor's name, signature and the tests are clear."
                                : "Not needed when you pay for the visit yourself. If your doctor gave you a signed request or notes for these tests, attach a photo or scan and the clinic will have it ready when you arrive."}
                              previewAlt="The doctor's request you attached"
                              readCheck="Can you clearly read the doctor's name, signature and the tests? If not, take another photo."
                              pdfCheck="Check it shows the doctor's name, signature and the tests."
                              evidence={doctorRequest}
                              required={needsDoctorRequest}
                              disabled={isBooking}
                            />

                            {/* [1.146.0] A Senior Citizen or PWD discount. An online booking is paid
                                before the visit and a receipt is final, so it is claimed here, with
                                the ID; whoever takes the payment checks the ID before it is given. */}
                            <div className="space-y-1.5" data-testid="booking-discount">
                              <label className="field-label">
                                Senior Citizen or PWD?
                                <span className="ml-1 font-normal normal-case tracking-normal text-slate-400">(optional)</span>
                              </label>
                              <p className="m-0 text-fine text-slate-500">
                                Senior citizens and persons with disability get 20% off. Give your ID number and a
                                photo of the ID: the clinic checks it before your payment is confirmed, and the front
                                desk asks to see it when you arrive.
                              </p>
                              {/* [1.203.0] Radio buttons, not a dropdown: a disabled choice and why it is
                                  disabled have to be readable without opening anything, on a phone too. */}
                              <div role="radiogroup" aria-label="Senior Citizen or PWD discount" className="space-y-1.5">
                                {[
                                  ['none', 'No discount'],
                                  ['senior', 'Senior Citizen (OSCA ID)'],
                                  ['pwd', 'Person with disability (PWD ID)'],
                                ].map(([val, label]) => {
                                  const blocked = val === 'senior' && Boolean(seniorBlocked);
                                  return (
                                    <div key={val}>
                                      <label
                                        htmlFor={`booking-discount-${val}`}
                                        data-testid={`booking-discount-${val}`}
                                        className={`flex items-center gap-2.5 rounded-xl border border-line px-3 py-2 text-sm ${blocked ? 'cursor-not-allowed bg-slate-50 text-slate-400' : 'cursor-pointer has-[:checked]:border-brand-400 has-[:checked]:bg-brand-50'}`}
                                      >
                                        <input
                                          type="radio"
                                          id={`booking-discount-${val}`}
                                          name="booking-discount-kind"
                                          value={val}
                                          checked={bookingData.discountKind === val}
                                          disabled={isBooking || blocked}
                                          aria-describedby={blocked ? 'booking-senior-reason' : undefined}
                                          onChange={() => setBookingData({
                                            ...bookingData,
                                            discountKind: val,
                                            // [1.202.0] Pre-filled with the number the clinic noted on the record, never over one typed.
                                            discountIdNumber: bookingData.discountIdNumber.trim()
                                              ? bookingData.discountIdNumber
                                              : (val === 'senior' ? selectedProfile?.senior_id_number : val === 'pwd' ? selectedProfile?.pwd_id_number : '') || '',
                                          })}
                                          className="h-4 w-4 flex-shrink-0 accent-brand-500"
                                        />
                                        <span className="font-semibold">{label}</span>
                                      </label>
                                      {blocked && (
                                        <p id="booking-senior-reason" data-testid="booking-senior-reason" className="m-0 mt-1 pl-1 text-fine text-slate-600">
                                          {seniorBlocked}
                                        </p>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            </div>

                            {declaring && (
                              <>
                                <div className="space-y-1.5">
                                  <label htmlFor="booking-discount-id-number" className="field-label">
                                    {bookingData.discountKind === 'senior' ? 'OSCA ID number' : 'PWD ID number'}
                                  </label>
                                  <Input id="booking-discount-id-number"
                                    value={bookingData.discountIdNumber}
                                    maxLength={50}
                                    onChange={(e) => setBookingData({ ...bookingData, discountIdNumber: e.target.value })}
                                  />
                                </div>
                                <EvidenceUpload
                                  id="booking-discount-id"
                                  label="Photo of your ID"
                                  hint="The front of the ID, with your name and ID number readable."
                                  previewAlt="The ID photo you attached"
                                  readCheck="Can you read your name and ID number in this photo? If not, take another."
                                  pdfCheck="Check it shows your name and ID number."
                                  evidence={discountId}
                                  required
                                  disabled={isBooking}
                                />
                              </>
                            )}

                            {/* [1.202.0] It cannot be missed: a booking holds no place in line, and the
                                patient ticks that they know it, for the time worked out for their window. */}
                            <label
                              htmlFor="booking-arrival-acknowledged"
                              data-testid="arrival-acknowledgement"
                              className="flex cursor-pointer items-start gap-2.5 rounded-xl border-2 border-brand-500 bg-brand-50 p-3"
                            >
                              <input
                                type="checkbox"
                                id="booking-arrival-acknowledged"
                                checked={Boolean(bookingData.arrivalAcknowledged)}
                                onChange={(e) => setBookingData({ ...bookingData, arrivalAcknowledged: e.target.checked })}
                                disabled={isBooking}
                                className="mt-0.5 h-4 w-4 flex-shrink-0 rounded text-brand-600 focus:ring-brand-500"
                              />
                              <span className="text-sm font-semibold text-brand-900">
                                {chosenWindow?.acknowledgement
                                  || 'I will be at the clinic before my window starts. I understand patients who arrive before me are served first.'}
                              </span>
                            </label>

                            {/* [1.203.0] Wraps on a narrow phone at large text: Submit ran past the edge at 320 px. */}
                            <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-line">
                              <Button type="button" variant="outline" onClick={() => setBookingStep(1)}>
                                &larr; Back
                              </Button>
                              <Button type="submit" loading={isBooking} className="font-bold max-sm:h-auto max-sm:whitespace-normal">
                                Submit Schedule Request
                              </Button>
                            </div>
                          </div>
                        )}
                      </form>
                        </>
                      )}
                    </DialogContent>
                  </Dialog>
  );
};

export default BookingDialog;

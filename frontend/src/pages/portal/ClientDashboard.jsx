import React, { useState, useEffect, useRef } from 'react';
import LoadingState from '../../components/ui/loading-state';
import { TabsContent } from '../../components/ui/tabs';
import RescheduleDialog from '../../components/booking/RescheduleDialog';
import BookingDialog from '../../components/booking/BookingDialog';
import ResultDocument from '../../components/ResultDocument';
import { usePatientProfiles } from '../../hooks/usePatientProfiles';
import { useMyResultHistory } from '../../hooks/useMyResultHistory';
import { useMyAppointments } from '../../hooks/useMyAppointments';
import { useMyPayments } from '../../hooks/useMyPayments';
import { useMyPendingFeedback } from '../../hooks/useMyPendingFeedback';
import { useMyInvitations } from '../../hooks/useMyInvitations';
import { useMyVisits } from '../../hooks/useMyVisits';
import AcceptRecordDialog from '../../components/portal/AcceptRecordDialog';
import { readCodeDraft, DRAFT_KEYS } from '../../lib/formDraft';
import FeedbackDialog from '../../components/portal/FeedbackDialog';
import { useClinicReferenceData } from '../../hooks/useClinicReferenceData';
import PortalLayout from '../../components/portal/PortalLayout';
import PortalBand from '../../components/portal/PortalBand';
import HomeTab from '../../components/portal/HomeTab';
import ResultsTab from '../../components/portal/ResultsTab';
import AppointmentsTab from '../../components/portal/AppointmentsTab';
import PaymentsTab from '../../components/portal/PaymentsTab';
import ProfileTab from '../../components/portal/ProfileTab';
import RefreshButton from '../../components/ui/refresh-button';
import { usePolling } from '../../hooks/usePolling';
import { useFreshness } from '../../hooks/useFreshness';
import PortalTour from '../../components/portal/PortalTour';
import { useAuth } from '../../contexts/AuthContext';
import api from '../../config/api';

/**
 * The patient portal: Home, Appointments, Results, Payments and Profile. [1.81.0]
 *
 * Layout A2 from the gallery Steven picked, in the Flat colouring. The tab is App's (`tab` /
 * `onTabChange`), so going to My Account and back lands on the tab the patient left. It used to be
 * an uncontrolled Tabs that forgot its place on every page change.
 *
 * Every tab opens with its band, then the one Refresh, then the tab itself. Radix unmounts the tabs
 * that are not showing, so the page holds one heading, one Refresh and at most one booking dialog
 * at a time.
 */
const ClientDashboard = ({ onNavigate, tab = 'home', onTabChange }) => {
  const [previewDoc, setPreviewDoc] = useState(null);
  // [1.189.0] The guided tour: by itself on a first sign-in (the server says it has not been seen;
  // missing is not "not seen"), once per visit to the portal, and from "Show me around". It runs on
  // Home, where Book a visit is.
  const { user } = useAuth();
  const [touring, setTouring] = useState(false);
  const tourOffered = useRef(false);
  const showTour = () => { onTabChange?.('home'); setTouring(true); };
  const endTour = () => {
    setTouring(false);
    if (user?.tourSeen === false) api.post('/auth/me/tour-seen').catch(() => {});
  };

  const reference = useClinicReferenceData();
  const profiles = usePatientProfiles();
  useEffect(() => {
    if (tourOffered.current || profiles.loading || user?.tourSeen !== false) return;
    tourOffered.current = true;
    onTabChange?.('home');
    setTouring(true);
  }, [profiles.loading, user?.tourSeen, onTabChange]);
  const results = useMyResultHistory({ patientId: profiles.selectedId });
  const bookings = useMyAppointments();
  const payments = useMyPayments();
  // [1.112.0] Finished visits to rate, and the one being rated.
  const feedback = useMyPendingFeedback();
  const [rating, setRating] = useState(null);
  // [1.136.0] Records the clinic invited this account to accept, the one being accepted, and the
  // walk-in visits of every profile on the account.
  const invitations = useMyInvitations();
  const [accepting, setAccepting] = useState(null);
  // [1.173.0] A record being accepted when the page reloaded, waiting on its emailed code, opens
  // again once the invitations are read (AcceptRecordDialog keeps the ticket).
  const resumedAccept = useRef(false);
  useEffect(() => {
    if (resumedAccept.current || invitations.loading) return;
    resumedAccept.current = true;
    const saved = readCodeDraft(DRAFT_KEYS.acceptRecord);
    if (!saved) return;
    if (saved.for === 'email') { if (invitations.needsEmailCheck) setAccepting({ emailCheck: true }); return; }
    const match = (invitations.invitations || []).find((i) => String(i.id) === saved.for);
    if (match) setAccepting(match);
  }, [invitations.loading, invitations.invitations, invitations.needsEmailCheck]);
  const visits = useMyVisits(profiles.profiles);

  // Returning from the provider's hosted page. The URL flag is presentational only — it says
  // "the browser came back", not "the money arrived", and is deliberately not trusted to mark
  // anything paid. The authoritative update is the signed webhook, so we simply re-fetch and
  // let the server state speak. The query string is then stripped so a refresh doesn't replay
  // the banner.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get('payment');
    if (!outcome) return;

    if (outcome === 'success') {
      bookings.clearPayError();
      bookings.reload();
      payments.reload();
    } else if (outcome === 'cancelled') {
      bookings.notePaymentCancelled();
    }

    window.history.replaceState(window.history.state, '', window.location.pathname);
    // Both reloads are stable useCallbacks; the rule cannot see that through the hook objects,
    // and depending on the objects themselves would re-run this on every render — replaying the
    // banner the last line just stripped the query string to prevent.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One control for all three lists. A patient thinks "has anything changed?", not "reload my
  // payments"; and their own data is a handful of rows, so fetching all three costs nothing.
  const portalLoading = results.loading || bookings.loading || payments.loading;
  const pressedAt = useFreshness(portalLoading, results.error || bookings.error || payments.error);

  // [1.161.0] It keeps up by itself. A patient with this open saw "Pay for your visit" after the cashier
  // had verified the payment, and "Not released yet" over a released report, until they pressed Refresh:
  // on a tab change, on coming back to the window, and every 90 seconds. At most every 15 seconds, and
  // quietly: no skeleton, and a failed read leaves what is on screen.
  const lastRead = useRef(Date.now());
  const [quietAt, setQuietAt] = useState(null);
  const keepUp = async () => {
    if (Date.now() - lastRead.current < 15000) return;
    lastRead.current = Date.now();
    await Promise.all([
      results.reload?.({ quiet: true }), bookings.reload?.({ quiet: true }),
      payments.reload?.({ quiet: true }), visits.reload?.({ quiet: true }),
    ]);
    setQuietAt(new Date());
  };
  usePolling(keepUp, 90000);
  useEffect(() => { keepUp(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);
  const updatedAt = quietAt && (!pressedAt || quietAt > pressedAt) ? quietAt : pressedAt;
  const refreshEverything = () => {
    results.reload?.();
    bookings.reload?.();
    payments.reload?.();
    feedback.reload?.();
    invitations.reload?.();
    visits.reload?.();
  };
  // A record just accepted: it is a profile now, so everything is read again and it is shown.
  const onRecordAccepted = async (patientId) => {
    await profiles.reload();
    profiles.setSelectedId(String(patientId));
    invitations.reload();
    bookings.reload();
    payments.reload();
    feedback.reload();
  };
  const onBooked = () => {
    results.reload();
    bookings.reload();
  };

  if (profiles.loading) {
    return (
      <PortalLayout tab={tab} onTabChange={onTabChange} onNavigate={onNavigate}>
        <LoadingState size="lg" label="Loading your patient profile…" className="py-24" />
      </PortalLayout>
    );
  }

  // The patient portal has no notification bell — email is the only channel that reaches a patient
  // ([1.49.0]). So the sequence is: the clinic releases a result, the email arrives, and the
  // patient switches back to the tab they left open this morning, still showing what it fetched
  // then. This button is the whole answer to that, and the time beside it is how they know it was
  // worth pressing.
  const refresh = <RefreshButton onRefresh={refreshEverything} loading={portalLoading} updatedAt={updatedAt} />;

  const bookButton = (
    <BookingDialog
      selectedProfileId={profiles.selectedId}
      selectedProfile={profiles.selected}
      testCatalog={reference.testCatalog}
      packages={reference.packages}
      hmoProviders={reference.hmoProviders}
      onBooked={onBooked}
    />
  );

  const screen = (band, content, { withRefresh = true } = {}) => (
    <div className="space-y-5">
      {band}
      {withRefresh && <div className="flex justify-end">{refresh}</div>}
      {content}
    </div>
  );

  return (
    <PortalLayout tab={tab} onTabChange={onTabChange} profiles={profiles} onNavigate={onNavigate} onShowTour={showTour} screen={tab}>
      <PortalTour open={touring} onEnd={endTour} />
      <TabsContent value="home" className="m-0">
        <HomeTab
          profiles={profiles}
          results={results}
          bookings={bookings}
          payments={payments}
          onOpenTab={onTabChange}
          onAddProfile={() => { profiles.openAdd(true); onTabChange('profile'); }}
          refresh={refresh}
          bookButton={bookButton}
          feedback={feedback.visits}
          onRate={setRating}
          invitations={invitations}
          onAcceptInvitation={setAccepting}
        />
        <FeedbackDialog
          visit={rating}
          onOpenChange={(open) => { if (!open) setRating(null); }}
          onSent={feedback.reload}
        />
      </TabsContent>

      <TabsContent value="appointments" className="m-0">
        {screen(
          <PortalBand
            title="Visits"
            subtitle="Your bookings and walk-in visits, the pass you show at the front desk, and paying ahead."
            actions={bookButton}
          />,
          <AppointmentsTab bookings={bookings} visits={visits} />
        )}
      </TabsContent>

      <TabsContent value="results" className="m-0">
        {screen(
          <PortalBand title="Results" subtitle="Reports the clinic has released, to read online. The original is at the clinic." />,
          <ResultsTab profiles={profiles} results={results} onPreviewDocument={setPreviewDoc} />
        )}
      </TabsContent>

      <TabsContent value="payments" className="m-0">
        {screen(
          <PortalBand title="Payments" subtitle="What you have paid, with the receipt for each." />,
          <PaymentsTab payments={payments} />
        )}
      </TabsContent>

      {/* No Refresh here: it reloads results, bookings and payments, and nothing on this tab. */}
      <TabsContent value="profile" className="m-0">
        {screen(
          <PortalBand title="Profile" subtitle="The patient's details, and the family on this account." />,
          <div className="max-w-2xl">
            <ProfileTab profiles={profiles} reference={reference} invitations={invitations} onAcceptInvitation={setAccepting} />
          </div>,
          { withRefresh: false }
        )}
      </TabsContent>

      <AcceptRecordDialog
        invitation={accepting}
        onOpenChange={(open) => { if (!open) setAccepting(null); }}
        onAccepted={onRecordAccepted}
        onChanged={invitations.reload}
      />

      <RescheduleDialog
        open={Boolean(bookings.rescheduling)}
        onOpenChange={(open) => { if (!open) bookings.openReschedule(null); }}
        appointment={bookings.rescheduling}
        forPatient
        onRescheduled={() => bookings.reload()}
        onGone={() => bookings.reload()}
      />

      <ResultDocument
        open={Boolean(previewDoc)}
        onOpenChange={(o) => { if (!o) setPreviewDoc(null); }}
        visitTestId={previewDoc?.visitTestId}
        testName={previewDoc?.testName}
        patientName={previewDoc?.patientName}
        fileName={previewDoc?.fileName}
      />
    </PortalLayout>
  );
};

export default ClientDashboard;

import React, { Fragment, useCallback, useEffect, useState } from 'react';
import { Panel, PanelHeader, PanelBody } from '../../components/ui/panel';
import PageHeader from '../../components/ui/page-header';
import RefreshButton from '../../components/ui/refresh-button';
import { useFreshness } from '../../hooks/useFreshness';
import EmptyState from '../../components/ui/empty-state';
import { SearchInput } from '../../components/ui/search-input';
import { Button } from '../../components/ui/button';
import { Badge } from '../../components/ui/badge';
import { SkeletonRows } from '../../components/ui/skeleton';
import Pagination from '../../components/ui/pagination';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table';
import api from '../../config/api';
import PatientEditDialog from '../../components/patients/PatientEditDialog';
import PatientFile from '../../components/patients/PatientFile';
import LogbookPanel from '../../components/patients/LogbookPanel';
import PatientVisitHistory, { PatientVisitLines } from '../../components/patients/PatientVisitHistory';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs';
import PortalAccessDialog from '../../components/patients/PortalAccessDialog';
import UnlinkDialog from '../../components/patients/UnlinkDialog';
import { useAuth } from '../../contexts/AuthContext';
import {
  Users, AlertCircle, FolderSearch, FileX2, Building2, Pencil, Archive,
  ArchiveRestore, ChevronRight, MailPlus, Unlink,
} from 'lucide-react';
import { DateField, RANGE_PRESETS } from '../../components/ui/date-field';
import { formatDate } from '../../lib/date';
import { toastSuccess, toastError } from '../../lib/toast';

// UI/UX Modernization Phase 4: search results come back in one shot with no server-side
// pagination, so a client-side page size is proportionate (VISUAL_IDENTITY.md §3a #11).
const PAGE_SIZE = 15;

/**
 * Patient Records: the roster, and each patient's record under their name. [1.108.0]
 *
 * [1.205.0] No test results here, for anyone. The clinic keeps a patient's record as who they are,
 * when they came and which tests they had; the report itself belongs to the department's History
 * and the patient's portal. So a name opens, decided by permission rather than by role:
 *
 * - for whoever reads visits (Admin, SuperAdmin, the front desk, the till), the patient's FILE
 *   (components/patients/PatientFile.jsx) [1.116.0]: what else is on file, each finished visit
 *   with its date and tests and how each ended, and, for whoever can start one, the way to the
 *   Desk with the patient already found, so a returning patient is never typed in again;
 * - for a department (results:read without visits:read), the tests this patient had with it and
 *   when (the logbook's lines, `PatientVisitLines`). Its access is not widened to every visit.
 *
 * Whoever reads results also keeps the Logbook tab and "Visit history" (tests and dates, printable;
 * no finding and no file in either). Opening a patient's file is logged as a PHI read.
 */
const PatientRecordsOversight = ({ onSelectNav, intent = null }) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  // Which departments the last search was confined to, straight from the server. Shown, because
  // a scoped result set and an empty clinic look identical otherwise.
  const [departmentScope, setDepartmentScope] = useState(null);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const updatedAt = useFreshness(searching, error);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [canArchive, setCanArchive] = useState(false);
  const [archiving, setArchiving] = useState(null);

  const { hasPermission } = useAuth();
  const canReadResults = hasPermission('results:read');
  // [1.205.0] What a name opens: the patient's file for whoever reads visits, else (a department)
  // the tests this patient had with it.
  const canReadVisits = hasPermission('visits:read');
  // [1.203.0] Which view: the records, or the logbook.
  const [tab, setTab] = useState('records');
  const canEditPatients = hasPermission('patients:update');
  // [1.136.0] Portal access: the desk and Admin invite; only Admin takes a record back out.
  const canInvite = hasPermission('patients:invite');
  const canUnlink = hasPermission('patients:unlink');
  // The patient stays set while a dialog closes, so its words do not empty mid-animation.
  const [portalFor, setPortalFor] = useState(null);
  const [portalOpen, setPortalOpen] = useState(false);
  const [unlinkFor, setUnlinkFor] = useState(null);
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const canStartVisit = hasPermission('visits:create') && hasPermission('tests:assign') && Boolean(onSelectNav);
  const [editingPatient, setEditingPatient] = useState(null);
  const [patientTypes, setPatientTypes] = useState([]);

  // One patient open at a time, and each patient's records fetched once per opening of the
  // screen: closing and reopening the same row does not ask (and log) again. Refresh forgets them.
  const [expandedId, setExpandedId] = useState(null);
  const [records, setRecords] = useState({});

  // Fetched once, and only for accounts that can actually edit.
  useEffect(() => {
    if (!canEditPatients) return;
    api.get('/patients/types')
      .then((res) => setPatientTypes(res.data.data.patientTypes || []))
      .catch(() => setPatientTypes([]));
  }, [canEditPatients]);

  /** Reflect a saved correction in the list without making the user search again. */
  const applyEdit = (updated) => {
    setResults((prev) => (prev || []).map((p) => (p.id === updated.id ? { ...p, ...updated } : p)));
  };

  // The patient's file, for whoever reads visits. Opening it reads the record, which the server logs
  // as a PHI read. A department's lines load themselves (PatientVisitLines).
  const loadRecords = useCallback(async (patientId) => {
    if (!canReadVisits) return;
    setRecords((prev) => ({ ...prev, [patientId]: { status: 'loading', rows: [], error: '' } }));
    try {
      const [record, history] = await Promise.all([
        api.get(`/patients/${patientId}`),
        api.get(`/visits/patient/${patientId}`),
      ]);
      setRecords((prev) => ({
        ...prev,
        [patientId]: {
          status: 'ready', rows: [], error: '',
          patient: record.data.data.patient,
          visits: history.data.data.visits || [],
        },
      }));
    } catch (err) {
      setRecords((prev) => ({
        ...prev,
        [patientId]: {
          status: 'error',
          rows: [],
          error: err.response?.data?.message || "This patient's records could not be loaded.",
        },
      }));
    }
  }, [canReadVisits]);

  const toggleRecords = (patient) => {
    if (expandedId === patient.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(patient.id);
    if (!records[patient.id] || records[patient.id].status === 'error') loadRecords(patient.id);
  };

  /**
   * Load the roster. [1.56.0] Paged, filtered and counted at the SERVER.
   */
  const load = useCallback(async (opts = {}) => {
    const { q = query, p = 1, dateFrom = from, dateTo = to, archived = showArchived } = opts;
    setError('');
    setSearching(true);
    try {
      const res = await api.get('/patients/search', {
        params: {
          // Omitted rather than sent empty: a blank q is "browse".
          ...(q.trim() ? { q: q.trim() } : {}),
          ...(dateFrom && dateTo ? { from: dateFrom, to: dateTo } : {}),
          ...(archived ? { includeArchived: 'true' } : {}),
          page: p,
          limit: PAGE_SIZE,
        },
      });
      const d = res.data.data;
      setResults(d.patients);
      setTotal(d.total ?? d.patients.length);
      setTotalPages(d.totalPages ?? 1);
      setPage(d.page ?? p);
      setCanArchive(Boolean(d.canArchive));
      setDepartmentScope(d.departmentScope ?? null);
    } catch (err) {
      setError(err.response?.data?.message || 'Couldn’t load patient records.');
      setResults(null);
    } finally {
      setSearching(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, from, to, showArchived]);

  // Open on the roster, most recently seen first. [1.164.0] Or on the patient a notification is about.
  useEffect(() => {
    if (intent?.find) setQuery(intent.find);
    load({ p: 1, ...(intent?.find ? { q: intent.find } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent]);

  const handleSearch = (e) => {
    e.preventDefault();
    setExpandedId(null);
    load({ p: 1 });
  };

  // Re-runs what is on screen, keeping the page, and re-reads the open patient's records.
  const refresh = () => {
    setRecords({});
    load({ p: page });
    if (expandedId) loadRecords(expandedId);
  };

  /** Archive a record, or put it back. Nothing is deleted. */
  const toggleArchive = async (patient) => {
    const archivingNow = !patient.archived_at;
    setArchiving(patient.id);
    try {
      const res = await api.patch(`/patients/${patient.id}/archive`, { archived: archivingNow });
      toastSuccess(res.data.message);
      await load({ p: page });
    } catch (err) {
      toastError(err.response?.data?.message || 'That record could not be archived.');
    } finally {
      setArchiving(null);
    }
  };

  const columnCount = 4;
  const fullName = (p) => `${p.first_name || ''} ${p.last_name || ''}`.trim();
  const opensTo = canReadVisits ? 'Open a name to see their file and past visits.' : 'Open a name to see the tests they had with your department.';

  return (
    <div className="space-y-5">
      <PageHeader
        icon={FolderSearch}
        title="Patient Records"
        description={!canReadVisits
          ? 'Search a patient, then open their name to see the tests they had with your department, and when.'
          : canStartVisit
            ? 'Search a patient, then open their name to see their file and start their next visit without typing them in again.'
            : 'Search a patient, then open their name to see their file and their past visits.'}
        actions={<RefreshButton onRefresh={refresh} loading={searching} updatedAt={updatedAt} />}
      />

      {/* [1.203.0] Records, and the Logbook: one line per test performed, for whoever reads results. */}
      {canReadResults && (
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList aria-label="Patient Records views">
            <TabsTrigger value="records">Records</TabsTrigger>
            <TabsTrigger value="logbook" data-testid="logbook-tab">Logbook</TabsTrigger>
          </TabsList>
        </Tabs>
      )}
      <div className="space-y-5" hidden={canReadResults && tab !== 'records'}>
      <Panel>
        <PanelBody className="space-y-3">
          <form onSubmit={handleSearch} className="flex flex-wrap items-end gap-2">
            <SearchInput
              containerClassName="min-w-0 flex-1 sm:min-w-[14rem]"
              placeholder="Name or contact no."
              value={query}
              onChange={e => setQuery(e.target.value)}
              aria-label="Search patient records"
            />
            {/* Filters on WHEN THEY WERE LAST HERE, not when the record was typed. Both dates or
                neither — a half-open range the reader did not intend is worse than no filter.
                The two dates and their "to" are one item; on a phone they stack [1.174.0], since two
                to a row hid the year under the calendar button. */}
            <div className="grid w-full grid-cols-1 gap-1.5 sm:flex sm:w-auto sm:items-center sm:gap-2">
              <DateField
                presets={RANGE_PRESETS.start}
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                containerClassName="w-full sm:w-[9.5rem]"
                aria-label="Seen from"
              />
              <span className="text-fine text-slate-400">to</span>
              <DateField
                presets={RANGE_PRESETS.end}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                containerClassName="w-full sm:w-[9.5rem]"
                aria-label="Seen to"
              />
            </div>
            <Button type="submit" loading={searching}>Apply</Button>
            {(query || from || to) && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => { setQuery(''); setFrom(''); setTo(''); setExpandedId(null); load({ q: '', dateFrom: '', dateTo: '', p: 1 }); }}
              >
                Clear
              </Button>
            )}
            {/* Only for whoever can put a record back; the API refuses everyone else either way. */}
            {canArchive && (
              <label className="flex cursor-pointer items-center gap-1.5 pb-1.5 text-fine font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(e) => { setShowArchived(e.target.checked); setExpandedId(null); load({ archived: e.target.checked, p: 1 }); }}
                  className="rounded text-brand-600 focus:ring-brand-500"
                />
                Show archived
              </label>
            )}
          </form>

          {error && (
            <div role="alert" className="flex items-center gap-2 rounded-lg bg-rose-50 px-3 py-2 text-fine font-semibold text-rose-700 ring-1 ring-inset ring-rose-200">
              <AlertCircle className="h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {departmentScope && (
            <p className="m-0 flex items-start gap-1.5 pt-1 text-fine text-slate-500">
              <Building2 className="mt-px h-3.5 w-3.5 flex-shrink-0 text-slate-400" />
              {/* One span: in a flex row every bare text run is its own item, and on a phone the
                  sentence was laid out as three columns. */}
              <span>
                Showing patients with <strong className="font-semibold text-slate-700">{departmentScope.join(', ')}</strong> work only — that is your department. A SuperAdmin can widen this per account.
              </span>
            </p>
          )}
        </PanelBody>
      </Panel>

      {results && (
        <Panel className="overflow-hidden">
          <PanelHeader
            title="Patients"
            description={`${query || from || to ? 'Matching your filters.' : 'Most recently seen first.'} ${opensTo}`}
            icon={Users}
          />
          <PanelBody flush>
            <Table stack>
              <TableHeader sticky>
                <TableRow>
                  <TableHead>Patient</TableHead>
                  <TableHead>Details</TableHead>
                  <TableHead>Visits</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {searching ? (
                  <SkeletonRows rows={6} columns={columnCount} />
                ) : results.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={columnCount} className="p-0">
                      <EmptyState
                        icon={FileX2}
                        title={query || from || to ? 'No records match those filters' : 'No patient records yet'}
                        description={query || from || to
                          ? 'Check the spelling, widen the dates, or clear the filters to browse everyone.'
                          : 'Records appear here as patients are registered.'}
                      />
                    </TableCell>
                  </TableRow>
                ) : (
                  results.map((patient) => {
                    const open = expandedId === patient.id;
                    const visits = Number(patient.visit_count) || 0;
                    return (
                      <Fragment key={patient.id}>
                        <TableRow
                          data-testid="patient-row"
                          data-patient-id={patient.id}
                          className={open ? 'bg-brand-50/40 hover:bg-brand-50/60' : 'transition-colors hover:bg-slate-50/70'}
                        >
                          <TableCell label="Patient" className="py-3.5">
                            {/* The name opens the patient: their file, or a department's lines. [1.205.0] */}
                            <button
                              type="button"
                              onClick={() => toggleRecords(patient)}
                              aria-expanded={open}
                              aria-controls={`${canReadVisits ? 'patient-file' : 'patient-visit-lines'}-${patient.id}`}
                              data-testid="patient-records-toggle"
                              className="flex items-start gap-1.5 border-0 bg-transparent p-0 text-left cursor-pointer"
                            >
                              <ChevronRight
                                aria-hidden="true"
                                className={`mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-slate-400 transition-transform ${open ? 'rotate-90 text-brand-600' : ''}`}
                              />
                              <span>
                                <span className="block text-xs font-bold text-slate-900 underline-offset-2 hover:underline">
                                  {fullName(patient)}
                                </span>
                                <span className="block font-mono text-meta font-normal text-gray-400">PT-{patient.id}</span>
                              </span>
                            </button>
                            {/* [1.203.0] Taken out of an account at 18, with no account of their own yet. */}
                            {patient.now_adult_no_account && (
                              <Badge variant="outline" className="mt-1" data-testid="now-adult">Now 18, no account yet</Badge>
                            )}
                            {patient.archived_at && (
                              <Badge variant="outline" className="mt-1">Archived</Badge>
                            )}
                          </TableCell>

                          <TableCell label="Details" className="py-3.5 text-xs text-gray-600">
                            {patient.sex} &middot; {formatDate(patient.birthdate)}
                            <span className="block text-meta text-gray-400">
                              {patient.contact_number || 'No contact on file'}
                              {patient.patient_type_name ? ` · ${patient.patient_type_name}` : ''}
                            </span>
                          </TableCell>

                          {/* How often and when: what tells the desk this is a returning patient. */}
                          <TableCell label="Visits" className="py-3.5 text-xs">
                            <span className="font-semibold tabular-nums text-slate-700">
                              {visits} visit{visits === 1 ? '' : 's'}
                            </span>
                            <span className="block text-meta text-gray-400">
                              {patient.last_visit_at ? `Last seen ${formatDate(patient.last_visit_at)}` : 'Not seen yet'}
                            </span>
                          </TableCell>

                          <TableCell className="py-3.5 text-right">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              {/* Only for accounts holding patients:update; the API enforces the same. */}
                              {canEditPatients && (
                                <Button type="button" variant="outline" size="xs" onClick={() => setEditingPatient(patient)}>
                                  <Pencil className="h-3 w-3" />
                                  <span>Correct</span>
                                </Button>
                              )}
                              {/* [1.136.0] Each gated on the permission its own endpoint demands. */}
                              {canInvite && !patient.archived_at && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  data-testid="patient-row-invite"
                                  onClick={() => { setPortalFor(patient); setPortalOpen(true); }}
                                  title={patient.user_id
                                    ? 'Whose portal account holds this record'
                                    : 'Invite the patient, or the family member who manages their records, to the portal'}
                                >
                                  <MailPlus className="h-3 w-3" />
                                  <span>Portal access</span>
                                </Button>
                              )}
                              {canUnlink && patient.user_id && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  data-testid="patient-row-unlink"
                                  onClick={() => { setUnlinkFor(patient); setUnlinkOpen(true); }}
                                  title="Take this record out of the portal account holding it"
                                >
                                  <Unlink className="h-3 w-3" />
                                  <span>Unlink</span>
                                </Button>
                              )}
                              {/* Archive is not delete: the record leaves the roster, nothing is removed. */}
                              {canArchive && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  loading={archiving === patient.id}
                                  onClick={() => toggleArchive(patient)}
                                  title={patient.archived_at
                                    ? 'Put this record back in the active roster'
                                    : 'Take this record out of the roster. Nothing is deleted.'}
                                >
                                  {patient.archived_at ? <ArchiveRestore className="h-3 w-3" /> : <Archive className="h-3 w-3" />}
                                  <span>{patient.archived_at ? 'Restore' : 'Archive'}</span>
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>

                        {open && (
                          <TableRow className="hover:bg-transparent">
                            <TableCell colSpan={columnCount} className="bg-slate-50/60 p-0">
                              {/* [1.203.0] This patient's finished visits, the logbook's way, and printable. */}
                              {canReadResults && (
                                <div className="flex justify-end px-4 pt-3">
                                  <PatientVisitHistory patientId={patient.id} patientName={fullName(patient)} />
                                </div>
                              )}
                              {!canReadVisits ? (
                                <PatientVisitLines id={`patient-visit-lines-${patient.id}`} patientId={patient.id} />
                              ) : (
                                <PatientFile
                                  id={`patient-file-${patient.id}`}
                                  entry={records[patient.id]}
                                  patientName={fullName(patient)}
                                  archived={Boolean(patient.archived_at)}
                                  canStartVisit={canStartVisit}
                                  // The Desk's own lookup, with the name typed in for them: it lists
                                  // the record with Start visit, or the queue row if already here.
                                  onStartVisit={() => onSelectNav('reception-queue', { find: fullName(patient) })}
                                  onRetry={() => loadRecords(patient.id)}
                                  // [1.208.0] The ID or consent form: opened and checked by whoever corrects records.
                                  canCheckIdentity={canEditPatients}
                                  onPatientChanged={(fresh) => setRecords((prev) => ({
                                    ...prev, [patient.id]: { ...prev[patient.id], patient: { ...prev[patient.id]?.patient, ...fresh } },
                                  }))}
                                />
                              )}
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </PanelBody>
          {total > 0 && (
            <Pagination
              page={page}
              totalPages={totalPages}
              onPageChange={(next) => { setExpandedId(null); load({ p: next }); }}
              total={total}
              pageSize={PAGE_SIZE}
              totalLabel="records"
            />
          )}
        </Panel>
      )}
      </div>
      {canReadResults && tab === 'logbook' && <LogbookPanel />}

      <PortalAccessDialog
        open={portalOpen && Boolean(portalFor)}
        onOpenChange={setPortalOpen}
        patientId={portalFor?.id}
        patientName={portalFor ? fullName(portalFor) : ''}
        canInvite={canInvite}
        // An invitation can give a record with no address of its own this one.
        onChanged={(fresh) => {
          if (fresh?.patient) applyEdit({ id: fresh.patient.id, email: fresh.patient.email });
        }}
      />

      <UnlinkDialog
        open={unlinkOpen && Boolean(unlinkFor)}
        onOpenChange={setUnlinkOpen}
        patientId={unlinkFor?.id}
        patientName={unlinkFor ? fullName(unlinkFor) : ''}
        onUnlinked={(updated) => {
          applyEdit(updated);
          // The file, if open, now describes a walk-in record again.
          setRecords((prev) => { const next = { ...prev }; delete next[updated.id]; return next; });
          if (expandedId === updated.id) loadRecords(updated.id);
        }}
      />

      <PatientEditDialog
        open={Boolean(editingPatient)}
        onOpenChange={(o) => { if (!o) setEditingPatient(null); }}
        patient={editingPatient}
        patientTypes={patientTypes}
        onSaved={applyEdit}
      />
    </div>
  );
};


export default PatientRecordsOversight;

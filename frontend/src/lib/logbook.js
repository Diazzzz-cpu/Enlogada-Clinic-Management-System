import { formatDateTime } from './date';

/**
 * The logbook's lines in words, shared by Patient Records → Logbook and a patient's Visit history, on screen
 * and on paper. [1.203.0] The server shapes each line (services/logbookService.js `shape`).
 */
export const CAME_IN = { walk_in: 'Walk-in', online: 'Booked online', clinic: 'Booked at the clinic' };

/** "34 / F". */
export const ageSex = (l) => [l.age ?? null, l.sex ? l.sex.charAt(0) : null].filter((v) => v !== null && v !== '').join(' / ');

const releasedWords = (l) => (l.releasedAt ? `${l.markedDone ? 'Marked done' : 'Released'} ${formatDateTime(l.releasedAt)}` : '');
const collectedWords = (l) => (l.collectedAt
  ? `${l.collectedBy}, ${formatDateTime(l.collectedAt)}${l.receiptShown ? ', receipt shown' : ', no receipt shown'}`
  : 'Not recorded');

/** The printed columns: what an inspector reads. */
export const LOGBOOK_COLUMNS = [
  { key: 'visitAt', label: 'Date and time', render: (l) => formatDateTime(l.visitAt) },
  { key: 'ticket', label: 'Ticket', render: (l) => l.ticket || '—' },
  { key: 'patientName', label: 'Patient', render: (l) => `${l.patientName} (${ageSex(l)})` },
  { key: 'test', label: 'Test', render: (l) => `${l.test}, ${l.departmentLabel}` },
  { key: 'doctor', label: 'Requesting doctor', render: (l) => l.doctor || '—' },
  { key: 'cameInAs', label: 'Came in', render: (l) => CAME_IN[l.cameInAs] || '—' },
  { key: 'releasedAt', label: 'Released, by', render: (l) => `${releasedWords(l)}${l.releasedBy ? `, ${l.releasedBy}` : ''}` },
  { key: 'collectedAt', label: 'Collected by', render: collectedWords },
];

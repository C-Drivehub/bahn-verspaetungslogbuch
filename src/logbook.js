// Logbook of delays to claim later: snapshots of checked journeys (independent of the data window),
// status tracking, claim deadline, export/import. Stored only on this device.
import { DELAY_THRESHOLDS_MIN } from './config.js';
import { journeyRows } from './claim.js';
import { formatMinuteOfDay } from './clock.js';

export const LOGBOOK_STORAGE_KEY = 'bvl.logbook';
export const LOGBOOK_FORMAT = 'bvl-logbook';
export const LOGBOOK_VERSION = 1;
export const STATUS = Object.freeze({ open: 'open', submitted: 'submitted', refunded: 'refunded', rejected: 'rejected' });
export const STATUS_LABEL = Object.freeze({ open: 'offen', submitted: 'eingereicht', refunded: 'erstattet', rejected: 'abgelehnt' });
/** Claim deadline: 3 months after the journey (conservative reading of the passenger rights rules). */
export const CLAIM_DEADLINE_MONTHS = 3;
/** Show the deadline as urgent from this many days before it. */
export const DEADLINE_WARNING_DAYS = 14;
/** BahnCard 100: flat compensation only from this delay at the destination. */
export const CLAIM_MIN_DELAY = DELAY_THRESHOLDS_MIN[0];
const MS_PER_DAY = 86_400_000;
const ID_RANDOM_RADIX = 36;
const ID_RANDOM_LENGTH = 8;

export function loadLogbook() {
  try {
    const entries = JSON.parse(localStorage.getItem(LOGBOOK_STORAGE_KEY) ?? '[]');
    return Array.isArray(entries) ? entries : [];
  } catch {
    return [];
  }
}

export function saveLogbook(entries) {
  localStorage.setItem(LOGBOOK_STORAGE_KEY, JSON.stringify(entries));
}

const newId = () => `${Date.now().toString(ID_RANDOM_RADIX)}-${Math.random().toString(ID_RANDOM_RADIX).slice(2, 2 + ID_RANDOM_LENGTH)}`;

/** Identifies the same journey (date + planned trains + planned departure) to avoid duplicates. */
export const entryKey = (entry) => `${entry.isoDate}|${entry.plannedTrains}|${entry.plannedDeparture}`;

/** Snapshot of a checked journey. */
export function entryFromCheck(net, check, isoDate, now = new Date()) {
  const rows = journeyRows(net, check, isoDate);
  const value = (label) => rows.find((row) => row.label === label)?.value ?? '';
  return {
    id: newId(),
    savedAt: now.toISOString(),
    isoDate,
    from: value('Startbahnhof'),
    to: value('Zielbahnhof'),
    plannedDeparture: formatMinuteOfDay(check.journey.departure),
    plannedArrival: value('Geplante Ankunft'),
    actualArrival: value('Tatsächliche Ankunft'),
    delay: check.delay,
    plannedTrains: value('Geplante Züge'),
    event: value('Ereignis'),
    rows,
    status: STATUS.open,
    note: '',
  };
}

/** Adds an entry unless the same journey is already in the logbook. */
export function addEntry(entries, entry) {
  if (entries.some((existing) => entryKey(existing) === entryKey(entry))) return { entries, added: false };
  return { entries: [entry, ...entries], added: true };
}

export const updateEntry = (entries, id, changes) => entries.map((entry) => (entry.id === id ? { ...entry, ...changes } : entry));
export const removeEntry = (entries, id) => entries.filter((entry) => entry.id !== id);

/** Newest journey first. */
export const sortEntries = (entries) => [...entries].sort((a, b) =>
  b.isoDate.localeCompare(a.isoDate) || b.plannedDeparture.localeCompare(a.plannedDeparture));

export function deadlineOf(isoDate) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() + CLAIM_DEADLINE_MONTHS);
  if (date.getUTCDate() !== day) date.setUTCDate(0); // e.g. 30.11. + 3 months → 28./29.02.
  return date.toISOString().slice(0, 10);
}

/** Days until the deadline (negative = passed). */
export function daysLeft(isoDate, today) {
  return Math.round((Date.parse(`${deadlineOf(isoDate)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / MS_PER_DAY);
}

export const isClaimable = (entry) => entry.delay !== null && entry.delay >= CLAIM_MIN_DELAY;

export function summary(entries, today) {
  const open = entries.filter((entry) => entry.status === STATUS.open);
  const claimable = open.filter(isClaimable);
  const urgent = claimable.filter((entry) => {
    const left = daysLeft(entry.isoDate, today);
    return left >= 0 && left <= DEADLINE_WARNING_DAYS;
  });
  return { total: entries.length, open: open.length, claimable: claimable.length, urgent: urgent.length };
}

export function exportLogbook(entries, now = new Date()) {
  return JSON.stringify({ format: LOGBOOK_FORMAT, version: LOGBOOK_VERSION, exportedAt: now.toISOString(), entries }, null, 1);
}

/** Merges an exported file into the logbook (same journey: status and note of the imported entry win). */
export function importLogbook(entries, text) {
  const data = JSON.parse(text);
  if (data?.format !== LOGBOOK_FORMAT || !Array.isArray(data.entries)) throw new Error('Keine Logbuch-Datei');
  const byKey = new Map(entries.map((entry) => [entryKey(entry), entry]));
  let added = 0;
  for (const entry of data.entries) {
    if (!entry?.isoDate || !entry?.rows) continue;
    const key = entryKey(entry);
    if (!byKey.has(key)) added++;
    byKey.set(key, byKey.has(key) ? { ...byKey.get(key), ...entry, id: byKey.get(key).id } : entry);
  }
  return { entries: sortEntries([...byKey.values()]), added };
}

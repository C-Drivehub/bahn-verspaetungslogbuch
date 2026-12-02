// App wiring: tabs, train run lookup, connection search with reality check.
import { BYTES_PER_KILOBYTE, BYTES_PER_MEGABYTE, LAST_TAB_STORAGE_KEY } from './config.js';
import { formatIsoDate, parseTimeOfDay } from './clock.js';
import { createBrowserStore } from './dataStore.js';
import { findTrainRuns, parseTrainInput } from './trainRunQuery.js';
import { loadNetwork } from './network.js';
import { searchConnections } from './connectionSearch.js';
import { loadSettings, normaliseSettings, saveSettings } from './settings.js';
import { PROFILE_FIELDS, claimRows, loadProfile, personalRows, profileWarnings, rowsAsText, saveProfile } from './claim.js';
import { addEntry, entryFromCheck, exportLogbook, importLogbook, loadLogbook, removeEntry, saveLogbook, updateEntry } from './logbook.js';
import { renderLogbook } from './logbookView.js';
import { suggestStations } from './stationSearch.js';
import { emptyState, runCard } from './view.js';
import { journeyCard } from './journeyView.js';

const DECIMALS = 1;
const MS_PER_SECOND = 1000;
const ENTER_KEY = 'Enter';
const SERVICE_WORKER_URL = 'sw.js';
const SUGGESTION_HIDE_DELAY_MS = 150;
const TABS = ['connection', 'train', 'logbook'];

const decimal = new Intl.NumberFormat('de-DE', { minimumFractionDigits: DECIMALS, maximumFractionDigits: DECIMALS });
const $ = (id) => document.getElementById(id);
const store = createBrowserStore();

function amountText(bytes) {
  return bytes < BYTES_PER_MEGABYTE
    ? `${Math.round(bytes / BYTES_PER_KILOBYTE)} KB`
    : `${decimal.format(bytes / BYTES_PER_MEGABYTE)} MB`;
}

/** Status line with phase text and bytes downloaded for the current query. */
function createStatus(node) {
  let bytes = 0;
  let phase = '';
  const render = (warn = false) => {
    node.textContent = phase ? `${phase} · ${amountText(bytes)} geladen` : `${amountText(bytes)} geladen`;
    node.classList.toggle('warn', warn);
  };
  return {
    reset() { bytes = 0; },
    phase(text, warn = false) { phase = text; render(warn); },
    count: (amount) => { bytes += amount; render(); },
    plain(text, warn = false) { phase = ''; node.textContent = text; node.classList.toggle('warn', warn); },
  };
}

const trainStatus = createStatus($('status'));
const connectionStatus = createStatus($('connection-status'));

const secondsSince = (start) => decimal.format((performance.now() - start) / MS_PER_SECOND);

function errorText(error) {
  return error instanceof TypeError && /fetch/i.test(error.message)
    ? 'Keine Verbindung zu den Daten – bitte Netz prüfen.'
    : `Fehler: ${error.message}`;
}

// ---------- tabs ----------
function showTab(name) {
  for (const tab of TABS) {
    $(`tab-btn-${tab}`).setAttribute('aria-selected', String(tab === name));
    $(`panel-${tab}`).hidden = tab !== name;
  }
  try { localStorage.setItem(LAST_TAB_STORAGE_KEY, name); } catch { /* storage unavailable */ }
}
for (const tab of TABS) $(`tab-btn-${tab}`).addEventListener('click', () => showTab(tab));
try { const last = localStorage.getItem(LAST_TAB_STORAGE_KEY); if (TABS.includes(last)) showTab(last); } catch { /* ignore */ }

// ---------- data range ----------
async function initDataRange() {
  try {
    const index = await store.loadIndex();
    const first = index.days[0];
    const last = index.days.at(-1);
    for (const input of [$('date-input'), $('connection-date')]) {
      input.min = first;
      input.max = last;
      if (!input.value) input.value = last;
    }
    $('data-range').textContent = `Soll- und Ist-Zeiten der DB · ${formatIsoDate(first)} – ${formatIsoDate(last)}`;
    trainStatus.plain('Bereit');
    connectionStatus.plain('Bahnhöfe werden geladen …');
    await store.loadStations(connectionStatus.count);
    connectionStatus.plain('Bereit');
  } catch (error) {
    console.error(error);
    trainStatus.plain(`Daten nicht erreichbar: ${error.message}`, true);
    connectionStatus.plain(`Daten nicht erreichbar: ${error.message}`, true);
  }
}

// ---------- train run tab ----------
async function runTrainQuery() {
  const parsed = parseTrainInput($('train-input').value);
  const isoDate = $('date-input').value;
  if (!parsed) { trainStatus.plain('Bitte eine Zugnummer eingeben, z. B. ICE 1507 oder 1507.', true); return; }
  if (!isoDate) { trainStatus.plain('Bitte ein Datum wählen.', true); return; }
  const button = $('submit-button');
  const results = $('results');
  button.disabled = true;
  results.replaceChildren();
  trainStatus.reset();
  const startedAt = performance.now();
  try {
    const { runs, dateAvailable } = await findTrainRuns(store, { trainNumber: parsed.trainNumber, isoDate },
      (text) => trainStatus.phase(text), trainStatus.count);
    if (!dateAvailable) {
      trainStatus.plain(`Für den ${formatIsoDate(isoDate)} gibt es keine Daten.`, true);
      return;
    }
    const typeMatches = parsed.trainType ? runs.filter((run) => String(run.trainType).toUpperCase() === parsed.trainType) : runs;
    const shown = typeMatches.length ? typeMatches : runs;
    if (!shown.length) results.append(emptyState(`Kein Zug ${parsed.trainNumber} am ${formatIsoDate(isoDate)} gefunden.`));
    else {
      if (parsed.trainType && !typeMatches.length) {
        results.append(emptyState(`Keine Fahrt mit Gattung ${parsed.trainType}, zeige alle Züge mit Nummer ${parsed.trainNumber}.`));
      }
      shown.forEach((run) => results.append(runCard(run, isoDate)));
    }
    trainStatus.phase(`${shown.length === 1 ? '1 Zuglauf' : `${shown.length} Zugläufe`} in ${secondsSince(startedAt)} s`);
  } catch (error) {
    console.error(error);
    trainStatus.phase(errorText(error), true);
  } finally {
    button.disabled = false;
  }
}
$('submit-button').addEventListener('click', runTrainQuery);
for (const id of ['train-input', 'date-input']) {
  $(id).addEventListener('keydown', (event) => { if (event.key === ENTER_KEY) runTrainQuery(); });
}

// ---------- station fields ----------
function stationField(inputId, listId) {
  const input = $(inputId);
  const list = $(listId);
  let selected = null;
  async function update() {
    selected = null;
    const { groups } = await store.loadStations();
    const matches = suggestStations(groups, input.value);
    list.replaceChildren(...matches.map((group) => {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'suggestion';
      option.textContent = group.name;
      if (group.aliases.length) {
        const alias = document.createElement('small');
        alias.textContent = group.aliases[0];
        option.append(alias);
      }
      option.addEventListener('mousedown', (event) => event.preventDefault());
      option.addEventListener('click', () => { selected = group; input.value = group.name; list.hidden = true; });
      return option;
    }));
    list.hidden = matches.length === 0;
  }
  input.addEventListener('input', () => { update().catch(console.error); });
  input.addEventListener('focus', () => { if (input.value) update().catch(console.error); });
  input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, SUGGESTION_HIDE_DELAY_MS));
  return {
    /** Selected group, or the best match for the typed text. */
    async group() {
      if (selected) return selected;
      const { groups } = await store.loadStations();
      return suggestStations(groups, input.value, 1)[0] ?? null;
    },
  };
}
const fromField = stationField('from-input', 'from-suggestions');
const toField = stationField('to-input', 'to-suggestions');

// ---------- connection tab ----------
async function runConnectionSearch() {
  const button = $('connection-button');
  const results = $('connection-results');
  const isoDate = $('connection-date').value;
  const minuteOfDay = parseTimeOfDay($('connection-time').value);
  results.replaceChildren();
  connectionStatus.reset();
  try {
    const [origin, destination] = await Promise.all([fromField.group(), toField.group()]);
    if (!origin || !destination) { connectionStatus.plain('Bitte Start und Ziel aus der Liste wählen.', true); return; }
    if (origin.index === destination.index) { connectionStatus.plain('Start und Ziel sind gleich.', true); return; }
    if (!isoDate || minuteOfDay === null) { connectionStatus.plain('Bitte Datum und Uhrzeit wählen.', true); return; }
    const index = await store.loadIndex();
    if (!index.days.includes(isoDate)) { connectionStatus.plain(`Für den ${formatIsoDate(isoDate)} gibt es keine Daten.`, true); return; }
    $('from-input').value = origin.name;
    $('to-input').value = destination.name;
    button.disabled = true;
    const startedAt = performance.now();
    connectionStatus.phase('Lade Fahrplannetz …');
    const net = await loadNetwork(store, { isoDate, minuteOfDay, origin, destination }, connectionStatus.count);
    connectionStatus.phase('Suche Verbindungen …');
    const checks = searchConnections(net, { origin, destination, minuteOfDay, settings: loadSettings() });
    if (!checks.length) {
      results.append(emptyState('Keine Verbindung gefunden. Andere Uhrzeit, größeres Suchfenster oder größere Bahnhöfe versuchen.'));
    }
    for (const check of checks) {
      results.append(journeyCard(net, check, {
        onClaim: (current) => openClaim(claimRows(net, current, { isoDate, profile: loadProfile() })),
        onSave: (current) => saveToLogbook(net, current, isoDate),
      }));
    }
    connectionStatus.phase(`${checks.length} Verbindung${checks.length === 1 ? '' : 'en'} in ${secondsSince(startedAt)} s · `
      + `${net.tiles.length} Kacheln`);
  } catch (error) {
    console.error(error);
    connectionStatus.phase(errorText(error), true);
  } finally {
    button.disabled = false;
  }
}
$('connection-button').addEventListener('click', runConnectionSearch);

// ---------- settings dialog ----------
const SETTINGS_FIELDS = {
  'set-plan-large': ['planTransfer', 'large'], 'set-plan-medium': ['planTransfer', 'medium'],
  'set-plan-small': ['planTransfer', 'small'], 'set-plan-other': ['planTransfer', 'other'],
  'set-actual': ['actualTransfer'], 'set-window': ['searchWindowMin'], 'set-extra': ['maxExtraMin'],
};
function fillSettingsForm(settings) {
  for (const [id, path] of Object.entries(SETTINGS_FIELDS)) $(id).value = path.reduce((value, key) => value[key], settings);
}
function readSettingsForm() {
  const raw = { planTransfer: {} };
  for (const [id, path] of Object.entries(SETTINGS_FIELDS)) {
    if (path.length === 2) raw[path[0]][path[1]] = $(id).value; else raw[path[0]] = $(id).value;
  }
  return normaliseSettings(raw);
}
const profileInput = (field) => $(`profile-${field}`);
function readProfileForm() {
  return Object.fromEntries(PROFILE_FIELDS.map((field) => [field, profileInput(field).value.trim()]));
}
function showProfileWarnings() {
  $('profile-warnings').textContent = profileWarnings(readProfileForm()).join(' ');
}
for (const field of PROFILE_FIELDS) profileInput(field).addEventListener('input', showProfileWarnings);
$('settings-button').addEventListener('click', () => {
  fillSettingsForm(loadSettings());
  const profile = loadProfile();
  for (const field of PROFILE_FIELDS) profileInput(field).value = profile[field];
  showProfileWarnings();
  $('settings-dialog').showModal();
});
$('settings-save').addEventListener('click', () => {
  saveSettings(readSettingsForm());
  saveProfile(readProfileForm());
  $('settings-dialog').close();
});
$('settings-cancel').addEventListener('click', () => $('settings-dialog').close());
$('settings-reset').addEventListener('click', () => fillSettingsForm(normaliseSettings()));

// ---------- claim copy aid ----------
const COPY_FEEDBACK_MS = 1200;
async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    const label = button.textContent;
    button.textContent = 'Kopiert ✓';
    setTimeout(() => { button.textContent = label; }, COPY_FEEDBACK_MS);
  } catch {
    button.textContent = 'Kopieren nicht möglich';
  }
}
let claimText = '';
function openClaim(rows) {
  const profile = loadProfile();
  claimText = rowsAsText(rows);
  const missing = PROFILE_FIELDS.some((field) => !profile[field]);
  $('claim-warnings').textContent = [
    missing ? 'Persönliche Daten unvollständig – bitte im Einstellungs-Rädchen ergänzen.' : '',
    ...profileWarnings(profile),
  ].filter(Boolean).join(' ');
  const list = $('claim-rows');
  list.replaceChildren();
  for (const row of rows) {
    const label = document.createElement('dt');
    label.textContent = row.label;
    const value = document.createElement('dd');
    value.textContent = row.value || 'fehlt';
    if (!row.value) value.classList.add('missing');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn copy-button';
    button.textContent = 'Kopieren';
    button.disabled = !row.value;
    button.addEventListener('click', () => copyText(row.value, button));
    list.append(label, value, button);
  }
  $('claim-dialog').showModal();
}
$('claim-copy-all').addEventListener('click', (event) => copyText(claimText, event.currentTarget));
$('claim-close').addEventListener('click', () => $('claim-dialog').close());

// ---------- logbook ----------
const todayIso = () => new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD in local time
function persistLogbook(entries) {
  try {
    saveLogbook(entries);
    return true;
  } catch (error) {
    $('logbook-status').textContent = `Speichern fehlgeschlagen: ${error.message}`;
    $('logbook-status').classList.add('warn');
    return false;
  }
}
function refreshLogbook() {
  renderLogbook($('logbook-list'), loadLogbook(), todayIso(), {
    onStatus: (id, status) => { persistLogbook(updateEntry(loadLogbook(), id, { status, statusChangedAt: new Date().toISOString() })); refreshLogbook(); },
    onNote: (id, note) => persistLogbook(updateEntry(loadLogbook(), id, { note })),
    onDelete: (id) => { persistLogbook(removeEntry(loadLogbook(), id)); refreshLogbook(); },
    onClaim: (entry) => openClaim([...entry.rows, ...personalRows(loadProfile())]),
  });
}
function saveToLogbook(net, check, isoDate) {
  const { entries, added } = addEntry(loadLogbook(), entryFromCheck(net, check, isoDate));
  if (!added) return 'Schon im Logbuch ✓';
  if (!persistLogbook(entries)) return 'Speichern fehlgeschlagen';
  refreshLogbook();
  return 'Im Logbuch gemerkt ✓';
}
$('tab-btn-logbook').addEventListener('click', refreshLogbook);
$('logbook-export').addEventListener('click', () => {
  const blob = new Blob([exportLogbook(loadLogbook())], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `verspaetungslogbuch-${todayIso()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), COPY_FEEDBACK_MS);
  $('logbook-status').textContent = 'Export erstellt.';
});
$('logbook-import').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  if (!file) return;
  try {
    const { entries, added } = importLogbook(loadLogbook(), await file.text());
    if (persistLogbook(entries)) $('logbook-status').textContent = `Import: ${added} neue Einträge.`;
    refreshLogbook();
  } catch (error) {
    $('logbook-status').textContent = `Import fehlgeschlagen: ${error.message}`;
    $('logbook-status').classList.add('warn');
  }
  event.target.value = '';
});
refreshLogbook();

// ---------- global ----------
window.addEventListener('unhandledrejection', (event) => {
  connectionStatus.plain(`Unerwarteter Fehler: ${event.reason?.message ?? event.reason}`, true);
});
// Offline app shell (only when served over http(s), e.g. GitHub Pages – not in file previews)
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register(SERVICE_WORKER_URL).catch((error) => console.warn('Service worker:', error));
}
initDataRange();

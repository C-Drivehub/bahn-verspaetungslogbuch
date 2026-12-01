// Wires the form to the query and renders results.
import { BYTES_PER_MEGABYTE, SUPPORTED_MONTH } from './config.js';
import { openMonthFile } from './parquetSource.js';
import { findTrainRuns, parseTrainInput } from './trainRunQuery.js';
import { emptyState, formatIsoDate, runCard } from './view.js';

const MEGABYTE_DECIMALS = 1;
const megabyteFormat = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: MEGABYTE_DECIMALS, maximumFractionDigits: MEGABYTE_DECIMALS,
});

const trainInput = document.getElementById('train-input');
const dateInput = document.getElementById('date-input');
const submitButton = document.getElementById('submit-button');
const statusLine = document.getElementById('status');
const results = document.getElementById('results');

let loadedBytes = 0;
let monthSourcePromise = null;

function showStatus(text, isWarning = false) {
  const loaded = `${megabyteFormat.format(loadedBytes / BYTES_PER_MEGABYTE)} MB geladen`;
  statusLine.textContent = text ? `${text} · ${loaded}` : loaded;
  statusLine.classList.toggle('warn', isWarning);
}

function monthSource() {
  monthSourcePromise ??= openMonthFile(SUPPORTED_MONTH, (bytes) => {
    loadedBytes += bytes;
    showStatus(statusLine.dataset.phase ?? '');
  }).catch((error) => {
    monthSourcePromise = null; // allow retry
    throw error;
  });
  return monthSourcePromise;
}

function setPhase(text) {
  statusLine.dataset.phase = text;
  showStatus(text);
}

async function runQuery() {
  const parsed = parseTrainInput(trainInput.value);
  const isoDate = dateInput.value;
  if (!parsed) { setPhase('Bitte eine Zugnummer eingeben, z. B. ICE 1507 oder 1507.'); statusLine.classList.add('warn'); return; }
  if (!isoDate.startsWith(SUPPORTED_MONTH)) { setPhase('Bitte ein Datum im Oktober 2026 wählen.'); statusLine.classList.add('warn'); return; }

  submitButton.disabled = true;
  results.replaceChildren();
  const startedAt = performance.now();
  try {
    setPhase('Lade Inhaltsverzeichnis der Datei …');
    const source = await monthSource();
    const { runs, scanInfo } = await findTrainRuns(source, { trainNumber: parsed.trainNumber, isoDate }, setPhase);
    const seconds = ((performance.now() - startedAt) / 1000).toFixed(1).replace('.', ',');
    const typeMatches = parsed.trainType
      ? runs.filter((run) => String(run.trainType).toUpperCase() === parsed.trainType)
      : runs;
    const shown = typeMatches.length ? typeMatches : runs;
    if (!shown.length) {
      results.append(emptyState(`Kein Zug ${parsed.trainNumber} am ${formatIsoDate(isoDate)} gefunden.`));
    } else {
      if (parsed.trainType && !typeMatches.length) {
        results.append(emptyState(`Keine Fahrt mit Gattung ${parsed.trainType} gefunden, zeige alle Züge mit Nummer ${parsed.trainNumber}.`));
      }
      shown.forEach((run) => results.append(runCard(run, isoDate)));
    }
    const runCountText = shown.length === 1 ? '1 Zuglauf' : `${shown.length} Zugläufe`;
    setPhase(`${runCountText} in ${seconds} s · ${scanInfo.groupsScanned} von ${scanInfo.groupsTotal} Abschnitten durchsucht`);
  } catch (error) {
    console.error(error);
    const networkBlocked = error instanceof TypeError;
    setPhase(networkBlocked
      ? 'Keine Verbindung zu Hugging Face – evtl. blockiert diese Vorschau den Zugriff. Datei in Chrome öffnen.'
      : `Fehler beim Laden: ${error.message}`);
    statusLine.classList.add('warn');
  } finally {
    submitButton.disabled = false;
  }
}

// No <form>: sandboxed previews (e.g. the Claude app) block form submission silently.
const ENTER_KEY = 'Enter';
submitButton.addEventListener('click', runQuery);
for (const input of [trainInput, dateInput]) {
  input.addEventListener('keydown', (event) => { if (event.key === ENTER_KEY) runQuery(); });
}
window.addEventListener('unhandledrejection', (event) => {
  setPhase(`Unerwarteter Fehler: ${event.reason?.message ?? event.reason}`);
  statusLine.classList.add('warn');
});
showStatus('Bereit');

// Offline app shell (only when served over http(s), e.g. GitHub Pages – not in file previews)
const SERVICE_WORKER_URL = 'sw.js';
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register(SERVICE_WORKER_URL).catch((error) => console.warn('Service worker:', error));
}

// Wires the input fields to the query and renders results.
import { BYTES_PER_MEGABYTE } from './config.js';
import { createBrowserDayLoader } from './dayData.js';
import { findTrainRuns, parseTrainInput } from './trainRunQuery.js';
import { emptyState, formatIsoDate, runCard } from './view.js';

const MEGABYTE_DECIMALS = 1;
const SECONDS_DECIMALS = 1;
const MS_PER_SECOND = 1000;
const ENTER_KEY = 'Enter';
const SERVICE_WORKER_URL = 'sw.js';

const megabyteFormat = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: MEGABYTE_DECIMALS, maximumFractionDigits: MEGABYTE_DECIMALS,
});
const secondsFormat = new Intl.NumberFormat('de-DE', {
  minimumFractionDigits: SECONDS_DECIMALS, maximumFractionDigits: SECONDS_DECIMALS,
});

const trainInput = document.getElementById('train-input');
const dateInput = document.getElementById('date-input');
const submitButton = document.getElementById('submit-button');
const statusLine = document.getElementById('status');
const results = document.getElementById('results');
const dataRange = document.getElementById('data-range');

const loader = createBrowserDayLoader();
let loadedBytes = 0;
let currentPhase = '';

function render(isWarning = false) {
  const loaded = `${megabyteFormat.format(loadedBytes / BYTES_PER_MEGABYTE)} MB geladen`;
  statusLine.textContent = currentPhase ? `${currentPhase} · ${loaded}` : loaded;
  statusLine.classList.toggle('warn', isWarning);
}

function setPhase(text, isWarning = false) {
  currentPhase = text;
  render(isWarning);
}

function countBytes(bytes) {
  loadedBytes += bytes;
  render();
}

async function initDateRange() {
  try {
    const index = await loader.loadIndex();
    const first = index.days[0]?.date;
    const last = index.days[index.days.length - 1]?.date;
    if (!first) throw new Error('Keine Tagesdaten vorhanden');
    dateInput.min = first;
    dateInput.max = last;
    if (!dateInput.value) dateInput.value = last;
    dataRange.textContent = `Soll- und Ist-Zeiten der DB · ${formatIsoDate(first)} – ${formatIsoDate(last)}`;
    setPhase('Bereit');
  } catch (error) {
    console.error(error);
    setPhase(`Daten nicht erreichbar: ${error.message}`, true);
  }
}

async function runQuery() {
  const parsed = parseTrainInput(trainInput.value);
  const isoDate = dateInput.value;
  if (!parsed) { setPhase('Bitte eine Zugnummer eingeben, z. B. ICE 1507 oder 1507.', true); return; }
  if (!isoDate) { setPhase('Bitte ein Datum wählen.', true); return; }

  submitButton.disabled = true;
  results.replaceChildren();
  const startedAt = performance.now();
  try {
    const { runs, dateAvailable } = await findTrainRuns(
      loader, { trainNumber: parsed.trainNumber, isoDate }, setPhase, countBytes);
    if (!dateAvailable) {
      setPhase(`Für den ${formatIsoDate(isoDate)} gibt es keine Daten (verfügbar: ${formatIsoDate(dateInput.min)} – ${formatIsoDate(dateInput.max)}).`, true);
      return;
    }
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
    const seconds = secondsFormat.format((performance.now() - startedAt) / MS_PER_SECOND);
    const runCountText = shown.length === 1 ? '1 Zuglauf' : `${shown.length} Zugläufe`;
    setPhase(`${runCountText} in ${seconds} s`);
  } catch (error) {
    console.error(error);
    setPhase(error instanceof TypeError && /fetch/i.test(error.message)
      ? 'Keine Verbindung zu den Daten – bitte Netz prüfen.'
      : `Fehler: ${error.message}`, true);
  } finally {
    submitButton.disabled = false;
  }
}

// No <form>: sandboxed previews block form submission silently.
submitButton.addEventListener('click', runQuery);
for (const input of [trainInput, dateInput]) {
  input.addEventListener('keydown', (event) => { if (event.key === ENTER_KEY) runQuery(); });
}
window.addEventListener('unhandledrejection', (event) => {
  setPhase(`Unerwarteter Fehler: ${event.reason?.message ?? event.reason}`, true);
});

// Offline app shell (only when served over http(s), e.g. GitHub Pages – not in file previews)
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register(SERVICE_WORKER_URL).catch((error) => console.warn('Service worker:', error));
}

setPhase('Lade Datenverzeichnis …');
initDateRange();

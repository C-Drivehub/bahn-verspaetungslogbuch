// Renders train runs as DOM nodes (all data is inserted as text, never as markup).
import { DELAY_HIGHLIGHT_MIN, DELAY_THRESHOLDS_MIN } from './config.js';

const dateFormat = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
export const formatIsoDate = (isoDate) => dateFormat.format(new Date(`${isoDate}T00:00:00Z`));

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

function delayClass(minutes) {
  if (minutes === null) return 'delay none';
  if (minutes >= DELAY_THRESHOLDS_MIN[0]) return 'delay critical';
  if (minutes >= DELAY_HIGHLIGHT_MIN) return 'delay late';
  return 'delay ok';
}

const signed = (minutes) => (minutes > 0 ? `+${minutes}` : String(minutes));

const MS_PER_DAY = 86_400_000;
const daysBetween = (fromIsoDate, toIsoDate) =>
  Math.round((Date.parse(`${toIsoDate}T00:00:00Z`) - Date.parse(`${fromIsoDate}T00:00:00Z`)) / MS_PER_DAY);

/** "02:45" plus a "+1" marker if the time falls on a later day than the run's start. */
function clockText(clock, startDate) {
  if (!clock) return '–';
  const offset = startDate ? daysBetween(startDate, clock.date) : 0;
  return offset > 0 ? `${clock.time} (+${offset})` : clock.time;
}

/** One "an"/"ab" line: planned time, actual time and delay badge. */
function timeLine(label, planned, changed, delay, canceled, startDate) {
  const line = element('div', 'time-line');
  line.append(element('span', 'time-label', label));
  const plannedNode = element('span', 'planned', clockText(planned, startDate));
  line.append(plannedNode);
  if (canceled) {
    plannedNode.classList.add('struck');
    line.append(element('span', 'tag critical', 'ausgefallen'));
    return line;
  }
  if (changed && changed.minutes !== planned?.minutes) {
    plannedNode.classList.add('struck');
    line.append(element('span', 'actual', clockText(changed, startDate)));
  }
  if (delay !== null) line.append(element('span', delayClass(delay), `${signed(delay)} min`));
  else if (planned) line.append(element('span', 'no-report', 'keine Änderung gemeldet'));
  return line;
}

function stopNode(stop, startDate) {
  const node = element('li', 'stop');
  if (stop.arrivalCanceled && stop.departureCanceled) node.classList.add('canceled');
  node.append(element('div', 'station', stop.station));
  if (stop.arrivalPlanned || stop.arrivalCanceled) {
    node.append(timeLine('an', stop.arrivalPlanned, stop.arrivalChanged, stop.arrivalDelay, stop.arrivalCanceled, startDate));
  }
  if (stop.departurePlanned || stop.departureCanceled) {
    node.append(timeLine('ab', stop.departurePlanned, stop.departureChanged, stop.departureDelay, stop.departureCanceled, startDate));
  }
  return node;
}

/** Last stop with an actual (non-canceled) arrival. */
function lastServedStop(stops) {
  return [...stops].reverse().find((stop) => stop.arrivalPlanned && !stop.arrivalCanceled) ?? null;
}

function summaryNode(run) {
  const summary = element('div', 'summary');
  const finalStop = run.stops[run.stops.length - 1];
  const served = lastServedStop(run.stops);
  if (finalStop && served && served !== finalStop) {
    summary.append(element('p', 'note', `Zug endete vorzeitig: letzter Halt mit Ankunft ist ${served.station}, `
      + `Endhalt ${finalStop.station} ist ausgefallen.`));
  }
  if (served) {
    const delay = served.arrivalDelay;
    const kpi = element('div', 'kpi');
    kpi.append(element('span', 'kpi-label', `Ankunft ${served.station}`));
    kpi.append(element('span', 'kpi-value', clockText(served.arrivalChanged ?? served.arrivalPlanned, run.startDate)));
    kpi.append(element('span', delayClass(delay), delay === null ? 'keine Änderung gemeldet' : `${signed(delay)} min`));
    summary.append(kpi);
    const reached = DELAY_THRESHOLDS_MIN.filter((threshold) => delay !== null && delay >= threshold);
    if (reached.length) {
      summary.append(element('p', 'hint', `Ankunftsverspätung dieses Zuges ≥ ${reached.at(-1)} min. `
        + 'Für die Entschädigung zählt die Verspätung am Ziel deiner Reise.'));
    }
  }
  return summary;
}

export function runCard(run, isoDate) {
  const card = element('article', 'run');
  const label = [run.trainType, run.trainNumber].filter(Boolean).join(' ');
  const head = element('header', 'run-head');
  head.append(element('h2', null, label));
  const first = run.stops[0];
  const last = run.stops[run.stops.length - 1];
  const route = [first?.station, last?.station].filter(Boolean).join(' → ');
  const extras = [run.lineNumber ? `Linie ${run.lineNumber}` : null, `Start ${formatIsoDate(run.startDate ?? isoDate)}`].filter(Boolean).join(' · ');
  head.append(element('p', 'route', route));
  head.append(element('p', 'meta', extras));
  card.append(head);
  if (run.startDate && run.startDate !== isoDate) {
    card.append(element('p', 'note', `Dieser Zug ist am ${formatIsoDate(run.startDate)} gestartet.`));
  }
  card.append(summaryNode(run));
  const list = element('ol', 'stops');
  run.stops.forEach((stop) => list.append(stopNode(stop, run.startDate)));
  card.append(list);
  return card;
}

export function emptyState(text) {
  return element('div', 'empty', text);
}

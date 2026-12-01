// DOM building blocks and the train run card (all data inserted as text, never as markup).
import { DELAY_HIGHLIGHT_MIN, DELAY_THRESHOLDS_MIN } from './config.js';
import { clockText, formatIsoDate } from './clock.js';

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

export function delayClass(minutes) {
  if (minutes === null || minutes === undefined) return 'delay none';
  if (minutes >= DELAY_THRESHOLDS_MIN[0]) return 'delay critical';
  if (minutes >= DELAY_HIGHLIGHT_MIN) return 'delay late';
  return 'delay ok';
}

export const signed = (minutes) => (minutes > 0 ? `+${minutes}` : String(minutes));

export function delayBadge(minutes, emptyText = 'keine Ist-Daten') {
  return element('span', delayClass(minutes), minutes === null || minutes === undefined ? emptyText : `${signed(minutes)} min`);
}

/** Hint when an arrival delay reaches a passenger-rights threshold. */
export function thresholdHint(delay, subject) {
  const reached = DELAY_THRESHOLDS_MIN.filter((threshold) => delay !== null && delay >= threshold);
  if (!reached.length) return null;
  return element('p', 'hint', `${subject} ≥ ${reached.at(-1)} min. Für die Entschädigung zählt die Verspätung am Ziel deiner Reise.`);
}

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
  if (delay !== null) line.append(delayBadge(delay));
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

const lastServedStop = (stops) => [...stops].reverse().find((stop) => stop.arrivalPlanned && !stop.arrivalCanceled) ?? null;

function summaryNode(run) {
  const summary = element('div', 'summary');
  const finalStop = run.stops.at(-1);
  const served = lastServedStop(run.stops);
  if (finalStop && served && served !== finalStop) {
    summary.append(element('p', 'note', `Zug endete vorzeitig: letzter Halt mit Ankunft ist ${served.station}, `
      + `Endhalt ${finalStop.station} ist ausgefallen.`));
  }
  if (served) {
    const kpi = element('div', 'kpi');
    kpi.append(element('span', 'kpi-label', `Ankunft ${served.station}`));
    kpi.append(element('span', 'kpi-value', clockText(served.arrivalChanged ?? served.arrivalPlanned, run.startDate)));
    kpi.append(delayBadge(served.arrivalDelay, 'keine Änderung gemeldet'));
    summary.append(kpi);
    const hint = thresholdHint(served.arrivalDelay, 'Ankunftsverspätung dieses Zuges');
    if (hint) summary.append(hint);
  }
  return summary;
}

export function runCard(run, isoDate) {
  const card = element('article', 'run');
  const head = element('header', 'run-head');
  head.append(element('h2', null, [run.trainType, run.trainNumber].filter(Boolean).join(' ')));
  head.append(element('p', 'route', [run.stops[0]?.station, run.stops.at(-1)?.station].filter(Boolean).join(' → ')));
  head.append(element('p', 'meta', [run.lineNumber ? `Linie ${run.lineNumber}` : null,
    `Start ${formatIsoDate(run.startDate ?? isoDate)}`].filter(Boolean).join(' · ')));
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

export const emptyState = (text) => element('div', 'empty', text);

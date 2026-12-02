// Journey cards for the connection search: planned journey, what actually happened, onward options.
import { MINUTES_PER_HOUR } from './config.js';
import { formatMinuteOfDay } from './clock.js';
import { BREAK_REASON, withContinuation } from './realityCheck.js';
import { delayBadge, element, signed, thresholdHint } from './view.js';

const dayMarker = (minutes) => {
  const offset = Math.floor(minutes / (24 * MINUTES_PER_HOUR));
  return offset > 0 ? ` (+${offset})` : offset < 0 ? ` (${offset})` : '';
};
const time = (minutes) => (minutes === null || minutes === undefined || Number.isNaN(minutes)
  ? '–' : `${formatMinuteOfDay(minutes)}${dayMarker(minutes)}`);

function duration(minutes) {
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  return hours ? `${hours} h ${String(minutes % MINUTES_PER_HOUR).padStart(2, '0')} min` : `${minutes} min`;
}

const trainLabel = (net, leg) => {
  const run = net.runs[leg.run];
  return [run.trainType, run.trainNumber].filter(Boolean).join(' ');
};
const stationName = (net, stationIndex) => net.stations[stationIndex]?.name ?? '?';

/** "12:02 → 12:20" with actual time if different. */
function timePair(planned, actual, canceled) {
  const node = element('span', 'time-pair');
  const plannedNode = element('span', 'planned', time(planned));
  node.append(plannedNode);
  if (canceled) {
    plannedNode.classList.add('struck');
    node.append(element('span', 'tag critical', 'ausgefallen'));
  } else if (actual !== null && actual !== undefined && !Number.isNaN(actual) && actual !== planned) {
    plannedNode.classList.add('struck');
    node.append(element('span', 'actual', time(actual)));
    node.append(delayBadge(actual - planned));
  }
  return node;
}

function legNode(net, leg, { actualTimes = true, status = null } = {}) {
  const node = element('li', 'leg');
  if (status && !status.reached) node.classList.add('not-reached');
  node.append(element('div', 'leg-train', trainLabel(net, leg)));
  const departure = element('div', 'leg-line');
  departure.append(element('span', 'time-label', 'ab'),
    timePair(net.depPlan[leg.enter], actualTimes ? net.depActual[leg.enter] : null, actualTimes && net.depCanceled[leg.enter]),
    element('span', 'leg-station', stationName(net, net.depStation[leg.enter])));
  const arrival = element('div', 'leg-line');
  const endedEarly = status?.endedAt !== undefined;
  arrival.append(element('span', 'time-label', 'an'),
    timePair(net.arrPlan[leg.exit], actualTimes ? net.arrActual[leg.exit] : null, actualTimes && (net.arrCanceled[leg.exit] || endedEarly)),
    element('span', 'leg-station', stationName(net, net.arrStation[leg.exit])));
  node.append(departure, arrival);
  return node;
}

function breakNote(net, result) {
  const { breakPoint } = result;
  const station = net.groups[breakPoint.group].name;
  const text = {
    [BREAK_REASON.canceled]: `Zug ab ${station} ist ausgefallen.`,
    [BREAK_REASON.missedConnection]: `Anschluss in ${station} verpasst: Ankunft ${time(breakPoint.time)}, `
      + `Anschlusszug fuhr ${time(breakPoint.missedDeparture)}.`,
    [BREAK_REASON.endedEarly]: `Zug endete vorzeitig in ${station} (an ${time(breakPoint.time)}).`,
  }[breakPoint.reason];
  return element('p', 'note', text);
}

function continuationSection(net, result, onChoose) {
  const section = element('div', 'continuation');
  if (!result.continuations.length) {
    section.append(element('p', 'note', 'Keine Weiterfahrt in den Daten gefunden – tatsächliche Ankunft unbekannt.'));
    return section;
  }
  section.append(element('h3', null, 'Tatsächliche Weiterfahrt'));
  const chosen = result.continuations[result.chosen];
  const legs = element('ol', 'legs');
  chosen.legs.forEach((leg) => legs.append(legNode(net, leg)));
  section.append(legs);
  if (result.continuations.length > 1) {
    section.append(element('p', 'choice-label', 'Anders weitergefahren? Tatsächliche Weiterfahrt wählen:'));
    const chips = element('div', 'chips');
    result.continuations.forEach((journey, index) => {
      const chip = element('button', `chip${index === result.chosen ? ' active' : ''}`,
        `${journey.legs.map((leg) => trainLabel(net, leg)).join(' › ')} · an ${time(journey.arrival)}`);
      chip.type = 'button';
      chip.addEventListener('click', () => onChoose(index));
      chips.append(chip);
    });
    section.append(chips);
  }
  return section;
}

/** Card for one planned journey including the reality check. Re-renders itself when a continuation is chosen. */
export function journeyCard(net, check, { onClaim = null, onSave = null } = {}) {
  const card = element('article', 'journey');
  const render = (result) => {
    card.replaceChildren();
    const { journey } = result;
    const transfers = journey.legs.length - 1;
    const head = element('header', 'journey-head');
    head.append(element('h2', null, `${time(journey.departure)} → ${time(journey.arrival)}`));
    head.append(element('p', 'meta', `${duration(journey.arrival - journey.departure)} · `
      + `${transfers === 0 ? 'direkt' : `${transfers} Umstieg${transfers > 1 ? 'e' : ''}`} · `
      + journey.legs.map((leg) => trainLabel(net, leg)).join(' › ')));
    card.append(head);

    const kpi = element('div', 'kpi');
    kpi.append(element('span', 'kpi-label', 'Tatsächliche Ankunft am Ziel'));
    kpi.append(element('span', 'kpi-value', time(result.actualArrival)));
    kpi.append(delayBadge(result.delay, 'unbekannt'));
    card.append(kpi);
    if (result.delay !== null) {
      const hint = thresholdHint(result.delay, 'Verspätung am Ziel');
      if (hint) card.append(hint);
    }
    card.classList.toggle('late', result.delay !== null && result.delay >= 60);

    const details = element('details', 'journey-details');
    details.append(element('summary', null, result.breakPoint ? 'Details: Reise unterbrochen' : 'Details'));
    const legs = element('ol', 'legs');
    result.legs.forEach((status) => legs.append(legNode(net, status.leg, { status })));
    details.append(legs);
    if (result.breakPoint) {
      details.append(breakNote(net, result), continuationSection(net, result, (index) => render(withContinuation(result, index))));
      details.open = true;
    }
    card.append(details);
    const actions = element('div', 'log-actions');
    if (onSave) {
      const saveButton = element('button', 'btn primary', 'Im Logbuch merken');
      saveButton.type = 'button';
      saveButton.addEventListener('click', () => { saveButton.textContent = onSave(result); });
      actions.append(saveButton);
    }
    if (onClaim) {
      const claimButton = element('button', 'btn claim-button', 'Antrag vorbereiten');
      claimButton.type = 'button';
      claimButton.addEventListener('click', () => onClaim(result));
      actions.append(claimButton);
    }
    if (actions.childElementCount) card.append(actions);
  };
  render(check);
  return card;
}

export const delayText = (minutes) => (minutes === null ? 'unbekannt' : `${signed(minutes)} min`);

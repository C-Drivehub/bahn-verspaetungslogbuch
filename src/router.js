// Connection Scan Algorithm (earliest arrival) on planned or actual times.
// Mode 'plan': planned times, all stops usable. Mode 'actual': actual times, canceled stops unusable.
import { JOURNEYS_PER_SEARCH, MAX_WAIT_MIN } from './config.js';

/** Upper bound of repeated searches per requested result (guards against endless loops). */
const SEARCHES_PER_RESULT = 4;

export const MODE_PLAN = 'plan';
const defaultTransfer = (group) => group.minTransfer;
export const MODE_ACTUAL = 'actual';

export function timesFor(net, mode) {
  return mode === MODE_ACTUAL
    ? { dep: net.depActual, arr: net.arrActual, order: net.orderActual }
    : { dep: net.depPlan, arr: net.arrPlan, order: net.orderPlan };
}

function firstIndexAtOrAfter(order, dep, time) {
  let low = 0;
  let high = order.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (dep[order[middle]] < time) low = middle + 1; else high = middle;
  }
  return low;
}

/**
 * @param origins Map<groupIndex, readyMinute> where the traveller can board (ready = may board at or after)
 * @param destinations Set<groupIndex>
 * @param transfer function (group) → minimum transfer minutes (default: group.minTransfer)
 * @returns journey {legs: [{run, enter, exit}], departure, arrival} or null
 */
export function earliestArrival(net, mode, origins, destinations, transfer = defaultTransfer) {
  const { dep, arr, order } = timesFor(net, mode);
  const groupCount = net.groups.length;
  const transferAt = Int32Array.from(net.groups, (group) => transfer(group));
  const ready = new Float64Array(groupCount).fill(Infinity);
  const parentEnter = new Int32Array(groupCount).fill(-1);
  const parentExit = new Int32Array(groupCount).fill(-1);
  const boarded = new Int32Array(net.runs.length).fill(-1);
  // tie-breaker: among equal arrival times prefer fewer trains (legs)
  const legsAt = new Int32Array(groupCount).fill(0);
  const legsOnRun = new Int32Array(net.runs.length).fill(0);
  let bestLegs = Infinity;
  let earliestStart = Infinity;
  for (const [group, minute] of origins) {
    ready[group] = Math.min(ready[group], minute);
    earliestStart = Math.min(earliestStart, minute);
  }
  const actual = mode === MODE_ACTUAL;
  let bestArrival = Infinity;
  let bestEnter = -1;
  let bestExit = -1;

  for (let k = firstIndexAtOrAfter(order, dep, earliestStart); k < order.length; k++) {
    const c = order[k];
    if (dep[c] > bestArrival) break;
    const run = net.run[c];
    if (boarded[run] === -1) {
      if (actual && net.depCanceled[c]) continue;
      if (ready[net.depGroup[c]] > dep[c]) continue;
      boarded[run] = c;
      legsOnRun[run] = legsAt[net.depGroup[c]] + 1;
    }
    if (actual && net.arrCanceled[c]) continue; // train passes this stop without stopping
    const group = net.arrGroup[c];
    if (group < 0) continue;
    const legs = legsOnRun[run];
    if (destinations.has(group) && (arr[c] < bestArrival || (arr[c] === bestArrival && legs < bestLegs))) {
      bestArrival = arr[c];
      bestLegs = legs;
      bestEnter = boarded[run];
      bestExit = c;
    }
    const readyAgain = arr[c] + transferAt[group];
    if (readyAgain < ready[group] || (readyAgain === ready[group] && legs < legsAt[group])) {
      ready[group] = readyAgain;
      legsAt[group] = legs;
      parentEnter[group] = boarded[run];
      parentExit[group] = c;
    }
  }
  if (bestExit === -1) return null;

  const legs = [];
  let enter = bestEnter;
  let exit = bestExit;
  const guard = new Set();
  while (enter !== -1 && !guard.has(enter)) {
    guard.add(enter);
    legs.unshift({ run: net.run[enter], enter, exit });
    const group = net.depGroup[enter];
    if (origins.has(group) && origins.get(group) <= dep[enter]) break;
    exit = parentExit[group];
    enter = parentEnter[group];
  }
  return { legs, departure: dep[legs[0].enter], arrival: bestArrival, mode };
}

const journeySignature = (journey) => journey.legs.map((leg) => `${leg.run}:${leg.enter}:${leg.exit}`).join('|');

/**
 * Several journeys: repeats the search, each time only allowing departures after the previous journey's departure,
 * until departures lie beyond the search window. Journeys with the same arrival keep the latest departure.
 * @param origins Map<groupIndex, earliest boarding minute>
 */
export function searchJourneys(net, mode, origins, destinations,
  { limit = JOURNEYS_PER_SEARCH, windowMin = MAX_WAIT_MIN, transfer = defaultTransfer } = {}) {
  const byArrival = new Map();
  const seen = new Set();
  const firstReady = Math.min(...origins.values());
  let notBefore = firstReady;
  let searches = 0;
  while (notBefore <= firstReady + windowMin && searches < limit * SEARCHES_PER_RESULT) {
    searches++;
    const shifted = new Map([...origins].map(([group, ready]) => [group, Math.max(ready, notBefore)]));
    const journey = earliestArrival(net, mode, shifted, destinations, transfer);
    if (!journey || journey.departure > firstReady + windowMin) break;
    const signature = journeySignature(journey);
    if (!seen.has(signature)) {
      seen.add(signature);
      const known = byArrival.get(journey.arrival);
      if (!known || journey.departure > known.departure) byArrival.set(journey.arrival, journey);
    }
    notBefore = journey.departure + 1;
  }
  return [...byArrival.values()].sort((a, b) => a.departure - b.departure).slice(0, limit);
}

/** Keeps journeys that take at most maxExtraMin longer than the fastest one. */
export function withinFastest(journeys, maxExtraMin) {
  if (!journeys.length) return journeys;
  const fastest = Math.min(...journeys.map((journey) => journey.arrival - journey.departure));
  return journeys.filter((journey) => journey.arrival - journey.departure <= fastest + maxExtraMin);
}

/** Connections of a leg (enter … exit) along its run. */
export function legConnections(net, leg) {
  const list = net.runs[leg.run].connections;
  const from = list.indexOf(leg.enter);
  const to = list.indexOf(leg.exit);
  return from === -1 || to === -1 ? [leg.enter, leg.exit] : list.slice(from, to + 1);
}

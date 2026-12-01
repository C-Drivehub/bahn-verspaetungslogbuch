// Compares a planned journey with what actually happened and, if it broke (train canceled,
// connection missed, train ended early), finds the actual onward journeys from the break point.
import { CONTINUATIONS_PER_BREAK } from './config.js';
import { MODE_ACTUAL, legConnections, searchJourneys } from './router.js';

export const BREAK_REASON = Object.freeze({
  canceled: 'canceled',           // train did not depart from the boarding stop
  missedConnection: 'missed',     // arrived too late to change trains
  endedEarly: 'endedEarly',       // train did not reach the alighting stop
});

/** Last stop of the leg the train actually reached (stops with canceled arrival are skipped). */
function lastReachedStop(net, connections) {
  for (let k = connections.length - 1; k >= 0; k--) {
    if (!net.arrCanceled[connections[k]]) return connections[k];
  }
  return -1;
}

/**
 * @param journey planned journey from searchJourneys(..., MODE_PLAN, ...)
 * @param destinations Set of destination groups
 * @param actualTransfer function (group) → minutes needed between actual arrival and actual departure
 */
export function checkJourney(net, journey, destinations, actualTransfer = (group) => group.minTransfer) {
  const legs = [];
  let previousArrival = null; // actual arrival of the previous leg
  let breakPoint = null;

  for (const [position, leg] of journey.legs.entries()) {
    const connections = legConnections(net, leg);
    const boardGroup = net.depGroup[leg.enter];
    const actualDeparture = net.depActual[leg.enter];
    const status = { leg, connections, actualDeparture, actualArrival: net.arrActual[leg.exit], reached: true };
    legs.push(status);

    if (net.depCanceled[leg.enter]) {
      breakPoint = { reason: BREAK_REASON.canceled, group: boardGroup,
        time: previousArrival ?? net.depPlan[leg.enter], alreadyAtStation: position === 0, legIndex: position };
      status.reached = false;
      break;
    }
    if (previousArrival !== null && previousArrival + actualTransfer(net.groups[boardGroup]) > actualDeparture) {
      breakPoint = { reason: BREAK_REASON.missedConnection, group: boardGroup, time: previousArrival,
        alreadyAtStation: false, legIndex: position, missedDeparture: actualDeparture };
      status.reached = false;
      break;
    }
    if (net.arrCanceled[leg.exit]) {
      const last = lastReachedStop(net, connections);
      const group = last === -1 ? boardGroup : net.arrGroup[last];
      const time = last === -1 ? actualDeparture : net.arrActual[last];
      status.actualArrival = last === -1 ? null : time;
      status.endedAt = last;
      breakPoint = { reason: BREAK_REASON.endedEarly, group, time, alreadyAtStation: false, legIndex: position };
      break;
    }
    previousArrival = status.actualArrival;
  }

  const plannedArrival = net.arrPlan[journey.legs.at(-1).exit];
  if (!breakPoint) {
    return { journey, legs, breakPoint: null, continuations: [], plannedArrival,
      actualArrival: previousArrival, delay: previousArrival - plannedArrival };
  }
  if (destinations.has(breakPoint.group) && breakPoint.reason === BREAK_REASON.endedEarly) {
    // reached a stop of the destination group after all (e.g. other platform station)
    return { journey, legs, breakPoint, continuations: [], chosen: null, plannedArrival,
      actualArrival: breakPoint.time, delay: breakPoint.time - plannedArrival };
  }
  // at the break station: board immediately if we never left it, otherwise allow the transfer time
  const transfer = breakPoint.alreadyAtStation ? 0 : actualTransfer(net.groups[breakPoint.group]);
  const continuations = searchJourneys(net, MODE_ACTUAL, new Map([[breakPoint.group, breakPoint.time + transfer]]), destinations,
    { limit: CONTINUATIONS_PER_BREAK, transfer: actualTransfer });
  return withContinuation({ journey, legs, breakPoint, continuations, plannedArrival }, 0);
}

/** Selects which continuation the traveller actually took (index into continuations). */
export function withContinuation(result, choice) {
  const chosen = result.continuations[choice] ?? null;
  const actualArrival = chosen?.arrival ?? null;
  return { ...result, chosen: chosen ? choice : null,
    actualArrival, delay: actualArrival === null ? null : actualArrival - result.plannedArrival };
}

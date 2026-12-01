// One connection search as shown in the app: planned journeys within the search window,
// filtered to "at most X minutes longer than the fastest", each checked against actual times.
import { MAX_JOURNEYS_SHOWN } from './config.js';
import { MODE_PLAN, searchJourneys, withinFastest } from './router.js';
import { checkJourney } from './realityCheck.js';
import { actualTransferFn, planTransferFn } from './settings.js';

export function searchConnections(net, { origin, destination, minuteOfDay, settings }) {
  const destinations = new Set([destination.index]);
  const candidates = searchJourneys(net, MODE_PLAN, new Map([[origin.index, minuteOfDay]]), destinations, {
    limit: MAX_JOURNEYS_SHOWN, windowMin: settings.searchWindowMin, transfer: planTransferFn(settings),
  });
  const journeys = withinFastest(candidates, settings.maxExtraMin);
  const actualTransfer = actualTransferFn(settings);
  return journeys.map((journey) => checkJourney(net, journey, destinations, actualTransfer));
}

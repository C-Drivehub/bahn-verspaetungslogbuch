// Smoke test against the real published data (run in CI after building it). Logs only.
// Usage: node tools/smoke_test.mjs <dataDir> [date]
import { createDiskStore } from '../test/diskStore.mjs';
import { findTrainRuns } from '../src/trainRunQuery.js';
import { loadNetwork } from '../src/network.js';
import { MODE_PLAN, searchJourneys } from '../src/router.js';
import { checkJourney } from '../src/realityCheck.js';
import { formatMinuteOfDay } from '../src/clock.js';

const DATA_DIR = process.argv[2] ?? 'dist/data';
const counter = { bytes: 0 };
const store = createDiskStore(DATA_DIR, counter);
const index = await store.loadIndex();
const date = process.argv[3] ?? index.days[Math.floor(index.days.length / 2)];
const KB = 1024;
const log = (...parts) => console.log('[smoke]', ...parts);
const ROUTES = [['Chemnitz Hbf', 'München Hbf', 7 * 60], ['Leipzig Hbf', 'Hamburg Hbf', 9 * 60], ['Borna (b Leipzig)', 'Freiburg (Breisgau) Hbf', 6 * 60]];
const TRAINS = ['701', '1507'];

log(`data ${index.version}: ${index.days.length} days (${index.days[0]} .. ${index.days.at(-1)}), `
  + `monthly ${index.sources.monthly.join(',')}, raw days ${index.sources.rawDays.length}, ${(index.totalBytes / KB / KB).toFixed(0)} MB`);
const { groups } = await store.loadStations();
log(`stations: ${groups.length} groups, without coordinates: ${groups.filter((g) => g.lat === null).length}`);

for (const train of TRAINS) {
  counter.bytes = 0;
  const started = performance.now();
  const { runs } = await findTrainRuns(store, { trainNumber: train, isoDate: date });
  log(`train ${train} on ${date}: ${runs.map((r) => `${r.trainType} ${r.trainNumber} (${r.stops.length} stops, ${r.stops[0]?.station} → ${r.stops.at(-1)?.station}, `
    + `last arr delay ${r.stops.at(-1)?.arrivalDelay})`).join('; ') || 'none'} | ${(counter.bytes / KB).toFixed(0)} KB, ${(performance.now() - started).toFixed(0)} ms`);
}

for (const [from, to, minute] of ROUTES) {
  const origin = groups.find((g) => g.name === from);
  const destination = groups.find((g) => g.name === to);
  if (!origin || !destination) { log(`route ${from} → ${to}: station not found`); continue; }
  counter.bytes = 0;
  const started = performance.now();
  const net = await loadNetwork(store, { isoDate: date, minuteOfDay: minute, origin, destination });
  const loaded = performance.now();
  const destinations = new Set([destination.index]);
  const journeys = searchJourneys(net, MODE_PLAN, new Map([[origin.index, minute]]), destinations);
  const checks = journeys.map((journey) => checkJourney(net, journey, destinations));
  log(`route ${from} → ${to} ${date} ${formatMinuteOfDay(minute)}: ${net.tiles.length} tiles, ${net.count} connections, `
    + `${(counter.bytes / KB).toFixed(0)} KB, load ${(loaded - started).toFixed(0)} ms, search+check ${(performance.now() - loaded).toFixed(0)} ms`);
  for (const check of checks) {
    const legs = check.journey.legs.map((leg) => `${net.runs[leg.run].trainType} ${net.runs[leg.run].trainNumber}`).join(' > ');
    log(`   ${formatMinuteOfDay(check.journey.departure)} → ${formatMinuteOfDay(check.journey.arrival)} ${legs} | actual `
      + `${check.actualArrival === null ? '?' : formatMinuteOfDay(check.actualArrival)} (${check.delay ?? '?'} min)`
      + `${check.breakPoint ? ` break: ${check.breakPoint.reason} at ${net.groups[check.breakPoint.group].name}` : ''}`);
  }
}

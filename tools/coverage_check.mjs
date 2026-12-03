// Data coverage check (CI, log only): long-distance connections per departure hour for the last days,
// and Chemnitz Hbf -> München Hbf on several days.
import { createDiskStore } from '../test/diskStore.mjs';
import { readColumns } from '../src/parquetColumns.js';
import { CONNECTION_COLUMN, longDistancePath, MINUTES_PER_HOUR } from '../src/config.js';
import { loadNetwork } from '../src/network.js';
import { searchConnections } from '../src/connectionSearch.js';
import { normaliseSettings } from '../src/settings.js';
import { formatMinuteOfDay } from '../src/clock.js';

const DAYS_TO_CHECK = 8;
const HOURS = 24;
const store = createDiskStore(process.argv[2] ?? 'dist/data');
const index = await store.loadIndex();
const log = (...parts) => console.log('[coverage]', ...parts);
const days = index.days.slice(-DAYS_TO_CHECK);
for (const day of days) {
  const file = await store.loadParquet(longDistancePath(day));
  const deps = file ? (await readColumns(file, [CONNECTION_COLUMN.departurePlanned]))[CONNECTION_COLUMN.departurePlanned] : [];
  const perHour = new Array(HOURS).fill(0);
  for (const minute of deps) { const hour = Math.floor(Number(minute) / MINUTES_PER_HOUR); if (hour >= 0 && hour < HOURS) perHour[hour]++; }
  log(day, 'fv connections', deps.length, '| per hour', perHour.join(' '));
}
const { groups } = await store.loadStations();
const origin = groups.find((g) => g.name === 'Chemnitz Hbf');
const destination = groups.find((g) => g.name === 'München Hbf');
for (const day of days) {
  const net = await loadNetwork(store, { isoDate: day, minuteOfDay: 7 * MINUTES_PER_HOUR, origin, destination });
  const checks = searchConnections(net, { origin, destination, minuteOfDay: 7 * MINUTES_PER_HOUR, settings: normaliseSettings() });
  log(day, 'Chemnitz->München 07:00:', checks.map((c) => `${formatMinuteOfDay(c.journey.departure)}-${formatMinuteOfDay(c.journey.arrival)} `
    + c.journey.legs.map((l) => `${net.runs[l.run].trainType} ${net.runs[l.run].trainNumber}`).join('>')).join(' | ') || 'none');
}

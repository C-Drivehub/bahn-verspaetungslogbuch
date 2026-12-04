// Temporary probe: find hours with missing long-distance data over the whole published window.
import { createDiskStore } from '../../test/diskStore.mjs';
import { readColumns } from '../../src/parquetColumns.js';
import { CONNECTION_COLUMN, longDistancePath, MINUTES_PER_HOUR } from '../../src/config.js';

const HOURS = 24;
const GAP_SHARE = 0.3;           // hour counts as gap below 30 % of the typical value for that hour
const QUIET_HOUR_MIN_TYPICAL = 40; // ignore night hours with little traffic anyway
const store = createDiskStore(process.argv[2]);
const index = await store.loadIndex();
const table = [];
for (const day of index.days) {
  const file = await store.loadParquet(longDistancePath(day));
  const deps = file ? (await readColumns(file, [CONNECTION_COLUMN.departurePlanned]))[CONNECTION_COLUMN.departurePlanned] : [];
  const perHour = new Array(HOURS).fill(0);
  for (const minute of deps) { const h = Math.floor(Number(minute) / MINUTES_PER_HOUR); if (h >= 0 && h < HOURS) perHour[h]++; }
  table.push({ day, perHour });
}
const median = (values) => { const s = [...values].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const typical = Array.from({ length: HOURS }, (_, h) => median(table.map((r) => r.perHour[h])));
console.log('typical per hour', typical.join(' '));
let gapHours = 0; const gapDays = [];
for (const { day, perHour } of table) {
  const gaps = perHour.map((n, h) => (typical[h] >= QUIET_HOUR_MIN_TYPICAL && n < GAP_SHARE * typical[h] ? h : -1)).filter((h) => h >= 0);
  if (gaps.length) { gapHours += gaps.length; gapDays.push(`${day}: ${gaps.join(',')}`); }
}
console.log(`window ${index.days[0]} .. ${index.days.at(-1)}, ${index.days.length} days, ${gapDays.length} days with gaps, ${gapHours} gap hours`);
console.log(gapDays.join('\n'));

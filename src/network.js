// Loads the connections needed for a search (long-distance network + regional/bus tiles in a corridor
// between start and destination) and turns them into typed arrays for the router.
import {
  CONNECTION_COLUMN, CONNECTION_COLUMNS, CORRIDOR_MIN_KM, CORRIDOR_SHARE_OF_DISTANCE, EARLY_MORNING_LIMIT_MIN,
  KM_PER_DEGREE_LAT, LATE_EVENING_LIMIT_MIN, MINUTES_PER_DAY, longDistancePath, tilePath,
} from './config.js';
import { shiftIsoDate } from './clock.js';
import { readColumns } from './parquetColumns.js';

const DEG_TO_RAD = Math.PI / 180;
const HALF = 0.5;

function projector(referenceLat) {
  const kmPerDegreeLon = KM_PER_DEGREE_LAT * Math.cos(referenceLat * DEG_TO_RAD);
  return (lat, lon) => ({ x: lon * kmPerDegreeLon, y: lat * KM_PER_DEGREE_LAT });
}

function distanceToSegment(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Tiles whose area lies within the corridor around the line from origin to destination. */
export function corridorTiles(index, origin, destination) {
  const result = new Set([origin.tile, destination.tile]);
  if (index.tiles.includes(index.unplacedTile)) result.add(index.unplacedTile);
  if (origin.lat === null || destination.lat === null) return [...result].filter((t) => index.tiles.includes(t));
  const project = projector((origin.lat + destination.lat) / 2);
  const a = project(origin.lat, origin.lon);
  const b = project(destination.lat, destination.lon);
  const corridorKm = Math.max(CORRIDOR_MIN_KM, CORRIDOR_SHARE_OF_DISTANCE * Math.hypot(b.x - a.x, b.y - a.y));
  for (const tile of index.tiles) {
    if (tile === index.unplacedTile) continue;
    const [row, col] = tile.split('_').map(Number);
    const southWest = project(row * index.tileLatDeg, col * index.tileLonDeg);
    const northEast = project((row + 1) * index.tileLatDeg, (col + 1) * index.tileLonDeg);
    const center = { x: (southWest.x + northEast.x) * HALF, y: (southWest.y + northEast.y) * HALF };
    const halfDiagonal = Math.hypot(northEast.x - southWest.x, northEast.y - southWest.y) * HALF;
    if (distanceToSegment(center, a, b) <= corridorKm + halfDiagonal) result.add(tile);
  }
  return [...result].filter((tile) => index.tiles.includes(tile));
}

/** Which start days to load (offset in days relative to the search date) for a search time. */
export function daysToLoad(minuteOfDay) {
  const offsets = [0];
  if (minuteOfDay < EARLY_MORNING_LIMIT_MIN) offsets.unshift(-1);
  if (minuteOfDay > LATE_EVENING_LIMIT_MIN) offsets.push(1);
  return offsets;
}

const valueOrNaN = (value) => (value === null || value === undefined ? NaN : Number(value));

/**
 * @returns network: typed arrays per connection, runs, sort orders for planned and actual departure,
 *   all times in minutes after midnight of `isoDate`.
 */
export async function loadNetwork(store, { isoDate, minuteOfDay, origin, destination }, onBytes = () => {}) {
  const index = await store.loadIndex();
  const { stations, groups } = await store.loadStations(onBytes);
  const tiles = corridorTiles(index, origin, destination);
  const parts = [];
  for (const offset of daysToLoad(minuteOfDay)) {
    const date = shiftIsoDate(isoDate, offset);
    if (!index.days.includes(date)) continue;
    const paths = [longDistancePath(date), ...tiles.map((tile) => tilePath(date, tile))];
    const files = await Promise.all(paths.map((path) => store.loadParquet(path, onBytes)));
    for (const file of files) {
      if (file) parts.push({ date, shift: offset * MINUTES_PER_DAY, columns: await readColumns(file, CONNECTION_COLUMNS) });
    }
  }
  return buildNetwork(parts, stations, groups, tiles);
}

export function buildNetwork(parts, stations, groups, tiles = []) {
  const C = CONNECTION_COLUMN;
  const count = parts.reduce((sum, part) => sum + part.columns[C.runId].length, 0);
  const net = {
    count, groups, stations, tiles,
    depStation: new Int32Array(count), arrStation: new Int32Array(count),
    depGroup: new Int32Array(count), arrGroup: new Int32Array(count),
    depPlan: new Float64Array(count), arrPlan: new Float64Array(count),
    depActual: new Float64Array(count), arrActual: new Float64Array(count),
    depCanceled: new Uint8Array(count), arrCanceled: new Uint8Array(count),
    run: new Int32Array(count), runs: [],
  };
  const runIndex = new Map();
  let i = 0;
  for (const { date, shift, columns } of parts) {
    const rows = columns[C.runId].length;
    for (let row = 0; row < rows; row++, i++) {
      const key = `${date}#${columns[C.runId][row]}`;
      let run = runIndex.get(key);
      if (run === undefined) {
        run = net.runs.length;
        runIndex.set(key, run);
        net.runs.push({ key, startDate: date, trainType: columns[C.trainType][row] ?? '',
          trainNumber: String(columns[C.trainNumber][row] ?? ''), connections: [] });
      }
      net.run[i] = run;
      net.runs[run].connections.push(i);
      const depStation = Number(columns[C.departureStation][row]);
      const arrStation = Number(columns[C.arrivalStation][row]);
      net.depStation[i] = depStation;
      net.arrStation[i] = arrStation;
      net.depGroup[i] = stations[depStation]?.group ?? -1;
      net.arrGroup[i] = stations[arrStation]?.group ?? -1;
      net.depPlan[i] = Number(columns[C.departurePlanned][row]) + shift;
      net.arrPlan[i] = Number(columns[C.arrivalPlanned][row]) + shift;
      // missing actual time = no change reported → planned time
      const depActual = valueOrNaN(columns[C.departureActual][row]);
      const arrActual = valueOrNaN(columns[C.arrivalActual][row]);
      net.depActual[i] = (Number.isNaN(depActual) ? net.depPlan[i] - shift : depActual) + shift;
      net.arrActual[i] = (Number.isNaN(arrActual) ? net.arrPlan[i] - shift : arrActual) + shift;
      net.depCanceled[i] = columns[C.departureCanceled][row] ? 1 : 0;
      net.arrCanceled[i] = columns[C.arrivalCanceled][row] ? 1 : 0;
    }
  }
  for (const run of net.runs) run.connections.sort((a, b) => net.depPlan[a] - net.depPlan[b]);
  const order = (times) => Int32Array.from({ length: count }, (_, k) => k).sort((a, b) => times[a] - times[b]);
  net.orderPlan = order(net.depPlan);
  net.orderActual = order(net.depActual);
  return net;
}

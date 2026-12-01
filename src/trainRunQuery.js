// Train run lookup in the train shard files: trains/DAY/BUCKET.parquet holds all runs starting on DAY
// whose train number % trainBuckets == BUCKET, sorted by run_id and stop_index.
import { MINUTES_PER_DAY, TRAIN_COLUMN, TRAIN_DETAIL_COLUMNS, TRAIN_LOOKUP_COLUMNS, trainShardPath } from './config.js';
import { readColumns } from './parquetColumns.js';
import { shiftIsoDate, toClock } from './clock.js';

/** Splits user input like "ICE 1507", "ice1507" or "1507" into type and number. */
export function parseTrainInput(input) {
  const match = /^\s*([A-Za-zÄÖÜäöü]*)\s*0*(\d+)\s*$/.exec(input ?? '');
  if (!match) return null;
  return { trainType: match[1].toUpperCase() || null, trainNumber: match[2] };
}

export const normaliseNumber = (value) => String(value ?? '').replace(/^0+(?=\d)/, '');
export const trainBucket = (trainNumber, buckets) => Number(normaliseNumber(trainNumber)) % buckets;

const difference = (planned, actual) => (planned && actual ? actual.minutes - planned.minutes : null);

function runRanges(runIds, wanted) {
  const ranges = new Map();
  for (let row = 0; row < runIds.length; row++) {
    const runId = runIds[row];
    if (!wanted.has(runId)) continue;
    const range = ranges.get(runId);
    if (range) range[1] = row + 1;
    else ranges.set(runId, [row, row + 1]);
  }
  return [...ranges.values()];
}

function buildRun(columns, startDate, stations) {
  const C = TRAIN_COLUMN;
  const actual = (planned, delay) => (planned === null || planned === undefined || delay === null || delay === undefined
    ? null : Number(planned) + Number(delay));
  const stops = columns[C.runId].map((_, i) => {
    const arrivalPlanned = toClock(columns[C.arrivalPlanned][i], startDate);
    const arrivalChanged = toClock(actual(columns[C.arrivalPlanned][i], columns[C.arrivalDelay][i]), startDate);
    const departurePlanned = toClock(columns[C.departurePlanned][i], startDate);
    const departureChanged = toClock(actual(columns[C.departurePlanned][i], columns[C.departureDelay][i]), startDate);
    const station = stations[columns[C.station][i]];
    return {
      station: station?.name ?? '?',
      eva: station?.eva,
      group: station?.group,
      stopIndex: Number(columns[C.stopIndex][i]),
      arrivalPlanned, departurePlanned, arrivalChanged, departureChanged,
      arrivalDelay: difference(arrivalPlanned, arrivalChanged),
      departureDelay: difference(departurePlanned, departureChanged),
      arrivalCanceled: Boolean(columns[C.arrivalCanceled][i]),
      departureCanceled: Boolean(columns[C.departureCanceled][i]),
    };
  }).sort((a, b) => a.stopIndex - b.stopIndex);
  return {
    runKey: `${startDate}#${columns[C.runId][0]}`,
    startDate,
    trainType: columns[C.trainType][0] ?? '',
    trainNumber: normaliseNumber(columns[C.trainNumber][0]),
    lineNumber: columns[C.lineNumber][0] ?? null,
    finalDestination: stops.at(-1)?.station ?? null,
    stops,
  };
}

async function runsInShard(shard, startDate, wantedNumber, stations) {
  if (!shard) return [];
  const lookup = await readColumns(shard, TRAIN_LOOKUP_COLUMNS);
  const numbers = lookup[TRAIN_COLUMN.trainNumber];
  const runIds = lookup[TRAIN_COLUMN.runId];
  const wanted = new Set();
  for (let row = 0; row < numbers.length; row++) {
    if (normaliseNumber(numbers[row]) === wantedNumber) wanted.add(runIds[row]);
  }
  const runs = [];
  for (const [rowStart, rowEnd] of runRanges(runIds, wanted)) {
    runs.push(buildRun(await readColumns(shard, TRAIN_DETAIL_COLUMNS, rowStart, rowEnd), startDate, stations));
  }
  return runs;
}

const stopsOnDate = (run, isoDate) => run.stops.some((stop) =>
  stop.arrivalPlanned?.date === isoDate || stop.departurePlanned?.date === isoDate);
const crossesMidnight = (run) => run.stops.some((stop) =>
  (stop.arrivalPlanned?.minutes ?? 0) >= MINUTES_PER_DAY || (stop.departurePlanned?.minutes ?? 0) >= MINUTES_PER_DAY);
const firstDeparture = (run) => run.stops[0]?.departurePlanned?.minutes ?? 0;

/**
 * @param store data store ({loadIndex, loadStations, loadParquet})
 * @returns {Promise<{runs: object[], dateAvailable: boolean}>}
 */
export async function findTrainRuns(store, { trainNumber, isoDate }, onPhase = () => {}, onBytes = () => {}) {
  const wantedNumber = normaliseNumber(trainNumber);
  const index = await store.loadIndex();
  if (!index.days.includes(isoDate)) return { runs: [], dateAvailable: false };
  const { stations } = await store.loadStations(onBytes);
  const bucket = trainBucket(wantedNumber, index.trainBuckets);
  const loadShard = (date) => (index.days.includes(date) ? store.loadParquet(trainShardPath(date, bucket), onBytes) : null);

  onPhase('Suche Zug …');
  let runs = await runsInShard(await loadShard(isoDate), isoDate, wantedNumber, stations);
  // Night trains: the run on this date may have started the day before.
  if (!runs.length || runs.some(crossesMidnight)) {
    const previousDate = shiftIsoDate(isoDate, -1);
    onPhase('Prüfe Vortag (Nachtzüge) …');
    const earlier = await runsInShard(await loadShard(previousDate), previousDate, wantedNumber, stations);
    runs = [...earlier.filter((run) => stopsOnDate(run, isoDate)), ...runs];
  }
  const startOrder = (run) => `${run.startDate}#${String(firstDeparture(run)).padStart(5, '0')}`;
  return { runs: runs.sort((a, b) => startOrder(a).localeCompare(startOrder(b))), dateAvailable: true };
}

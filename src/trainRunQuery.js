// Finds train runs in the per-day data files.
// Day files hold all stops of runs that START on that day, sorted by run_id and stop_index,
// so the stops of one run are a contiguous row range.
import { parquetRead } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import {
  DAY_COLUMN, DETAIL_COLUMNS, LOOKUP_COLUMNS, MINUTES_PER_DAY, MINUTES_PER_HOUR, MS_PER_DAY,
} from './config.js';

/** Splits user input like "ICE 1507", "ice1507" or "1507" into type and number. */
export function parseTrainInput(input) {
  const match = /^\s*([A-Za-zÄÖÜäöü]*)\s*0*(\d+)\s*$/.exec(input ?? '');
  if (!match) return null;
  return { trainType: match[1].toUpperCase() || null, trainNumber: match[2] };
}

const normaliseNumber = (value) => String(value ?? '').replace(/^0+(?=\d)/, '');

export function shiftIsoDate(isoDate, days) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Reads columns for rows [rowStart, rowEnd) into plain arrays (column-wise, no row objects). */
export async function readColumns({ file, metadata }, columns, rowStart = 0, rowEnd = Number(metadata.num_rows)) {
  const length = rowEnd - rowStart;
  const result = Object.fromEntries(columns.map((name) => [name, new Array(length)]));
  await parquetRead({
    file, metadata, columns, rowStart, rowEnd, compressors,
    onChunk: ({ columnName, columnData, rowStart: chunkStart }) => {
      const target = result[columnName];
      if (!target) return;
      for (let i = 0; i < columnData.length; i++) {
        const row = chunkStart + i;
        if (row >= rowStart && row < rowEnd) target[row - rowStart] = columnData[i];
      }
    },
  });
  return result;
}

/** Minutes after the start day's midnight → wall clock on the right calendar day. */
export function toClock(minutesAfterStart, startDate) {
  if (minutesAfterStart === null || minutesAfterStart === undefined) return null;
  const minutes = Number(minutesAfterStart);
  const dayOffset = Math.floor(minutes / MINUTES_PER_DAY);
  const minuteOfDay = minutes - dayOffset * MINUTES_PER_DAY;
  const hours = String(Math.floor(minuteOfDay / MINUTES_PER_HOUR)).padStart(2, '0');
  const mins = String(minuteOfDay % MINUTES_PER_HOUR).padStart(2, '0');
  return { date: shiftIsoDate(startDate, dayOffset), time: `${hours}:${mins}`, minutes };
}

const difference = (planned, actual) => (planned && actual ? actual.minutes - planned.minutes : null);

/** Row ranges [start, end) for the given run ids (run_id column is sorted ascending). */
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

function buildRun(columns, startDate) {
  const C = DAY_COLUMN;
  const count = columns[C.runId].length;
  const stops = [];
  for (let i = 0; i < count; i++) {
    const arrivalPlanned = toClock(columns[C.arrivalPlanned][i], startDate);
    const arrivalActual = toClock(columns[C.arrivalActual][i], startDate);
    const departurePlanned = toClock(columns[C.departurePlanned][i], startDate);
    const departureActual = toClock(columns[C.departureActual][i], startDate);
    stops.push({
      station: columns[C.station][i],
      eva: columns[C.eva][i],
      stopIndex: Number(columns[C.stopIndex][i]),
      arrivalPlanned, departurePlanned,
      arrivalChanged: arrivalActual,
      departureChanged: departureActual,
      arrivalDelay: difference(arrivalPlanned, arrivalActual),
      departureDelay: difference(departurePlanned, departureActual),
      arrivalCanceled: Boolean(columns[C.arrivalCanceled][i]),
      departureCanceled: Boolean(columns[C.departureCanceled][i]),
    });
  }
  stops.sort((a, b) => a.stopIndex - b.stopIndex);
  return {
    runKey: `${startDate}#${columns[C.runId][0]}`,
    startDate,
    trainType: columns[C.trainType][0] ?? '',
    trainNumber: normaliseNumber(columns[C.trainNumber][0]),
    lineNumber: columns[C.lineNumber][0] ?? null,
    finalDestination: columns[C.finalDestination][0] ?? null,
    stops,
  };
}

/** All runs with the train number that start on the day of this file. */
async function runsInDay(day, startDate, wantedNumber) {
  const lookup = await readColumns(day, LOOKUP_COLUMNS);
  const numbers = lookup[DAY_COLUMN.trainNumber];
  const runIds = lookup[DAY_COLUMN.runId];
  const wanted = new Set();
  for (let row = 0; row < numbers.length; row++) {
    if (normaliseNumber(numbers[row]) === wantedNumber) wanted.add(runIds[row]);
  }
  const runs = [];
  for (const [rowStart, rowEnd] of runRanges(runIds, wanted)) {
    runs.push(buildRun(await readColumns(day, DETAIL_COLUMNS, rowStart, rowEnd), startDate));
  }
  return runs;
}

const stopsOnDate = (run, isoDate) => run.stops.some((stop) =>
  stop.arrivalPlanned?.date === isoDate || stop.departurePlanned?.date === isoDate);

const crossesMidnight = (run) => run.stops.some((stop) =>
  (stop.arrivalPlanned?.minutes ?? 0) >= MINUTES_PER_DAY || (stop.departurePlanned?.minutes ?? 0) >= MINUTES_PER_DAY);

const firstDeparture = (run) => run.stops[0]?.departurePlanned?.minutes ?? 0;

/**
 * @param {{loadDay: (isoDate: string, onBytes?: Function) => Promise<{file, metadata} | null>}} loader
 * @returns {Promise<{runs: object[], dateAvailable: boolean}>}
 */
export async function findTrainRuns(loader, { trainNumber, isoDate }, onPhase = () => {}, onBytes = () => {}) {
  const wantedNumber = normaliseNumber(trainNumber);
  onPhase('Lade Tagesdaten …');
  const day = await loader.loadDay(isoDate, onBytes);
  if (!day) return { runs: [], dateAvailable: false };
  onPhase('Suche Zug …');
  let runs = await runsInDay(day, isoDate, wantedNumber);

  // Night trains: the run on this date may have started the day before. Check the previous day
  // if nothing was found, or if the train found runs past midnight (so it is a night train).
  if (!runs.length || runs.some(crossesMidnight)) {
    const previousDate = shiftIsoDate(isoDate, -1);
    onPhase('Prüfe Vortag (Nachtzüge) …');
    const previousDay = await loader.loadDay(previousDate, onBytes);
    if (previousDay) {
      const earlier = await runsInDay(previousDay, previousDate, wantedNumber);
      runs = [...earlier.filter((run) => stopsOnDate(run, isoDate)), ...runs];
    }
  }
  const startOrder = (run) => `${run.startDate}#${String(firstDeparture(run)).padStart(5, '0')}`;
  return { runs: runs.sort((a, b) => startOrder(a).localeCompare(startOrder(b))), dateAvailable: true };
}

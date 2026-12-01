// Finds all stops of one train run in a monthly parquet file while reading as little as possible:
//   phase 1  read only the train number column (row groups pruned by statistics where possible)
//   phase 2  for matching rows read ride id + planned times to keep only rides on the chosen date
//   phase 3  read all displayed columns for the stops of those rides
import { parquetReadObjects, parquetSchema } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import {
  COLUMN, DETAIL_COLUMNS, MS_PER_MINUTE, RIDE_SELECTION_COLUMNS, ROW_RANGE_MERGE_GAP,
  STOP_ID_CENTURY, STOP_ID_PATTERN,
} from './config.js';
import { toWallClock } from './wallClock.js';

const MINUTES_PER_DAY = 24 * 60;
const DATE_PRUNE_MARGIN_DAYS = 1;

/** Splits user input like "ICE 1507", "ice1507" or "1507" into type and number. */
export function parseTrainInput(input) {
  const match = /^\s*([A-Za-zÄÖÜäöü]*)\s*0*(\d+)\s*$/.exec(input ?? '');
  if (!match) return null;
  return { trainType: match[1].toUpperCase() || null, trainNumber: match[2] };
}

/**
 * Identifies one run (one train on one day): trip id + start date from the stop id.
 * Falls back to train_line_ride_id if the stop id has an unexpected format.
 */
export function runIdentity(row) {
  const match = STOP_ID_PATTERN.exec(String(row[COLUMN.stopId] ?? ''));
  if (!match) return { runKey: String(row[COLUMN.rideId]), startDate: null };
  const [, tripId, year, month, day] = match;
  const startDate = `${STOP_ID_CENTURY}${year}-${month}-${day}`;
  return { runKey: `${tripId}@${startDate}`, startDate };
}

const normaliseNumber = (value) => String(value ?? '').replace(/^0+(?=\d)/, '');

function columnIndexByName(metadata) {
  const names = metadata.row_groups[0]?.columns.map((chunk) => chunk.meta_data?.path_in_schema?.join('.')) ?? [];
  return new Map(names.map((name, index) => [name, index]));
}

function columnIsUtcAdjusted(metadata) {
  const result = {};
  for (const child of parquetSchema(metadata).children) {
    const { name, logical_type: logicalType, converted_type: convertedType } = child.element;
    result[name] = logicalType?.type === 'TIMESTAMP'
      ? Boolean(logicalType.isAdjustedToUTC)
      : convertedType === 'TIMESTAMP_MILLIS' || convertedType === 'TIMESTAMP_MICROS';
  }
  return result;
}

function statsOf(rowGroup, columnIndex) {
  if (columnIndex === undefined) return null;
  return rowGroup.columns[columnIndex]?.meta_data?.statistics ?? null;
}

/** True if the statistics prove that the train number cannot occur in this row group. */
function trainNumberOutside(stats, trainNumber) {
  if (!stats || stats.min_value === undefined || stats.max_value === undefined) return false;
  const { min_value: min, max_value: max } = stats;
  if (typeof min === 'string') return trainNumber < min || trainNumber > max;
  const numeric = typeof min === 'bigint' ? BigInt(trainNumber) : Number(trainNumber);
  return numeric < min || numeric > max;
}

/** True if planned-time statistics prove the row group lies outside the chosen date (± margin). */
function dateOutside(statsList, isUtcAdjusted, dayStartMinutes) {
  const marginMinutes = DATE_PRUNE_MARGIN_DAYS * MINUTES_PER_DAY;
  const windowStart = dayStartMinutes - marginMinutes;
  const windowEnd = dayStartMinutes + MINUTES_PER_DAY + marginMinutes;
  let lowest = Infinity;
  let highest = -Infinity;
  for (const stats of statsList) {
    const min = toWallClock(stats?.min_value, isUtcAdjusted);
    const max = toWallClock(stats?.max_value, isUtcAdjusted);
    if (!min || !max) return false; // missing statistics: cannot prune
    lowest = Math.min(lowest, min.minutes);
    highest = Math.max(highest, max.minutes);
  }
  return highest < windowStart || lowest > windowEnd;
}

/** Merges sorted row indices into [start, end) ranges. */
export function toRowRanges(sortedIndices, mergeGap = ROW_RANGE_MERGE_GAP) {
  const ranges = [];
  for (const index of sortedIndices) {
    const last = ranges[ranges.length - 1];
    if (last && index - last[1] <= mergeGap) last[1] = index + 1;
    else ranges.push([index, index + 1]);
  }
  return ranges;
}

/** Reads the given columns for exactly the given row indices (sorted ascending). */
async function readRows(file, metadata, columns, sortedIndices) {
  const wanted = new Set(sortedIndices);
  const rows = new Map();
  for (const [rowStart, rowEnd] of toRowRanges(sortedIndices)) {
    const chunk = await parquetReadObjects({ file, metadata, columns, rowStart, rowEnd, compressors });
    chunk.forEach((row, offset) => {
      const index = rowStart + offset;
      if (wanted.has(index)) rows.set(index, row);
    });
  }
  return rows;
}

/**
 * @param {{file: object, metadata: object}} source
 * @param {{trainNumber: string, isoDate: string}} query
 * @param {(phase: string) => void} onPhase
 */
export async function findTrainRuns({ file, metadata }, { trainNumber, isoDate }, onPhase = () => {}) {
  const wantedNumber = normaliseNumber(trainNumber);
  const columnIndex = columnIndexByName(metadata);
  const utcAdjusted = columnIsUtcAdjusted(metadata);
  const plannedColumns = [COLUMN.arrivalPlanned, COLUMN.departurePlanned];
  const dayStartMinutes = Date.parse(`${isoDate}T00:00:00Z`) / MS_PER_MINUTE;

  // Phase 1: locate rows with the train number
  const candidates = [];
  let groupStart = 0;
  for (const rowGroup of metadata.row_groups) {
    const groupRows = Number(rowGroup.num_rows);
    const skipByNumber = trainNumberOutside(statsOf(rowGroup, columnIndex.get(COLUMN.trainNumber)), wantedNumber);
    const skipByDate = dateOutside(
      plannedColumns.map((name) => statsOf(rowGroup, columnIndex.get(name))),
      utcAdjusted[COLUMN.arrivalPlanned], dayStartMinutes);
    if (!skipByNumber && !skipByDate) candidates.push([groupStart, groupStart + groupRows]);
    groupStart += groupRows;
  }

  const matchingIndices = [];
  for (const [position, [rowStart, rowEnd]] of candidates.entries()) {
    onPhase(`Suche Zugnummer … Abschnitt ${position + 1} von ${candidates.length}`);
    const numbers = await parquetReadObjects({
      file, metadata, columns: [COLUMN.trainNumber], rowStart, rowEnd, compressors,
    });
    numbers.forEach((row, offset) => {
      if (normaliseNumber(row[COLUMN.trainNumber]) === wantedNumber) matchingIndices.push(rowStart + offset);
    });
  }
  const scanInfo = { groupsTotal: metadata.row_groups.length, groupsScanned: candidates.length, matches: matchingIndices.length };
  if (!matchingIndices.length) return { runs: [], scanInfo };

  // Phase 2: keep runs that start on the chosen date or stop on it (e.g. night trains)
  onPhase(`Prüfe Datum für ${matchingIndices.length} Treffer …`);
  const selectionRows = await readRows(file, metadata, RIDE_SELECTION_COLUMNS, matchingIndices);
  const runsOnDate = new Set();
  for (const row of selectionRows.values()) {
    const { runKey, startDate } = runIdentity(row);
    const stopDates = plannedColumns
      .map((name) => toWallClock(row[name], utcAdjusted[name])?.date)
      .filter(Boolean);
    if (startDate === isoDate || stopDates.includes(isoDate)) runsOnDate.add(runKey);
  }
  const runIndices = [...selectionRows.entries()]
    .filter(([, row]) => runsOnDate.has(runIdentity(row).runKey))
    .map(([index]) => index);
  if (!runIndices.length) return { runs: [], scanInfo };

  // Phase 3: full stop details
  onPhase('Lade Zuglauf …');
  const detailRows = await readRows(file, metadata, DETAIL_COLUMNS, runIndices);
  return { runs: buildRuns([...detailRows.values()], utcAdjusted), scanInfo };
}

function delayMinutes(planned, changed) {
  return planned && changed ? changed.minutes - planned.minutes : null;
}

/** Groups stop rows into runs and computes per-stop delays. */
export function buildRuns(rows, utcAdjusted) {
  const byRun = new Map();
  for (const row of rows) {
    const { runKey, startDate } = runIdentity(row);
    if (!byRun.has(runKey)) byRun.set(runKey, { startDate, rows: [] });
    byRun.get(runKey).rows.push(row);
  }
  return [...byRun.entries()].map(([runKey, { startDate, rows: rideRows }]) => {
    const stops = rideRows
      .sort((a, b) => Number(a[COLUMN.stopIndex]) - Number(b[COLUMN.stopIndex]))
      .map((row) => {
        const arrivalPlanned = toWallClock(row[COLUMN.arrivalPlanned], utcAdjusted[COLUMN.arrivalPlanned]);
        const arrivalChanged = toWallClock(row[COLUMN.arrivalChanged], utcAdjusted[COLUMN.arrivalChanged]);
        const departurePlanned = toWallClock(row[COLUMN.departurePlanned], utcAdjusted[COLUMN.departurePlanned]);
        const departureChanged = toWallClock(row[COLUMN.departureChanged], utcAdjusted[COLUMN.departureChanged]);
        return {
          station: row[COLUMN.stationName],
          eva: row[COLUMN.eva],
          arrivalPlanned, arrivalChanged, departurePlanned, departureChanged,
          arrivalDelay: delayMinutes(arrivalPlanned, arrivalChanged),
          departureDelay: delayMinutes(departurePlanned, departureChanged),
          reportedDelay: row[COLUMN.delayMinutes] ?? null,
          arrivalCanceled: Boolean(row[COLUMN.arrivalCanceled]),
          departureCanceled: Boolean(row[COLUMN.departureCanceled]),
        };
      });
    const first = rideRows[0];
    return {
      runKey,
      startDate,
      trainType: first[COLUMN.trainType] ?? '',
      trainNumber: normaliseNumber(first[COLUMN.trainNumber]),
      lineNumber: first[COLUMN.lineNumber] ?? null,
      finalDestination: first[COLUMN.finalDestination] ?? null,
      stops,
    };
  }).sort((a, b) => (a.stops[0]?.departurePlanned?.minutes ?? 0) - (b.stops[0]?.departurePlanned?.minutes ?? 0));
}

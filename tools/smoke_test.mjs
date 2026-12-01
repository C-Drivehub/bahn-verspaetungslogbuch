// Smoke test against the real day files (run in CI after building them). Logs only, never fails the build:
// - duplicate stop_index within a run (would mean the run grouping is wrong)
// - one example train run with timing
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parquetMetadata } from 'hyparquet';
import { bufferSource } from '../src/dayData.js';
import { DAY_COLUMN } from '../src/config.js';
import { findTrainRuns, readColumns } from '../src/trainRunQuery.js';

const DATA_DIR = process.argv[2] ?? 'dist/data';
const EXAMPLE_TRAIN = process.argv[3] ?? '701';
const EXAMPLE_DATE = process.argv[4]; // optional YYYY-MM-DD, default: middle of the data range

const index = JSON.parse(await readFile(join(DATA_DIR, 'index.json'), 'utf8'));
const loader = {
  async loadDay(isoDate) {
    try {
      const buffer = (await readFile(join(DATA_DIR, 'days', `${isoDate}.parquet`))).buffer;
      return { file: bufferSource(buffer), metadata: parquetMetadata(buffer) };
    } catch { return null; }
  },
};

const sampleDate = index.days[Math.floor(index.days.length / 2)].date;
const day = await loader.loadDay(sampleDate);
const started = performance.now();
const columns = await readColumns(day, [DAY_COLUMN.runId, DAY_COLUMN.stopIndex]);
const seen = new Set();
let duplicates = 0;
for (let row = 0; row < columns[DAY_COLUMN.runId].length; row++) {
  const key = `${columns[DAY_COLUMN.runId][row]}:${columns[DAY_COLUMN.stopIndex][row]}`;
  if (seen.has(key)) duplicates++;
  seen.add(key);
}
console.log(`[smoke] ${sampleDate}: ${columns[DAY_COLUMN.runId].length} stops, `
  + `${new Set(columns[DAY_COLUMN.runId]).size} runs, duplicate (run, stop_index): ${duplicates}, `
  + `read in ${(performance.now() - started).toFixed(0)} ms`);

const queryStart = performance.now();
const exampleDate = EXAMPLE_DATE ?? sampleDate;
const { runs } = await findTrainRuns(loader, { trainNumber: EXAMPLE_TRAIN, isoDate: exampleDate });
console.log(`[smoke] train ${EXAMPLE_TRAIN} on ${exampleDate}: ${runs.length} run(s) in ${(performance.now() - queryStart).toFixed(0)} ms`);
for (const run of runs) {
  console.log(`[smoke]  ${run.trainType} ${run.trainNumber} start ${run.startDate}, ${run.stops.length} stops, `
    + `stations unique: ${new Set(run.stops.map((s) => s.station)).size === run.stops.length}`);
  for (const stop of run.stops) {
    console.log(`[smoke]    ${stop.stopIndex} ${stop.station} an ${stop.arrivalPlanned?.time ?? '-'}/${stop.arrivalChanged?.time ?? '-'} `
      + `ab ${stop.departurePlanned?.time ?? '-'}/${stop.departureChanged?.time ?? '-'}`);
  }
}

// Builds day files from the mock month (tools/build_day_files.py) and runs the query against them.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyFileSync, mkdirSync } from 'node:fs';
import { parquetMetadata } from 'hyparquet';
import { bufferSource } from '../src/dayData.js';
import { findTrainRuns, parseTrainInput, shiftIsoDate, toClock } from '../src/trainRunQuery.js';

let dataDir;
let bytesLoaded = 0;

function diskLoader(dir) {
  return {
    async loadDay(isoDate, onBytes = () => {}) {
      try {
        const buffer = (await readFile(join(dir, 'days', `${isoDate}.parquet`))).buffer;
        onBytes(buffer.byteLength);
        return { file: bufferSource(buffer), metadata: parquetMetadata(buffer) };
      } catch { return null; }
    },
  };
}

before(async () => {
  const work = await mkdtemp(join(tmpdir(), 'dayfiles-'));
  mkdirSync(join(work, 'src'));
  const month = join(work, 'src', 'data-2026-10.parquet');
  copyFileSync('test/mock-timestamps.parquet', month);
  dataDir = join(work, 'out');
  execFileSync('python3', ['tools/build_day_files.py', '--source', month, '--out', dataDir], { stdio: 'inherit' });
});

test('parseTrainInput', () => {
  assert.deepEqual(parseTrainInput('ICE 1507'), { trainType: 'ICE', trainNumber: '1507' });
  assert.deepEqual(parseTrainInput(' ice1507 '), { trainType: 'ICE', trainNumber: '1507' });
  assert.deepEqual(parseTrainInput('01507'), { trainType: null, trainNumber: '1507' });
  assert.equal(parseTrainInput('abc'), null);
});

test('toClock and shiftIsoDate', () => {
  assert.deepEqual(toClock(1500, '2026-10-31'), { date: '2026-11-01', time: '01:00', minutes: 1500 });
  assert.equal(shiftIsoDate('2026-10-01', -1), '2026-09-30');
  assert.equal(toClock(null, '2026-10-01'), null);
});

test('index.json lists all days', async () => {
  const index = JSON.parse(await readFile(join(dataDir, 'index.json'), 'utf8'));
  assert.equal(index.days.length, 31);
  assert.equal(index.days[0].date, '2026-10-01');
  assert.equal(index.formatVersion, 1);
});

test('delayed run on 14.10.', async () => {
  const { runs, dateAvailable } = await findTrainRuns(diskLoader(dataDir), { trainNumber: '1507', isoDate: '2026-10-14' },
    undefined, (n) => { bytesLoaded += n; });
  assert.equal(dateAvailable, true);
  assert.equal(runs.length, 1);
  const { stops } = runs[0];
  assert.equal(stops.length, 6);
  assert.equal(new Set(stops.map((s) => s.station)).size, 6, 'no stop twice');
  assert.equal(stops[0].station, 'Leipzig Hbf');
  assert.equal(stops[0].departurePlanned.time, '12:02');
  assert.equal(stops[5].arrivalDelay, 70);
  assert.equal(stops[5].arrivalChanged.time, '16:55');
  assert.equal(runs[0].trainType, 'ICE');
  assert.equal(runs[0].startDate, '2026-10-14');
  console.log('bytes loaded for one day:', bytesLoaded);
});

test('canceled final stop on 20.10.', async () => {
  const { runs } = await findTrainRuns(diskLoader(dataDir), { trainNumber: '1507', isoDate: '2026-10-20' });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].stops[5].arrivalCanceled, true);
});

test('unknown train and unknown date', async () => {
  const loader = diskLoader(dataDir);
  assert.equal((await findTrainRuns(loader, { trainNumber: '99999', isoDate: '2026-10-14' })).runs.length, 0);
  assert.equal((await findTrainRuns(loader, { trainNumber: '1507', isoDate: '2027-01-01' })).dateAvailable, false);
});

test('night train: run from previous evening shown for next day', async () => {
  const { runs } = await findTrainRuns(diskLoader(dataDir), { trainNumber: '470', isoDate: '2026-10-15' });
  assert.deepEqual(runs.map((run) => run.startDate), ['2026-10-14', '2026-10-15']);
  const last = runs[0].stops.at(-1);
  assert.equal(last.arrivalPlanned.date, '2026-10-15');
  assert.equal(last.arrivalPlanned.time, '02:45');
  assert.equal(last.arrivalDelay, 15);
});

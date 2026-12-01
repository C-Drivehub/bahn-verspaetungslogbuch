// Runs the query module against the mock parquet files (node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asyncBufferFromFile, parquetMetadataAsync, cachedAsyncBuffer } from 'hyparquet';
import { findTrainRuns, parseTrainInput, runIdentity, toRowRanges } from '../src/trainRunQuery.js';
import { withByteCounter } from '../src/parquetSource.js';

const MOCK_FILES = ['test/mock-timestamps.parquet', 'test/mock-strings.parquet'];

async function open(path) {
  let bytes = 0;
  const raw = await asyncBufferFromFile(path);
  const file = cachedAsyncBuffer(withByteCounter(raw, (n) => { bytes += n; }));
  const metadata = await parquetMetadataAsync(file);
  return { source: { file, metadata }, bytesRead: () => bytes, size: raw.byteLength };
}

test('parseTrainInput', () => {
  assert.deepEqual(parseTrainInput('ICE 1507'), { trainType: 'ICE', trainNumber: '1507' });
  assert.deepEqual(parseTrainInput(' ice1507 '), { trainType: 'ICE', trainNumber: '1507' });
  assert.deepEqual(parseTrainInput('01507'), { trainType: null, trainNumber: '1507' });
  assert.equal(parseTrainInput('abc'), null);
});

test('runIdentity uses trip id + start date', () => {
  assert.deepEqual(runIdentity({ id: '-7089612252540881345-2610011205-3', train_line_ride_id: '-7089612252540881345' }),
    { runKey: '-7089612252540881345@2026-10-01', startDate: '2026-10-01' });
  assert.equal(runIdentity({ id: 'odd', train_line_ride_id: 'x' }).runKey, 'x');
});

test('toRowRanges merges close indices', () => {
  assert.deepEqual(toRowRanges([1, 2, 5, 10_000], 10), [[1, 6], [10_000, 10_001]]);
});

for (const path of MOCK_FILES) {
  test(`delayed run on 14.10. (${path})`, async () => {
    const { source, bytesRead, size } = await open(path);
    const { runs, scanInfo } = await findTrainRuns(source, { trainNumber: '1507', isoDate: '2026-10-14' });
    assert.equal(runs.length, 1);
    const stops = runs[0].stops;
    assert.equal(stops.length, 6);
    assert.equal(stops[0].station, 'Leipzig Hbf');
    assert.equal(stops[0].departurePlanned.time, '12:02');
    assert.equal(stops[5].arrivalDelay, 70);
    assert.equal(stops[5].arrivalChanged.time, '16:55');
    assert.equal(runs[0].trainType, 'ICE');
    assert.equal(runs[0].startDate, '2026-10-14');
    assert.equal(new Set(stops.map((stop) => stop.station)).size, stops.length, 'no stop twice');
    console.log(path, 'scanned', scanInfo, 'read', bytesRead(), 'of', size);
  });

  test(`canceled final stop on 20.10. (${path})`, async () => {
    const { source } = await open(path);
    const { runs } = await findTrainRuns(source, { trainNumber: '1507', isoDate: '2026-10-20' });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].stops[5].arrivalCanceled, true);
  });

  test(`unknown train (${path})`, async () => {
    const { source } = await open(path);
    const { runs } = await findTrainRuns(source, { trainNumber: '99999', isoDate: '2026-10-14' });
    assert.equal(runs.length, 0);
  });
}

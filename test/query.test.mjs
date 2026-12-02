// End-to-end tests on data built by the real pipeline from mock sources (test/build_test_data.py):
// October 2026 from a mock monthly file, 1-5 November 2026 from mock raw IRIS XML.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiskStore } from './diskStore.mjs';
import { findTrainRuns, parseTrainInput, trainBucket } from '../src/trainRunQuery.js';
import { shiftIsoDate, toClock, clockText, parseTimeOfDay } from '../src/clock.js';
import { corridorTiles, loadNetwork } from '../src/network.js';
import { MODE_PLAN, searchJourneys, withinFastest } from '../src/router.js';
import { searchConnections } from '../src/connectionSearch.js';
import { claimRows, formatIban, isValidBahncard, isValidIban } from '../src/claim.js';
import { addEntry, daysLeft, deadlineOf, entryFromCheck, exportLogbook, importLogbook, isClaimable, summary } from '../src/logbook.js';
import { DEFAULT_SETTINGS, normaliseSettings, planTransferFn } from '../src/settings.js';
import { BREAK_REASON, checkJourney } from '../src/realityCheck.js';
import { suggestStations } from '../src/stationSearch.js';

let store;
const counter = { bytes: 0 };

before(() => {
  const dir = join(mkdtempSync(join(tmpdir(), 'bvl-')), 'data');
  execFileSync('python3', ['test/build_test_data.py', dir], { stdio: 'inherit' });
  store = createDiskStore(dir, counter);
});

const groupByName = async (name) => (await store.loadStations()).groups.find((g) => g.name === name);

async function search(from, to, isoDate, time) {
  const origin = await groupByName(from);
  const destination = await groupByName(to);
  const minuteOfDay = parseTimeOfDay(time);
  const net = await loadNetwork(store, { isoDate, minuteOfDay, origin, destination });
  const journeys = searchJourneys(net, MODE_PLAN, new Map([[origin.index, minuteOfDay]]), new Set([destination.index]),
    { transfer: planTransferFn(normaliseSettings()) });
  return { net, journeys, destinations: new Set([destination.index]) };
}

test('helpers', () => {
  assert.deepEqual(parseTrainInput('ICE 1507'), { trainType: 'ICE', trainNumber: '1507' });
  assert.equal(parseTrainInput('abc'), null);
  assert.equal(trainBucket('01507', 64), 1507 % 64);
  assert.deepEqual(toClock(1500, '2026-10-31'), { date: '2026-11-01', time: '01:00', minutes: 1500 });
  assert.equal(clockText(toClock(1500, '2026-10-31'), '2026-10-31'), '01:00 (+1)');
  assert.equal(shiftIsoDate('2026-10-01', -1), '2026-09-30');
  assert.equal(parseTimeOfDay('7:05'), 425);
});

test('index covers monthly and raw days', async () => {
  const index = await store.loadIndex();
  assert.ok(index.days.includes('2026-10-14'));
  assert.ok(index.days.includes('2026-11-03'));
  assert.equal(index.formatVersion, 3);
});

test('train run from monthly data (14.10., +70 min)', async () => {
  const { runs } = await findTrainRuns(store, { trainNumber: '1507', isoDate: '2026-10-14' });
  assert.equal(runs.length, 1);
  const { stops } = runs[0];
  assert.equal(stops.length, 6);
  assert.equal(new Set(stops.map((s) => s.station)).size, 6);
  assert.equal(stops[0].departurePlanned.time, '12:02');
  assert.equal(stops[5].arrivalDelay, 70);
});

test('train run from raw data (03.11. +30 min, 04.11. canceled at München)', async () => {
  const third = (await findTrainRuns(store, { trainNumber: '1507', isoDate: '2026-11-03' })).runs[0];
  assert.equal(third.stops.at(-1).arrivalDelay, 30);
  const fourth = (await findTrainRuns(store, { trainNumber: '1507', isoDate: '2026-11-04' })).runs[0];
  assert.equal(fourth.stops.at(-1).arrivalCanceled, true);
});

test('night train from previous day', async () => {
  const { runs } = await findTrainRuns(store, { trainNumber: '470', isoDate: '2026-10-15' });
  assert.deepEqual(runs.map((run) => run.startDate), ['2026-10-14', '2026-10-15']);
});

test('station suggestions', async () => {
  const { groups } = await store.loadStations();
  assert.equal(suggestStations(groups, 'münch')[0].name, 'München Hbf');
  assert.equal(suggestStations(groups, 'halle')[0].name, 'Halle (Saale) Hbf');
});

test('corridor contains start and destination tiles', async () => {
  const index = await store.loadIndex();
  const tiles = corridorTiles(index, await groupByName('Chemnitz Hbf'), await groupByName('München Hbf'));
  assert.ok(tiles.includes((await groupByName('Chemnitz Hbf')).tile));
});

test('planned journey Chemnitz → München with transfer; missed connection on 14.10.', async () => {
  counter.bytes = 0;
  const { net, journeys, destinations } = await search('Chemnitz Hbf', 'München Hbf', '2026-10-14', '11:00');
  assert.ok(journeys.length >= 1);
  const first = journeys[0];
  assert.equal(first.legs.length, 2);
  assert.equal(net.runs[first.legs[0].run].trainNumber, '4000');
  assert.equal(first.arrival, 15 * 60 + 45);
  const result = checkJourney(net, first, destinations);
  assert.equal(result.breakPoint.reason, BREAK_REASON.missedConnection);
  assert.equal(net.groups[result.breakPoint.group].name, 'Leipzig Hbf');
  assert.ok(result.continuations.length >= 1);
  assert.ok(result.delay >= 60, `delay ${result.delay}`);
  console.log('routing bytes loaded:', counter.bytes, 'delay', result.delay, 'continuations', result.continuations.length);
});

test('same journey on 15.10. runs on time', async () => {
  const { net, journeys, destinations } = await search('Chemnitz Hbf', 'München Hbf', '2026-10-15', '11:00');
  const result = checkJourney(net, journeys[0], destinations);
  assert.equal(result.breakPoint, null);
  assert.ok(result.delay <= 9);
});

test('raw data: delay without break (03.11.) and train ending early (04.11.)', async () => {
  const third = await search('Leipzig Hbf', 'München Hbf', '2026-11-03', '12:00');
  const r3 = checkJourney(third.net, third.journeys[0], third.destinations);
  assert.equal(r3.breakPoint, null);
  assert.equal(r3.delay, 30);
  const fourth = await search('Leipzig Hbf', 'München Hbf', '2026-11-04', '12:00');
  const r4 = checkJourney(fourth.net, fourth.journeys[0], fourth.destinations);
  assert.equal(r4.breakPoint.reason, BREAK_REASON.endedEarly);
  assert.equal(fourth.net.groups[r4.breakPoint.group].name, 'Nürnberg Hbf');
  assert.equal(r4.actualArrival, null);
});

test('settings: defaults, clamping, transfer by station category', () => {
  const settings = normaliseSettings({ planTransfer: { large: '9', medium: -3 }, actualTransfer: 999 });
  assert.equal(settings.planTransfer.large, 9);
  assert.equal(settings.planTransfer.medium, DEFAULT_SETTINGS.planTransfer.medium);
  assert.equal(settings.actualTransfer, 30);
  const transfer = planTransferFn(settings);
  assert.equal(transfer({ category: 1 }), 9);
  assert.equal(transfer({ category: 6 }), DEFAULT_SETTINGS.planTransfer.other);
});

test('withinFastest keeps journeys up to X minutes longer than the fastest', () => {
  const journeys = [{ departure: 0, arrival: 100 }, { departure: 10, arrival: 170 }, { departure: 20, arrival: 190 }];
  assert.deepEqual(withinFastest(journeys, 60).map((j) => j.departure), [0, 10]);
});

test('searchConnections: tight planned transfer is offered, its miss detected', async () => {
  const origin = await groupByName('Chemnitz Hbf');
  const destination = await groupByName('München Hbf');
  const net = await loadNetwork(store, { isoDate: '2026-10-14', minuteOfDay: 660, origin, destination });
  const checks = searchConnections(net, { origin, destination, minuteOfDay: 660, settings: normaliseSettings() });
  assert.ok(checks.length >= 1);
  assert.equal(checks[0].journey.arrival, 15 * 60 + 45);
  assert.ok(checks[0].breakPoint);
});

test('claim copy aid: IBAN check and rows', async () => {
  assert.equal(isValidIban('DE89 3704 0044 0532 0130 00'), true);
  assert.equal(isValidIban('DE89 3704 0044 0532 0130 01'), false);
  assert.equal(formatIban('de89370400440532013000'), 'DE89 3704 0044 0532 0130 00');
  assert.equal(isValidBahncard('7081 4110 1234 5678'), true);
  const origin = await groupByName('Chemnitz Hbf');
  const destination = await groupByName('München Hbf');
  const net = await loadNetwork(store, { isoDate: '2026-10-14', minuteOfDay: 660, origin, destination });
  const [check] = searchConnections(net, { origin, destination, minuteOfDay: 660, settings: normaliseSettings() });
  const rows = Object.fromEntries(claimRows(net, check, { isoDate: '2026-10-14',
    profile: { firstName: 'Max', lastName: 'Muster', birthDate: '1986-01-02', bahncardNumber: '7081 4110 1234 5678', iban: 'DE89370400440532013000' } })
    .map((row) => [row.label, row.value]));
  assert.equal(rows['Reisedatum'], '14.10.2026');
  assert.equal(rows['Geplante Ankunft'], '15:45');
  assert.equal(rows['Geburtsdatum'], '02.01.1986');
  assert.equal(rows['Kontoinhaber'], 'Max Muster');
  assert.match(rows['Ereignis'], /Anschluss in Leipzig Hbf verpasst/);
  assert.ok(Number.parseInt(rows['Verspätung am Ziel'], 10) >= 60);
});

test('logbook: snapshot, duplicates, deadline, export/import', async () => {
  const origin = await groupByName('Chemnitz Hbf');
  const destination = await groupByName('München Hbf');
  const net = await loadNetwork(store, { isoDate: '2026-10-14', minuteOfDay: 660, origin, destination });
  const [check] = searchConnections(net, { origin, destination, minuteOfDay: 660, settings: normaliseSettings() });
  const entry = entryFromCheck(net, check, '2026-10-14');
  assert.equal(entry.from, 'Chemnitz Hbf');
  assert.equal(entry.plannedDeparture, '11:02');
  assert.ok(isClaimable(entry));
  assert.ok(!entry.rows.some((row) => row.label === 'IBAN'), 'no personal data in the snapshot');
  let { entries, added } = addEntry([], entry);
  assert.equal(added, true);
  ({ entries, added } = addEntry(entries, entryFromCheck(net, check, '2026-10-14')));
  assert.equal(added, false);
  assert.equal(deadlineOf('2026-10-14'), '2027-01-14');
  assert.equal(deadlineOf('2026-11-30'), '2027-02-28');
  assert.equal(daysLeft('2026-10-14', '2027-01-04'), 10);
  assert.deepEqual(summary(entries, '2027-01-04'), { total: 1, open: 1, claimable: 1, urgent: 1 });
  const imported = importLogbook([], exportLogbook(entries));
  assert.equal(imported.added, 1);
  assert.throws(() => importLogbook([], '{"format":"other"}'));
});

// Loads index.json, stations.json and parquet data files (whole small files) with progress,
// keeps them in memory and in Cache Storage (per data version), so each file is downloaded once.
import { parquetMetadata } from 'hyparquet';
import {
  DATA_BASE_URL, DATA_CACHE_NAME, DATA_VERSION_PARAM, INDEX_FILE, STATIONS_FILE, SUPPORTED_FORMAT_VERSION,
} from './config.js';

/** Wraps an ArrayBuffer as hyparquet AsyncBuffer. */
export function bufferSource(arrayBuffer) {
  return { byteLength: arrayBuffer.byteLength, slice: (start, end) => arrayBuffer.slice(start, end) };
}

export const parquetFromBuffer = (buffer) => ({ file: bufferSource(buffer), metadata: parquetMetadata(buffer) });

/** Turns the compact stations.json into objects. */
export function expandStations(raw) {
  const groupIndex = Object.fromEntries(raw.groupColumns.map((name, index) => [name, index]));
  const stationIndex = Object.fromEntries(raw.stationColumns.map((name, index) => [name, index]));
  const groups = raw.groups.map((row, index) => ({
    index,
    name: row[groupIndex.name],
    lat: row[groupIndex.lat],
    lon: row[groupIndex.lon],
    minTransfer: row[groupIndex.minTransfer],
    tile: row[groupIndex.tile],
    weight: row[groupIndex.weight] ?? 0,
    category: groupIndex.category === undefined ? null : row[groupIndex.category],
    aliases: [],
  }));
  const stations = raw.stations.map((row) => ({
    eva: row[stationIndex.eva], name: row[stationIndex.name], group: row[stationIndex.group],
  }));
  for (const station of stations) {
    const group = groups[station.group];
    if (station.name && station.name !== group.name && !group.aliases.includes(station.name)) group.aliases.push(station.name);
  }
  return { groups, stations };
}

async function readWithProgress(response, onBytes) {
  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    onBytes(buffer.byteLength);
    return buffer;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    onBytes(value.byteLength);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  return joined.buffer;
}

async function openDataCache() {
  try { return await caches.open(DATA_CACHE_NAME); } catch { return null; }
}

async function pruneOldVersions(version) {
  const cache = await openDataCache();
  if (!cache) return;
  for (const request of await cache.keys()) {
    if (new URL(request.url).searchParams.get(DATA_VERSION_PARAM) !== version) await cache.delete(request);
  }
}

/** Browser data store (fetch + Cache Storage). The test suite uses a disk store with the same interface. */
export function createBrowserStore() {
  const baseUrl = new URL(DATA_BASE_URL, location.href);
  let indexPromise = null;
  let stationsPromise = null;
  const files = new Map();

  async function loadIndex() {
    indexPromise ??= fetch(new URL(INDEX_FILE, baseUrl), { cache: 'no-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`Datenverzeichnis nicht gefunden (${response.status})`);
        return response.json();
      })
      .then((index) => {
        if (index.formatVersion !== SUPPORTED_FORMAT_VERSION) throw new Error('Datenformat passt nicht zur App-Version – bitte neu laden');
        pruneOldVersions(index.version);
        return index;
      })
      .catch((error) => { indexPromise = null; throw error; });
    return indexPromise;
  }

  async function fetchVersioned(relativePath, onBytes) {
    const index = await loadIndex();
    const url = new URL(relativePath, baseUrl);
    url.searchParams.set(DATA_VERSION_PARAM, index.version);
    const cache = await openDataCache();
    const cached = await cache?.match(url.href);
    if (cached) return cached.arrayBuffer();
    const response = await fetch(url.href);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`${relativePath} nicht verfügbar (${response.status})`);
    const buffer = await readWithProgress(response, onBytes);
    cache?.put(url.href, new Response(buffer.slice(0))).catch(() => {});
    return buffer;
  }

  return {
    loadIndex,
    async loadStations(onBytes = () => {}) {
      stationsPromise ??= fetchVersioned(STATIONS_FILE, onBytes)
        .then((buffer) => expandStations(JSON.parse(new TextDecoder().decode(buffer))))
        .catch((error) => { stationsPromise = null; throw error; });
      return stationsPromise;
    },
    /** @returns {Promise<{file, metadata} | null>} null if the file does not exist (e.g. no runs) */
    async loadParquet(relativePath, onBytes = () => {}) {
      if (!files.has(relativePath)) {
        files.set(relativePath, fetchVersioned(relativePath, onBytes)
          .then((buffer) => (buffer ? parquetFromBuffer(buffer) : null))
          .catch((error) => { files.delete(relativePath); throw error; }));
      }
      return files.get(relativePath);
    },
  };
}

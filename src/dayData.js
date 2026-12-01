// Loads the data index and per-day parquet files (whole file, with progress), keeps them in memory
// and in Cache Storage so a day is downloaded only once per data version.
import { parquetMetadata } from 'hyparquet';
import {
  DATA_BASE_URL, DATA_CACHE_NAME, DATA_VERSION_PARAM, INDEX_FILE, SUPPORTED_FORMAT_VERSION, dayFilePath,
} from './config.js';

/** Wraps an ArrayBuffer as hyparquet AsyncBuffer. */
export function bufferSource(arrayBuffer) {
  return { byteLength: arrayBuffer.byteLength, slice: (start, end) => arrayBuffer.slice(start, end) };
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

/** Removes cached day files of other data versions. */
async function pruneOldVersions(version) {
  const cache = await openDataCache();
  if (!cache) return;
  for (const request of await cache.keys()) {
    if (new URL(request.url).searchParams.get(DATA_VERSION_PARAM) !== version) await cache.delete(request);
  }
}

/** Browser loader: fetches from DATA_BASE_URL. */
export function createBrowserDayLoader() {
  let indexPromise = null;
  const days = new Map();

  async function loadIndex() {
    indexPromise ??= fetch(new URL(INDEX_FILE, new URL(DATA_BASE_URL, location.href)), { cache: 'no-cache' })
      .then((response) => {
        if (!response.ok) throw new Error(`Datenverzeichnis nicht gefunden (${response.status})`);
        return response.json();
      })
      .then((index) => {
        if (index.formatVersion !== SUPPORTED_FORMAT_VERSION) throw new Error('Datenformat passt nicht zur App-Version');
        pruneOldVersions(index.version);
        return index;
      })
      .catch((error) => { indexPromise = null; throw error; });
    return indexPromise;
  }

  async function fetchDay(isoDate, onBytes) {
    const index = await loadIndex();
    const url = new URL(dayFilePath(isoDate), new URL(DATA_BASE_URL, location.href));
    url.searchParams.set(DATA_VERSION_PARAM, index.version);
    const cache = await openDataCache();
    const cached = await cache?.match(url.href);
    if (cached) return cached.arrayBuffer();
    const response = await fetch(url.href);
    if (!response.ok) throw new Error(`Tagesdatei ${isoDate} nicht verfügbar (${response.status})`);
    const buffer = await readWithProgress(response, onBytes);
    cache?.put(url.href, new Response(buffer.slice(0))).catch(() => {});
    return buffer;
  }

  return {
    loadIndex,
    /** @returns {Promise<{file, metadata} | null>} null if the day is not in the data set */
    async loadDay(isoDate, onBytes = () => {}) {
      const index = await loadIndex();
      if (!index.days.some((day) => day.date === isoDate)) return null;
      if (!days.has(isoDate)) {
        days.set(isoDate, fetchDay(isoDate, onBytes).then((buffer) => {
          const file = bufferSource(buffer);
          return { file, metadata: parquetMetadata(buffer) };
        }).catch((error) => { days.delete(isoDate); throw error; }));
      }
      return days.get(isoDate);
    },
  };
}

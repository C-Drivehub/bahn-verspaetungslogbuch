// Data store reading the pipeline output from disk (same interface as createBrowserStore).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expandStations, parquetFromBuffer } from '../src/dataStore.js';

export function createDiskStore(dir, counter = { bytes: 0 }) {
  let stations = null;
  return {
    async loadIndex() { return JSON.parse(await readFile(join(dir, 'index.json'), 'utf8')); },
    async loadStations() {
      stations ??= expandStations(JSON.parse(await readFile(join(dir, 'stations.json'), 'utf8')));
      return stations;
    },
    async loadParquet(path, onBytes = () => {}) {
      try {
        const buffer = (await readFile(join(dir, path))).buffer;
        counter.bytes += buffer.byteLength;
        onBytes(buffer.byteLength);
        return parquetFromBuffer(buffer);
      } catch { return null; }
    },
  };
}

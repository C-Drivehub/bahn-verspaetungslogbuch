// Opens a remote parquet file via HTTP range requests and counts the downloaded bytes.
import { asyncBufferFromUrl, byteLengthFromUrl, cachedAsyncBuffer, parquetMetadataAsync } from 'hyparquet';
import { MONTH_LISTING_URL, monthFileName, monthFileUrl } from './config.js';

/**
 * Looks up the file size through the Hugging Face API (avoids a HEAD request
 * across the CDN redirect); falls back to a HEAD request.
 */
async function resolveByteLength(month) {
  try {
    const response = await fetch(MONTH_LISTING_URL);
    if (response.ok) {
      const entries = await response.json();
      const entry = entries.find((item) => item.path.endsWith(monthFileName(month)));
      if (entry?.size) return entry.size;
    }
  } catch {
    // fall through to HEAD request
  }
  return byteLengthFromUrl(monthFileUrl(month));
}

/** Wraps an AsyncBuffer so every requested byte range is counted. */
export function withByteCounter(asyncBuffer, onBytes) {
  return {
    byteLength: asyncBuffer.byteLength,
    async slice(start, end) {
      const chunk = await asyncBuffer.slice(start, end);
      onBytes(chunk.byteLength);
      return chunk;
    },
  };
}

/**
 * @param {string} month YYYY-MM
 * @param {(bytes: number) => void} onBytes progress callback
 */
export async function openMonthFile(month, onBytes) {
  const byteLength = await resolveByteLength(month);
  const remote = await asyncBufferFromUrl({ url: monthFileUrl(month), byteLength });
  const file = cachedAsyncBuffer(withByteCounter(remote, onBytes));
  const metadata = await parquetMetadataAsync(file);
  return { file, metadata };
}

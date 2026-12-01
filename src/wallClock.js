// Normalises the different timestamp encodings a parquet file may use into
// local wall-clock values for Europe/Berlin: { date: 'YYYY-MM-DD', minutes: <minutes since 1970 local> }.
import { MS_PER_MINUTE, TIME_ZONE } from './config.js';

const NAIVE_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;

const berlinParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function fromComponents(year, month, day, hour, minute) {
  const utcMs = Date.UTC(year, month - 1, day, hour, minute);
  return {
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    minutes: Math.round(utcMs / MS_PER_MINUTE),
  };
}

/**
 * @param {unknown} value Date, ISO string or epoch number from the parquet file
 * @param {boolean} isUtcAdjusted true if the column stores real instants (convert to Berlin time),
 *   false if it stores naive local times (wall clock kept as is)
 * @returns {{date: string, time: string, minutes: number} | null}
 */
export function toWallClock(value, isUtcAdjusted) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const match = NAIVE_TIMESTAMP_PATTERN.exec(value);
    if (!match) return null;
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(value);
    if (hasZone) return toWallClock(new Date(value), true);
    const [, year, month, day, hour, minute] = match.map(Number);
    return fromComponents(year, month, day, hour, minute);
  }
  const date = value instanceof Date ? value : new Date(Number(value));
  if (Number.isNaN(date.getTime())) return null;
  if (!isUtcAdjusted) {
    return fromComponents(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(),
      date.getUTCHours(), date.getUTCMinutes());
  }
  const parts = Object.fromEntries(berlinParts.formatToParts(date).map((part) => [part.type, part.value]));
  return fromComponents(+parts.year, +parts.month, +parts.day, +parts.hour, +parts.minute);
}

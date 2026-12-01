// Dates and times: data times are minutes after midnight of a reference day (local time).
import { MINUTES_PER_DAY, MINUTES_PER_HOUR, MS_PER_DAY } from './config.js';

export function shiftIsoDate(isoDate, days) {
  return new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

export function daysBetween(fromIsoDate, toIsoDate) {
  return Math.round((Date.parse(`${toIsoDate}T00:00:00Z`) - Date.parse(`${fromIsoDate}T00:00:00Z`)) / MS_PER_DAY);
}

/** "HH:MM" for a minute of the day (any integer, wraps around midnight). */
export function formatMinuteOfDay(minutes) {
  const minuteOfDay = ((minutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = String(Math.floor(minuteOfDay / MINUTES_PER_HOUR)).padStart(2, '0');
  return `${hours}:${String(minuteOfDay % MINUTES_PER_HOUR).padStart(2, '0')}`;
}

/** Minutes after the reference day's midnight → { date, time, minutes }. */
export function toClock(minutesAfterStart, referenceDate) {
  if (minutesAfterStart === null || minutesAfterStart === undefined) return null;
  const minutes = Number(minutesAfterStart);
  const dayOffset = Math.floor(minutes / MINUTES_PER_DAY);
  return { date: shiftIsoDate(referenceDate, dayOffset), time: formatMinuteOfDay(minutes), minutes };
}

/** "HH:MM" plus " (+1)" if the clock lies on a later day than the reference date. */
export function clockText(clock, referenceDate) {
  if (!clock) return '–';
  const offset = referenceDate ? daysBetween(referenceDate, clock.date) : 0;
  if (offset > 0) return `${clock.time} (+${offset})`;
  if (offset < 0) return `${clock.time} (${offset})`;
  return clock.time;
}

/** "HH:MM" text → minutes of the day, or null. */
export function parseTimeOfDay(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text ?? '');
  return match ? Number(match[1]) * MINUTES_PER_HOUR + Number(match[2]) : null;
}

const dateFormat = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
export const formatIsoDate = (isoDate) => dateFormat.format(new Date(`${isoDate}T00:00:00Z`));

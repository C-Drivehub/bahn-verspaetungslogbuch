// User settings (kept only on this device): transfer times and result filter.
import { MINUTES_PER_HOUR } from './config.js';

export const SETTINGS_STORAGE_KEY = 'bvl.settings';

/** DB station categories (1 = largest hubs) mapped to the transfer size classes below. */
const CATEGORY_CLASS = { 1: 'large', 2: 'medium', 3: 'small', 4: 'small' };

export const DEFAULT_SETTINGS = Object.freeze({
  /** Minimum transfer time (minutes) for PLANNED connections, by station size – roughly as DB plans. */
  planTransfer: Object.freeze({ large: 5, medium: 4, small: 3, other: 2 }),
  /** Minutes needed between ACTUAL arrival and ACTUAL departure for a connection to count as reached. */
  actualTransfer: 2,
  /** Departures considered after the requested time. */
  searchWindowMin: 2 * MINUTES_PER_HOUR,
  /** Only show journeys taking at most this much longer than the fastest one. */
  maxExtraMin: MINUTES_PER_HOUR,
});

export const SETTING_LIMITS = Object.freeze({ transferMax: 30, windowMax: 12 * MINUTES_PER_HOUR, extraMax: 6 * MINUTES_PER_HOUR });

const clampInt = (value, fallback, max) => {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number >= 0 ? Math.min(number, max) : fallback;
};

export function normaliseSettings(raw = {}) {
  const plan = raw.planTransfer ?? {};
  return {
    planTransfer: Object.fromEntries(Object.entries(DEFAULT_SETTINGS.planTransfer)
      .map(([size, fallback]) => [size, clampInt(plan[size], fallback, SETTING_LIMITS.transferMax)])),
    actualTransfer: clampInt(raw.actualTransfer, DEFAULT_SETTINGS.actualTransfer, SETTING_LIMITS.transferMax),
    searchWindowMin: clampInt(raw.searchWindowMin, DEFAULT_SETTINGS.searchWindowMin, SETTING_LIMITS.windowMax),
    maxExtraMin: clampInt(raw.maxExtraMin, DEFAULT_SETTINGS.maxExtraMin, SETTING_LIMITS.extraMax),
  };
}

export function loadSettings() {
  try { return normaliseSettings(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')); } catch { return normaliseSettings(); }
}

export function saveSettings(settings) {
  try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normaliseSettings(settings))); } catch { /* storage unavailable */ }
}

/** Transfer function for planned connections: group → minutes. */
export function planTransferFn(settings) {
  return (group) => settings.planTransfer[CATEGORY_CLASS[group.category] ?? 'other'];
}

/** Transfer function for actual connections: same buffer everywhere. */
export const actualTransferFn = (settings) => () => settings.actualTransfer;

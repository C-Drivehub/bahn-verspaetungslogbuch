// Central configuration: every fixed value of the viewer lives here.

/**
 * Where the per-day data files live (see tools/build_day_files.py).
 * Relative = same site as the app (GitHub Pages). Change this to move the data elsewhere.
 */
export const DATA_BASE_URL = 'data/';
export const INDEX_FILE = 'index.json';
export const dayFilePath = (isoDate) => `days/${isoDate}.parquet`;
export const SUPPORTED_FORMAT_VERSION = 1;

export const SOURCE_DATASET_URL = 'https://huggingface.co/datasets/piebro/deutsche-bahn-data';

/** Column names of the day files. Times are minutes after midnight of the run's start day. */
export const DAY_COLUMN = Object.freeze({
  runId: 'run_id',
  trainType: 'train_type',
  trainNumber: 'train_number',
  lineNumber: 'line_number',
  finalDestination: 'final_destination',
  stopIndex: 'stop_index',
  station: 'station',
  eva: 'eva',
  arrivalPlanned: 'arr_plan',
  arrivalActual: 'arr_actual',
  departurePlanned: 'dep_plan',
  departureActual: 'dep_actual',
  arrivalCanceled: 'arr_canceled',
  departureCanceled: 'dep_canceled',
});

/** Columns read for every row of a day to find a train. */
export const LOOKUP_COLUMNS = [DAY_COLUMN.trainNumber, DAY_COLUMN.runId];
/** Columns read for the stops of the runs found. */
export const DETAIL_COLUMNS = Object.values(DAY_COLUMN);

export const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
export const MS_PER_DAY = 86_400_000;

/** Delay thresholds (minutes) relevant for passenger rights. */
export const DELAY_THRESHOLDS_MIN = [60, 120];

/** A stop counts as delayed in the table from this many minutes on. */
export const DELAY_HIGHLIGHT_MIN = 6;

export const BYTES_PER_MEGABYTE = 1024 * 1024;

/** Cache Storage name for downloaded day files (shared with the service worker). */
export const DATA_CACHE_NAME = 'zuglauf-data';
export const DATA_VERSION_PARAM = 'v';

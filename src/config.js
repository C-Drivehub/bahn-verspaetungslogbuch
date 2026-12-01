// Central configuration: every fixed value of the app lives here.

/**
 * Where the published data lives (see tools/pipeline/build_data.py).
 * Relative = same site as the app (GitHub Pages). Change this to move the data elsewhere.
 */
export const DATA_BASE_URL = 'data/';
export const INDEX_FILE = 'index.json';
export const STATIONS_FILE = 'stations.json';
export const trainShardPath = (isoDate, bucket) => `trains/${isoDate}/${bucket}.parquet`;
export const longDistancePath = (isoDate) => `net/${isoDate}/fv.parquet`;
export const tilePath = (isoDate, tile) => `net/${isoDate}/t_${tile}.parquet`;
export const SUPPORTED_FORMAT_VERSION = 3;

/** Columns of the train shard files. Planned times: minutes after midnight of the run's start day; delays: actual − planned. */
export const TRAIN_COLUMN = Object.freeze({
  runId: 'run_id',
  trainType: 'train_type',
  trainNumber: 'train_number',
  lineNumber: 'line_number',
  stopIndex: 'stop_index',
  station: 'station',
  arrivalPlanned: 'arr_plan',
  arrivalDelay: 'arr_delay',
  departurePlanned: 'dep_plan',
  departureDelay: 'dep_delay',
  arrivalCanceled: 'arr_canceled',
  departureCanceled: 'dep_canceled',
});
export const TRAIN_LOOKUP_COLUMNS = [TRAIN_COLUMN.trainNumber, TRAIN_COLUMN.runId];
export const TRAIN_DETAIL_COLUMNS = Object.values(TRAIN_COLUMN);

/** Columns of the connection (network) files: one row = one train from a stop to its next stop. */
export const CONNECTION_COLUMN = Object.freeze({
  runId: 'run_id',
  trainType: 'train_type',
  trainNumber: 'train_number',
  departureStation: 'dep_station',
  arrivalStation: 'arr_station',
  departurePlanned: 'dep_plan',
  departureDelay: 'dep_delay',
  arrivalPlanned: 'arr_plan',
  arrivalDelay: 'arr_delay',
  departureCanceled: 'dep_canceled',
  arrivalCanceled: 'arr_canceled',
});
export const CONNECTION_COLUMNS = Object.values(CONNECTION_COLUMN);

export const MINUTES_PER_HOUR = 60;
export const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
export const MS_PER_DAY = 86_400_000;

// Routing
/** Searches starting before this minute of the day also load runs that started the day before (night trains). */
export const EARLY_MORNING_LIMIT_MIN = 5 * MINUTES_PER_HOUR;
/** Searches starting after this minute of the day also load runs of the next day. */
export const LATE_EVENING_LIMIT_MIN = 17 * MINUTES_PER_HOUR;
/** Corridor around the straight line start → destination whose map tiles are loaded. */
export const CORRIDOR_MIN_KM = 45;
export const CORRIDOR_SHARE_OF_DISTANCE = 0.2;
export const KM_PER_DEGREE_LAT = 111.2;
/** Number of connections offered per search and alternative continuations after a broken connection. */
export const JOURNEYS_PER_SEARCH = 5;
/** Upper limit of journeys collected in the search window (before the fastest+X filter). */
export const MAX_JOURNEYS_SHOWN = 12;
export const CONTINUATIONS_PER_BREAK = 3;
/** Do not offer journeys departing later than this after the requested time. */
export const MAX_WAIT_MIN = 6 * MINUTES_PER_HOUR;

/** Delay thresholds (minutes) relevant for passenger rights. */
export const DELAY_THRESHOLDS_MIN = [60, 120];
/** A stop counts as delayed in the display from this many minutes on. */
export const DELAY_HIGHLIGHT_MIN = 6;

export const STATION_SUGGESTIONS = 8;
export const BYTES_PER_MEGABYTE = 1024 * 1024;
export const BYTES_PER_KILOBYTE = 1024;

/** Cache Storage name for downloaded data files (versioned by index.json "version"). */
export const DATA_CACHE_NAME = 'zuglauf-data';
export const DATA_VERSION_PARAM = 'v';
export const LAST_TAB_STORAGE_KEY = 'zuglauf.lastTab';

// Central configuration: every fixed value of the viewer lives here.

export const DATASET_REPO = 'piebro/deutsche-bahn-data';
export const DATASET_PAGE_URL = `https://huggingface.co/datasets/${DATASET_REPO}`;
export const MONTHLY_FOLDER = 'monthly_processed_data';

/** Month covered by this first version (YYYY-MM). */
export const SUPPORTED_MONTH = '2026-10';

export const monthFileName = (month) => `data-${month}.parquet`;
export const monthFileUrl = (month) =>
  `https://huggingface.co/datasets/${DATASET_REPO}/resolve/main/${MONTHLY_FOLDER}/${monthFileName(month)}`;
export const MONTH_LISTING_URL =
  `https://huggingface.co/api/datasets/${DATASET_REPO}/tree/main/${MONTHLY_FOLDER}`;

/** Column names of the monthly processed files. */
export const COLUMN = Object.freeze({
  stationName: 'station_name',
  eva: 'eva',
  trainNumber: 'train_number',
  lineNumber: 'line_number',
  finalDestination: 'final_destination_station',
  delayMinutes: 'delay_in_min',
  arrivalCanceled: 'arrival_is_canceled',
  departureCanceled: 'departure_is_canceled',
  trainType: 'train_type',
  rideId: 'train_line_ride_id',
  stopIndex: 'train_line_station_num',
  arrivalPlanned: 'arrival_planned_time',
  arrivalChanged: 'arrival_change_time',
  departurePlanned: 'departure_planned_time',
  departureChanged: 'departure_change_time',
  stopId: 'id',
});

/**
 * Stop id format (DB IRIS): <trip id>-<trip start YYMMDDhhmm>-<stop index>.
 * train_line_ride_id is only the trip id, which repeats on every day the train runs,
 * so a single run is identified by trip id + start date taken from the stop id.
 */
export const STOP_ID_PATTERN = /^(.*)-(\d{2})(\d{2})(\d{2})\d{4}-\d+$/;
export const STOP_ID_CENTURY = '20';

/** Phase 2: columns needed to decide which rides run on the chosen date. */
export const RIDE_SELECTION_COLUMNS = [
  COLUMN.stopId, COLUMN.rideId, COLUMN.arrivalPlanned, COLUMN.departurePlanned,
];

/** Phase 3: columns shown in the train run. */
export const DETAIL_COLUMNS = Object.values(COLUMN);

/** Matching rows closer together than this are read as one row range. */
export const ROW_RANGE_MERGE_GAP = 2000;

/** Delay thresholds (minutes) relevant for passenger rights. */
export const DELAY_THRESHOLDS_MIN = [60, 120];

/** A stop counts as delayed in the table from this many minutes on. */
export const DELAY_HIGHLIGHT_MIN = 6;

export const MS_PER_MINUTE = 60_000;
export const BYTES_PER_MEGABYTE = 1024 * 1024;

export const TIME_ZONE = 'Europe/Berlin';

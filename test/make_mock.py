"""Creates mock monthly parquet files with the schema of piebro/deutsche-bahn-data
(two variants: timestamp columns + string train numbers, and string times + int train numbers)."""
import random
import sys
from datetime import datetime, timedelta

import pyarrow as pa
import pyarrow.parquet as pq

ROW_GROUP_SIZE = 5_000
NOISE_TRAINS = 400
STATIONS = ["Leipzig Hbf", "Halle(Saale)Hbf", "Erfurt Hbf", "Bamberg", "Nürnberg Hbf", "München Hbf"]
# real EVA numbers (leading zero as in IRIS) so the station table can match db-stations
EVA = {"Leipzig Hbf": "08010205", "Halle(Saale)Hbf": "08010159", "Erfurt Hbf": "08010101", "Bamberg": "08000025",
       "Nürnberg Hbf": "08000284", "München Hbf": "08000261", "Chemnitz Hbf": "08010184", "Borna(Leipzig)": "08011242"}
FEEDER = ["Chemnitz Hbf", "Borna(Leipzig)", "Leipzig Hbf"]


def trip_hash(number):
    """Like DB IRIS: the trip id is the same on every day the train runs."""
    return 7_000_000_000_000_000_000 + number


def ride(train_type, number, day, start_hour, delays, canceled_from=None, stations=None, start_minute=0, step_minutes=45):
    stations = stations or STATIONS
    rows = []
    t = datetime(2026, 10, day, start_hour, start_minute)
    start = t + timedelta(minutes=2)
    for i, station in enumerate(stations):
        arr = None if i == 0 else t
        dep = None if i == len(stations) - 1 else t + timedelta(minutes=2)
        d = delays[i]
        canceled = canceled_from is not None and i >= canceled_from
        rows.append(dict(
            station_name=station, xml_station_name=station, eva=EVA[station], train_number=str(number),
            line_number=None, final_destination_station=stations[-1], delay_in_min=d,
            time=(arr or dep) + timedelta(minutes=d), arrival_is_canceled=canceled and arr is not None,
            departure_is_canceled=canceled and dep is not None, train_type=train_type,
            train_line_ride_id=f"-{trip_hash(number)}", train_line_station_num=i + 1,
            arrival_planned_time=arr, arrival_change_time=(arr + timedelta(minutes=d)) if arr and d else None,
            departure_planned_time=dep, departure_change_time=(dep + timedelta(minutes=d)) if dep and d else None,
            id=f"-{trip_hash(number)}-{start:%y%m%d%H%M}-{i + 1}"))
        t += timedelta(minutes=step_minutes)
    return rows


def main(path_ts, path_str):
    random.seed(1)
    rows = []
    for day in range(1, 32):
        for n in range(NOISE_TRAINS):
            rows += ride("RE", 3000 + n, day, 6 + n % 14, [random.randint(0, 9) for _ in STATIONS])
        # feeder RB 4000 Chemnitz -> Leipzig, arrives 11:52 (ICE 1507 leaves 12:02); +20 min late on the 14th
        rows += ride("RB", 4000, day, 11, [0, 0, 20] if day == 14 else [0, 0, 0], stations=FEEDER,
                     start_minute=0, step_minutes=26)
        # backup ICE 1509 Leipzig -> München two hours later
        rows += ride("ICE", 1509, day, 14, [0] * 6)
        rows += ride("NJ", 470, day, 23, [0, 0, 0, 0, 10, 15])  # night train, crosses midnight
        rows += ride("ICE", 1507, day, 12, [0, 0, 5, 20, 45, 70] if day == 14 else [0] * 6,
                     canceled_from=5 if day == 20 else None)
    rows.sort(key=lambda r: (r["arrival_planned_time"] or r["departure_planned_time"]))
    table = pa.Table.from_pylist(rows)
    pq.write_table(table, path_ts, row_group_size=ROW_GROUP_SIZE, compression="zstd")
    as_str = [dict(r, train_number=int(r["train_number"]),
                   **{k: (r[k].isoformat() if r[k] else None) for k in
                      ["time", "arrival_planned_time", "arrival_change_time", "departure_planned_time", "departure_change_time"]})
              for r in rows]
    random.shuffle(as_str)
    pq.write_table(pa.Table.from_pylist(as_str), path_str, row_group_size=ROW_GROUP_SIZE, compression="snappy")
    print(len(rows), "rows")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])

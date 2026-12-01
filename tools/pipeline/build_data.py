"""Builds the data published with the app (into --out, default dist/data):

  index.json                          window, available days, data version, layout constants
  stations.json                       station groups (name, coordinates, min transfer, tile) + IRIS station ids
  trains/DAY/BUCKET.parquet           stops of all runs starting on DAY whose train number % TRAIN_BUCKETS == BUCKET
  net/DAY/fv.parquet                  connections (stop -> next stop) of long-distance runs starting on DAY
  net/DAY/t_TILE.parquet              connections of all other runs starting on DAY, by tile of the departure stop

Sources: monthly files of piebro/deutsche-bahn-data for completed months, raw IRIS responses for the rest
of the rolling window (see sources.py). Times are minutes after midnight of the run's start day (local time).

Usage:
  python3 -m tools.pipeline.build_data --out dist/data --cache data-cache
  python3 -m tools.pipeline.build_data --monthly a.parquet --raw-stops b.parquet --last-day 2026-10-31   (tests)
"""
import argparse
import hashlib
import json
import shutil
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import duckdb
import pandas as pd

from . import config, sources
from .stations import build_station_table, finalise_groups, stations_json

STOP_ID_TRIP = r"^(.*)-\d{10}-\d+$"
STOP_ID_START = r"-(\d{10})-\d+$"
STOP_ID_START_FORMAT = "%y%m%d%H%M"
COORDINATE_INFERENCE_PASSES = 3
STOP_COLUMNS = ["id", "eva", "station_name", "train_type", "train_number", "line_number",
                "arrival_planned_time", "arrival_change_time", "departure_planned_time", "departure_change_time",
                "arrival_is_canceled", "departure_is_canceled"]


def minutes(column: str) -> str:
    return f"CAST(date_diff('minute', CAST(start_date AS TIMESTAMP), {column}) AS SMALLINT)"


def delay(planned: str, actual: str) -> str:
    """Actual minus planned minutes (small numbers, mostly 0: compresses far better than absolute times)."""
    return f"CAST(date_diff('minute', {planned}, {actual}) AS SMALLINT)"


def connect(work_dir: Path):
    con = duckdb.connect()
    con.execute("SET preserve_insertion_order = false")
    con.execute(f"SET memory_limit = '{config.DUCKDB_MEMORY_LIMIT}'")
    con.execute(f"SET temp_directory = '{work_dir / 'duckdb_tmp'}'")
    return con


def load_stops(con, monthly_files: list[str], raw_stops: str | None, first_raw_day: date | None,
               first: date, last: date):
    selects = []
    columns = ", ".join(STOP_COLUMNS)
    if monthly_files:
        file_list = ", ".join(f"'{f}'" for f in monthly_files)
        limit = f"AND time < TIMESTAMP '{first_raw_day}'" if first_raw_day and raw_stops else ""
        selects.append(f"SELECT {columns} FROM read_parquet([{file_list}], union_by_name = true) WHERE true {limit}")
    if raw_stops:
        selects.append(f"SELECT {columns} FROM read_parquet('{raw_stops}')")
    if not selects:
        sys.exit("no source data")
    after_last = last + timedelta(days=1)
    con.execute(f"""
        CREATE TABLE stops AS
        WITH unioned AS ({' UNION ALL '.join(selects)}),
        parsed AS (
          SELECT *,
            regexp_extract(id, '{STOP_ID_TRIP}', 1) AS trip,
            strptime(regexp_extract(id, '{STOP_ID_START}', 1), '{STOP_ID_START_FORMAT}') AS start_ts,
            CAST(split_part(id, '-', -1) AS SMALLINT) AS stop_index,
            ltrim(CAST(eva AS VARCHAR), '0') AS eva_norm
          FROM unioned WHERE regexp_matches(id, '{STOP_ID_START}')
        )
        SELECT *, CAST(start_ts AS DATE) AS start_date FROM parsed
        WHERE start_ts >= TIMESTAMP '{first}' AND start_ts < TIMESTAMP '{after_last}'
    """)
    print("stops:", con.execute("SELECT count(*) FROM stops").fetchone()[0])


def infer_coordinates(con, groups: list[dict]):
    """Groups without coordinates get the mean of neighbouring stops' coordinates (along runs)."""
    pairs = con.execute("""
        SELECT DISTINCT a, b FROM (
          SELECT group_old AS a,
                 lead(group_old) OVER (PARTITION BY start_date, trip, start_ts ORDER BY stop_index) AS b
          FROM stops) WHERE b IS NOT NULL AND a <> b
    """).fetchall()
    neighbours = {}
    for a, b in pairs:
        neighbours.setdefault(a, set()).add(b)
        neighbours.setdefault(b, set()).add(a)
    for _ in range(COORDINATE_INFERENCE_PASSES):
        for index, group in enumerate(groups):
            if group["lat"] is not None:
                continue
            known = [groups[n] for n in neighbours.get(index, ()) if groups[n]["lat"] is not None]
            if known:
                group["lat"] = sum(g["lat"] for g in known) / len(known)
                group["lon"] = sum(g["lon"] for g in known) / len(known)
    print("groups without coordinates:", sum(1 for g in groups if g["lat"] is None))


def build_stations(con, out_dir: Path):
    seen = con.execute("SELECT DISTINCT eva_norm, any_value(station_name) FROM stops GROUP BY eva_norm").fetchall()
    groups, stations = build_station_table([(eva, name or "") for eva, name in seen])
    station_frame = pd.DataFrame({"eva_norm": [s[0] for s in stations],
                                  "station_idx": range(len(stations)),
                                  "group_old": [s[2] for s in stations]})
    con.register("station_frame", station_frame)
    con.execute("""CREATE TABLE stops2 AS SELECT s.*, f.station_idx, f.group_old
                   FROM stops s JOIN station_frame f USING (eva_norm)""")
    con.execute("DROP TABLE stops; ALTER TABLE stops2 RENAME TO stops")
    infer_coordinates(con, groups)
    used = {s[2] for s in stations}
    final_groups, remap = finalise_groups(groups, used)
    final_stations = [(eva, name, remap[group]) for eva, name, group in stations]
    tile_frame = pd.DataFrame({"group_old": list(remap.keys()),
                               "tile": [final_groups[new]["tile"] for new in remap.values()]})
    con.register("tile_frame", tile_frame)
    (out_dir / "stations.json").write_text(json.dumps(stations_json(final_groups, final_stations),
                                                      ensure_ascii=False, separators=(",", ":")))
    return final_groups


def copy_partitioned(con, query: str, staging: Path, partition_columns: list[str]):
    shutil.rmtree(staging, ignore_errors=True)
    con.execute(f"""COPY ({query}) TO '{staging}' (FORMAT PARQUET, PARTITION_BY ({', '.join(partition_columns)}),
                    COMPRESSION ZSTD, COMPRESSION_LEVEL {config.ZSTD_LEVEL})""")


def collect(staging: Path, target_root: Path, file_name) -> int:
    """Moves DuckDB's day=X/part=Y/data_0.parquet into target_root/X/<file_name(Y)>.parquet."""
    count = 0
    for day_dir in sorted(staging.glob("day=*")):
        for part_dir in sorted(day_dir.glob("*=*")):
            files = sorted(part_dir.glob("*.parquet"))
            if len(files) != 1:
                sys.exit(f"unexpected partition layout in {part_dir}")
            target = target_root / day_dir.name.removeprefix("day=") / f"{file_name(part_dir.name.split('=', 1)[1])}.parquet"
            target.parent.mkdir(parents=True, exist_ok=True)
            files[0].replace(target)
            count += 1
    shutil.rmtree(staging)
    return count


def write_outputs(con, out_dir: Path, work_dir: Path):
    con.execute("""CREATE TABLE runs AS SELECT *,
        CAST(dense_rank() OVER (PARTITION BY start_date ORDER BY trip, start_ts) - 1 AS INTEGER) AS run_id,
        strftime(start_date, '%Y-%m-%d') AS day
        FROM stops JOIN tile_frame USING (group_old)""")
    # train shards
    copy_partitioned(con, f"""
        SELECT day, CAST(coalesce(TRY_CAST(train_number AS BIGINT), 0) % {config.TRAIN_BUCKETS} AS INTEGER) AS bucket,
          run_id, CAST(train_type AS VARCHAR) AS train_type, CAST(train_number AS VARCHAR) AS train_number,
          CAST(line_number AS VARCHAR) AS line_number, stop_index, CAST(station_idx AS INTEGER) AS station,
          {minutes('arrival_planned_time')} AS arr_plan,
          {delay('arrival_planned_time', 'arrival_change_time')} AS arr_delay,
          {minutes('departure_planned_time')} AS dep_plan,
          {delay('departure_planned_time', 'departure_change_time')} AS dep_delay,
          coalesce(arrival_is_canceled, false) AS arr_canceled, coalesce(departure_is_canceled, false) AS dep_canceled
        FROM runs ORDER BY day, bucket, run_id, stop_index""", work_dir / "trains_staging", ["day", "bucket"])
    train_files = collect(work_dir / "trains_staging", out_dir / "trains", lambda bucket: bucket)
    # connections for routing
    long_distance = ", ".join(f"'{t}'" for t in config.LONG_DISTANCE_TYPES)
    copy_partitioned(con, f"""
        WITH ordered AS (
          SELECT day, run_id, train_type, train_number, station_idx, tile, stop_index,
            {minutes('departure_planned_time')} AS dep_plan,
            {delay('departure_planned_time', 'departure_change_time')} AS dep_delay,
            coalesce(departure_is_canceled, false) AS dep_canceled,
            lead(station_idx) OVER w AS next_station,
            lead({minutes('arrival_planned_time')}) OVER w AS arr_plan,
            lead({delay('arrival_planned_time', 'arrival_change_time')}) OVER w AS arr_delay,
            lead(coalesce(arrival_is_canceled, false)) OVER w AS arr_canceled
          FROM runs WINDOW w AS (PARTITION BY day, run_id ORDER BY stop_index))
        SELECT day,
          CASE WHEN train_type IN ({long_distance}) THEN 'fv' ELSE 't_' || tile END AS part,
          run_id, CAST(train_type AS VARCHAR) AS train_type, CAST(train_number AS VARCHAR) AS train_number,
          CAST(station_idx AS INTEGER) AS dep_station, CAST(next_station AS INTEGER) AS arr_station,
          dep_plan, dep_delay, arr_plan, arr_delay, dep_canceled, arr_canceled
        FROM ordered WHERE dep_plan IS NOT NULL AND arr_plan IS NOT NULL AND next_station IS NOT NULL
        ORDER BY day, part, run_id, dep_plan""", work_dir / "net_staging", ["day", "part"])
    net_files = collect(work_dir / "net_staging", out_dir / "net", lambda part: part)
    print(f"files: {train_files} train shards, {net_files} network files")


def write_index(con, out_dir: Path, first: date, last: date, monthly: list[str], raw_days: list[str]):
    days = [row[0] for row in con.execute("SELECT DISTINCT day FROM runs ORDER BY day").fetchall()]
    tiles = sorted({p.stem.removeprefix("t_") for p in (out_dir / "net").glob("*/t_*.parquet")})
    total = sum(p.stat().st_size for p in out_dir.rglob("*.parquet"))
    # the version keys the browser cache: it must change with the content and with the file format
    content = {"format": config.FORMAT_VERSION, "days": days, "tiles": tiles, "monthly": monthly,
               "rawDays": raw_days, "bytes": total}
    index = {
        "formatVersion": config.FORMAT_VERSION,
        "version": hashlib.sha256(json.dumps(content).encode()).hexdigest()[:12]
        + "-" + datetime.now(timezone.utc).strftime("%Y%m%d"),
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "window": {"first": first.isoformat(), "last": last.isoformat()},
        "sources": {"monthly": monthly, "rawDays": raw_days},
        "days": days,
        "trainBuckets": config.TRAIN_BUCKETS,
        "tileLatDeg": config.TILE_LAT_DEG,
        "tileLonDeg": config.TILE_LON_DEG,
        "unplacedTile": config.UNPLACED_TILE,
        "tiles": tiles,
        "totalBytes": total,
    }
    (out_dir / "index.json").write_text(json.dumps(index, indent=1))
    print(f"{len(days)} days, {len(tiles)} tiles, {total / 1024 / 1024:.1f} MB data")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="dist/data")
    parser.add_argument("--cache", default="data-cache")
    parser.add_argument("--last-day", help="YYYY-MM-DD, default yesterday (Europe/Berlin)")
    parser.add_argument("--monthly", nargs="*", help="local monthly files (tests, skips downloads)")
    parser.add_argument("--raw-stops", help="local merged raw stops file (tests)")
    parser.add_argument("--first-raw-day", help="YYYY-MM-DD, with --raw-stops")
    args = parser.parse_args()

    out_dir, cache_dir = Path(args.out), Path(args.cache)
    work_dir = cache_dir / "work"
    shutil.rmtree(out_dir, ignore_errors=True)
    out_dir.mkdir(parents=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    first, last = sources.window(date.fromisoformat(args.last_day) if args.last_day else None)
    print(f"window {first} .. {last}")

    if args.monthly is not None or args.raw_stops:
        monthly_files = args.monthly or []
        months = [Path(f).stem.removeprefix(config.MONTH_FILE_PREFIX) for f in monthly_files]
        raw_stops = args.raw_stops
        first_raw_day = date.fromisoformat(args.first_raw_day) if args.first_raw_day else None
        raw_days = []
    else:
        available = sources.available_months()
        plan = sources.plan_sources(first, last, available)
        months = plan["monthly"]
        print("monthly:", months, "| raw days:", len(plan["raw_days"]))
        monthly_files = sources.fetch_monthly(months, available, cache_dir)
        raw_stops, raw_days = sources.build_raw_stops(plan["raw_days"], cache_dir)
        first_raw_day = plan["first_raw_day"]

    con = connect(work_dir)
    load_stops(con, monthly_files, raw_stops, first_raw_day, first, last)
    build_stations(con, out_dir)
    write_outputs(con, out_dir, work_dir)
    write_index(con, out_dir, first, last, months, raw_days)
    shutil.rmtree(work_dir / "duckdb_tmp", ignore_errors=True)


if __name__ == "__main__":
    main()

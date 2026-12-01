"""Builds compact per-day data files for the viewer from the latest monthly files of
piebro/deutsche-bahn-data (Hugging Face).

Output (into --out, default dist/data):
  days/YYYY-MM-DD.parquet   all stops of all runs that START on that day, sorted by run and stop
  index.json                available days, source months, data version

A run is identified by trip id + start time from the IRIS stop id (<trip>-<YYMMDDhhmm>-<stop>);
times are stored as minutes after midnight of the run's start day (local wall clock, as in the source).

Usage:
  python3 tools/build_day_files.py [--months 3] [--out dist/data]
  python3 tools/build_day_files.py --print-key           # cache key of the current source months
  python3 tools/build_day_files.py --source a.parquet b.parquet   # local files (tests)
"""
import argparse
import hashlib
import json
import shutil
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

import duckdb

DATASET = "piebro/deutsche-bahn-data"
MONTHLY_FOLDER = "monthly_processed_data"
LISTING_URL = f"https://huggingface.co/api/datasets/{DATASET}/tree/main/{MONTHLY_FOLDER}"
FILE_URL = f"https://huggingface.co/datasets/{DATASET}/resolve/main/{MONTHLY_FOLDER}/{{name}}"
MONTH_FILE_PREFIX = "data-"
DEFAULT_MONTHS = 3
FORMAT_VERSION = 1            # bump when the day file layout changes (invalidates caches)
ZSTD_LEVEL = 15
ROW_GROUP_SIZE = 100_000      # several row groups per day: a train run query decodes only its group
DUCKDB_MEMORY_LIMIT = "8GB"
DOWNLOAD_TIMEOUT_S = 600
DOWNLOAD_CHUNK_BYTES = 8 * 1024 * 1024
STOP_ID_TRIP = r"^(.*)-\d{10}-\d+$"
STOP_ID_START = r"-(\d{10})-\d+$"
STOP_ID_START_FORMAT = "%y%m%d%H%M"


def latest_month_files(count):
    with urllib.request.urlopen(LISTING_URL, timeout=60) as response:
        entries = json.load(response)
    files = sorted((e for e in entries if Path(e["path"]).name.startswith(MONTH_FILE_PREFIX)),
                   key=lambda e: e["path"])
    return [{"name": Path(e["path"]).name, "size": e.get("size")} for e in files[-count:]]


def download(url, target_dir):
    """Streams a monthly file to disk (faster and more robust than many remote range reads)."""
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / Path(url).name
    print("downloading", url)
    with urllib.request.urlopen(url, timeout=DOWNLOAD_TIMEOUT_S) as response, open(target, "wb") as handle:
        shutil.copyfileobj(response, handle, DOWNLOAD_CHUNK_BYTES)
    return str(target)


def cache_key(month_files):
    script_hash = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()[:12]
    names = "_".join(f"{m['name']}:{m['size']}" for m in month_files)
    return f"dayfiles-v{FORMAT_VERSION}-{script_hash}-{hashlib.sha256(names.encode()).hexdigest()[:16]}"


def month_of(name):
    return name.removeprefix(MONTH_FILE_PREFIX).removesuffix(".parquet")  # YYYY-MM


def build(sources, months, out_dir):
    out_dir = Path(out_dir)
    staging = out_dir / "_staging"
    days_dir = out_dir / "days"
    shutil.rmtree(staging, ignore_errors=True)
    shutil.rmtree(days_dir, ignore_errors=True)
    staging.mkdir(parents=True)
    days_dir.mkdir(parents=True)

    first_month, last_month = min(months), max(months)
    first_day = f"{first_month}-01"
    days_past_28_into_next_month = 4
    after_last_day = (datetime.strptime(last_month, "%Y-%m").replace(day=28)
                      + timedelta(days=days_past_28_into_next_month)).replace(day=1).strftime("%Y-%m-%d")

    sources = [download(s, out_dir / "_downloads") if str(s).startswith("http") else s for s in sources]
    con = duckdb.connect()
    con.execute("SET preserve_insertion_order = false")
    con.execute(f"SET memory_limit = '{DUCKDB_MEMORY_LIMIT}'")
    con.execute(f"SET temp_directory = '{out_dir / '_duckdb_tmp'}'")
    source_list = ", ".join(f"'{s}'" for s in sources)
    con.execute(f"""
        COPY (
          WITH stops AS (
            SELECT
              regexp_extract(id, '{STOP_ID_TRIP}', 1) AS trip,
              strptime(regexp_extract(id, '{STOP_ID_START}', 1), '{STOP_ID_START_FORMAT}') AS start_ts,
              train_type, train_number, line_number, final_destination_station,
              train_line_station_num, station_name, eva,
              arrival_planned_time, arrival_change_time, departure_planned_time, departure_change_time,
              arrival_is_canceled, departure_is_canceled
            FROM read_parquet([{source_list}], union_by_name = true)
            WHERE regexp_matches(id, '{STOP_ID_START}')
          ),
          dated AS (
            SELECT *, CAST(start_ts AS DATE) AS start_date FROM stops
            WHERE start_ts >= TIMESTAMP '{first_day}' AND start_ts < TIMESTAMP '{after_last_day}'
          )
          SELECT
            strftime(start_date, '%Y-%m-%d') AS day,
            CAST(dense_rank() OVER (PARTITION BY start_date ORDER BY trip, start_ts) - 1 AS INTEGER) AS run_id,
            CAST(train_type AS VARCHAR) AS train_type,
            CAST(train_number AS VARCHAR) AS train_number,
            CAST(line_number AS VARCHAR) AS line_number,
            CAST(final_destination_station AS VARCHAR) AS final_destination,
            CAST(train_line_station_num AS SMALLINT) AS stop_index,
            station_name AS station,
            CAST(eva AS VARCHAR) AS eva,
            CAST(date_diff('minute', CAST(start_date AS TIMESTAMP), arrival_planned_time) AS SMALLINT) AS arr_plan,
            CAST(date_diff('minute', CAST(start_date AS TIMESTAMP), arrival_change_time) AS SMALLINT) AS arr_actual,
            CAST(date_diff('minute', CAST(start_date AS TIMESTAMP), departure_planned_time) AS SMALLINT) AS dep_plan,
            CAST(date_diff('minute', CAST(start_date AS TIMESTAMP), departure_change_time) AS SMALLINT) AS dep_actual,
            COALESCE(arrival_is_canceled, false) AS arr_canceled,
            COALESCE(departure_is_canceled, false) AS dep_canceled
          FROM dated
          ORDER BY day, run_id, stop_index
        ) TO '{staging}' (FORMAT PARQUET, PARTITION_BY (day), COMPRESSION ZSTD,
                          COMPRESSION_LEVEL {ZSTD_LEVEL}, ROW_GROUP_SIZE {ROW_GROUP_SIZE})
    """)

    days = []
    for partition in sorted(staging.glob("day=*")):
        day = partition.name.removeprefix("day=")
        parts = sorted(partition.glob("*.parquet"))
        target = days_dir / f"{day}.parquet"
        if len(parts) == 1:
            parts[0].replace(target)
        else:  # merge (keeps sort order by run_id, stop_index)
            con.execute(f"""COPY (SELECT * EXCLUDE (day) FROM read_parquet({[str(p) for p in parts]})
                            ORDER BY run_id, stop_index) TO '{target}'
                            (FORMAT PARQUET, COMPRESSION ZSTD, COMPRESSION_LEVEL {ZSTD_LEVEL},
                             ROW_GROUP_SIZE {ROW_GROUP_SIZE})""")
        days.append({"date": day, "bytes": target.stat().st_size})
    shutil.rmtree(staging)
    shutil.rmtree(out_dir / "_downloads", ignore_errors=True)
    shutil.rmtree(out_dir / "_duckdb_tmp", ignore_errors=True)

    total = sum(d["bytes"] for d in days)
    index = {
        "formatVersion": FORMAT_VERSION,
        "version": hashlib.sha256(json.dumps(days).encode()).hexdigest()[:12],
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "sourceMonths": sorted(months),
        "totalBytes": total,
        "days": days,
    }
    (out_dir / "index.json").write_text(json.dumps(index, indent=1))
    print(f"{len(days)} day files, {total / 1024 / 1024:.1f} MB total "
          f"(avg {total / max(len(days), 1) / 1024 / 1024:.2f} MB/day)")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--months", type=int, default=DEFAULT_MONTHS)
    parser.add_argument("--out", default="dist/data")
    parser.add_argument("--print-key", action="store_true")
    parser.add_argument("--source", nargs="*", help="local monthly parquet files named data-YYYY-MM.parquet")
    args = parser.parse_args()

    if args.source:
        sources = args.source
        months = [month_of(Path(s).name) for s in sources]
    else:
        month_files = latest_month_files(args.months)
        if args.print_key:
            print(cache_key(month_files))
            return
        sources = [FILE_URL.format(name=m["name"]) for m in month_files]
        months = [month_of(m["name"]) for m in month_files]
    print("months:", ", ".join(months))
    build(sources, months, args.out)


if __name__ == "__main__":
    sys.exit(main())

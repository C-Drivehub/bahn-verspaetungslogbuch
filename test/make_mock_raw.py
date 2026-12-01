"""Creates mock RAW data (IRIS plan + fchg XML responses, schema of piebro raw_data) for November 2026:
ICE 1507 Leipzig -> München every day, +30 min from Nürnberg on 2026-11-03, München canceled on 2026-11-04.
Used to test the raw-data path (vendored parser + merge) of the pipeline."""
import sys
from datetime import datetime, timedelta
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

STATIONS = [("08010205", "Leipzig Hbf"), ("08010159", "Halle(Saale)Hbf"), ("08010101", "Erfurt Hbf"),
            ("08000025", "Bamberg"), ("08000284", "Nürnberg Hbf"), ("08000261", "München Hbf")]
TRIP_ID = "-7000000000000001507"
BASE = "https://apis.deutschebahn.com/db-api-marketplace/apis"
IRIS_TIME = "%y%m%d%H%M"


def stop_times(day):
    t = datetime(2026, 11, day, 12, 0)
    for index, (eva, name) in enumerate(STATIONS):
        arrival = None if index == 0 else t
        departure = None if index == len(STATIONS) - 1 else t + timedelta(minutes=2)
        yield index, eva, name, arrival, departure
        t += timedelta(minutes=45)


def stop_id(day, index):
    return f"{TRIP_ID}-{datetime(2026, 11, day, 12, 2):{IRIS_TIME}}-{index + 1}"


def plan_xml(day, eva, name):
    for index, stop_eva, _, arrival, departure in stop_times(day):
        if stop_eva != eva:
            continue
        ar = f'<ar pt="{arrival:{IRIS_TIME}}" pp="5"/>' if arrival else ""
        dp = f'<dp pt="{departure:{IRIS_TIME}}" pp="5" ppth="x|München Hbf"/>' if departure else ""
        return (f'<timetable station="{name}"><s id="{stop_id(day, index)}"><tl f="F" t="p" o="80" c="ICE" n="1507"/>'
                f'{ar}{dp}</s></timetable>')
    return f'<timetable station="{name}"/>'


def fchg_xml(day, eva, name):
    for index, stop_eva, _, arrival, departure in stop_times(day):
        if stop_eva != eva:
            continue
        delay = 30 if day == 3 and index >= 4 else 0
        canceled = day == 4 and index == 5
        parts = []
        if arrival:
            attrs = f'ct="{arrival + timedelta(minutes=delay):{IRIS_TIME}}"' if delay else ""
            if canceled:
                attrs = f'cs="c" clt="{arrival:{IRIS_TIME}}"'
            if attrs:
                parts.append(f"<ar {attrs}/>")
        if departure and delay:
            parts.append(f'<dp ct="{departure + timedelta(minutes=delay):{IRIS_TIME}}"/>')
        if parts:
            return f'<timetable station="{name}"><s id="{stop_id(day, index)}">{"".join(parts)}</s></timetable>'
    return f'<timetable station="{name}"/>'


def main(out_dir):
    out = Path(out_dir)
    for day in range(1, 6):
        rows = []
        snapshot = datetime(2026, 11, day, 20, 0)
        for eva, name in STATIONS:
            for api, xml in (("timetables/v1/plan", plan_xml(day, eva, name)), ("timetables/v1/fchg", fchg_xml(day, eva, name))):
                rows.append(dict(timestamp=snapshot, url=f"{BASE}/{api}/{eva}/{day:02d}/12", api_name=api,
                                 query_params=None, response_data=xml, status_code="200", error=None,
                                 duration_ms=10, year=2026, month=11, day=day))
        target = out / "raw_data" / "year=2026" / "month=11" / f"day={day}" / f"date_2026-11-{day:02d}_hour_20.parquet"
        target.parent.mkdir(parents=True, exist_ok=True)
        pq.write_table(pa.Table.from_pylist(rows), target)
    print("mock raw written to", out)


if __name__ == "__main__":
    main(sys.argv[1])

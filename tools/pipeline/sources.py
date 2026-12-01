"""Source data: monthly processed files (completed months) and raw IRIS responses (recent days).
Everything is downloaded into a cache directory that GitHub Actions keeps between runs."""
import json
import os
import shutil
from concurrent.futures import ProcessPoolExecutor
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from . import config
from .vendor_piebro import parse_iris_xml
from .vendor_piebro.merge_snapshots import merge_snapshots

RAW_MARKER = "sources.json"


def berlin_today() -> date:
    return datetime.now(ZoneInfo(config.TIME_ZONE)).date()


def window(last_day: date | None = None) -> tuple[date, date]:
    """Inclusive [first, last] day of the rolling window, ending yesterday by default."""
    last = last_day or berlin_today() - timedelta(days=1)
    return last - timedelta(days=config.WINDOW_DAYS - 1), last


def hf_list(folder: str) -> list[dict]:
    url = f"{config.HF_API}/{urllib.parse.quote(folder, safe='/=')}"
    try:
        with urllib.request.urlopen(url, timeout=60) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return []
        raise


def download(url: str, target: Path, expected_size: int | None = None) -> Path:
    if target.exists() and (expected_size is None or target.stat().st_size == expected_size):
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_suffix(target.suffix + ".part")
    print("download", url)
    with urllib.request.urlopen(url, timeout=config.DOWNLOAD_TIMEOUT_S) as response, open(temp, "wb") as handle:
        shutil.copyfileobj(response, handle, config.DOWNLOAD_CHUNK_BYTES)
    temp.replace(target)
    return target


def month_end(month: str) -> date:
    first = datetime.strptime(month, "%Y-%m").date()
    return (first.replace(day=28) + timedelta(days=4)).replace(day=1) - timedelta(days=1)


def months_between(first: date, last: date) -> list[str]:
    months, cursor = [], first.replace(day=1)
    while cursor <= last:
        months.append(cursor.strftime("%Y-%m"))
        cursor = (cursor.replace(day=28) + timedelta(days=4)).replace(day=1)
    return months


def available_months() -> dict[str, int]:
    entries = hf_list(config.MONTHLY_FOLDER)
    result = {}
    for entry in entries:
        name = Path(entry["path"]).name
        if name.startswith(config.MONTH_FILE_PREFIX):
            result[name.removeprefix(config.MONTH_FILE_PREFIX).removesuffix(".parquet")] = entry.get("size")
    return result


def plan_sources(first: date, last: date, months_available: dict[str, int]) -> dict:
    """Which completed months come from monthly files and which days need raw data."""
    monthly = [m for m in months_between(first, last) if m in months_available]
    covered_until = max((month_end(m) for m in monthly), default=first - timedelta(days=1))
    first_raw_day = max(covered_until + timedelta(days=1), first)
    raw_days = []
    cursor = first_raw_day
    while cursor <= last:
        raw_days.append(cursor)
        cursor += timedelta(days=1)
    return {"monthly": monthly, "first_raw_day": first_raw_day if raw_days else None, "raw_days": raw_days}


def fetch_monthly(months: list[str], sizes: dict[str, int], cache_dir: Path) -> list[str]:
    files = []
    for month in months:
        name = f"{config.MONTH_FILE_PREFIX}{month}.parquet"
        target = cache_dir / "monthly" / name
        download(f"{config.HF_FILE}/{config.MONTHLY_FOLDER}/{name}", target, sizes.get(month))
        files.append(str(target))
    for stale in (cache_dir / "monthly").glob("*.parquet"):
        if str(stale) not in files:
            stale.unlink()
    return files


def raw_folder(day: date) -> str:
    return f"{config.RAW_FOLDER}/year={day.year}/month={day.month}/day={day.day}"


def parse_raw_day(day: date, cache_dir: Path, eva_names: dict[str, str]) -> bool:
    """Downloads and parses one raw day (skipped if the source files did not change). False if no raw data."""
    entries = [e for e in hf_list(raw_folder(day)) if e["path"].endswith(".parquet")]
    if not entries:
        return False
    day_dir = cache_dir / "raw_parsed" / day.isoformat()
    signature = sorted((e["path"], e.get("size")) for e in entries)
    marker = day_dir / RAW_MARKER
    if marker.exists() and json.loads(marker.read_text()) == [list(s) for s in signature]:
        return True
    shutil.rmtree(day_dir, ignore_errors=True)
    download_dir = cache_dir / "raw_download" / day.isoformat()
    files = [download(f"{config.HF_FILE}/{urllib.parse.quote(e['path'], safe='/=')}",
                      download_dir / Path(e["path"]).name, e.get("size")) for e in entries]
    parse_iris_xml.main(day.year, day.month, files, eva_names, day_dir / "plan", day_dir / "change")
    shutil.rmtree(download_dir, ignore_errors=True)
    marker.write_text(json.dumps([list(s) for s in signature]))
    return True


def build_raw_stops(raw_days: list[date], cache_dir: Path) -> tuple[str | None, list[str]]:
    """Parses raw days (plus one day before/after for snapshots across midnight) and merges them."""
    if not raw_days:
        return None, []
    eva_names = json.loads(config.EVA_NAMES_FILE.read_text())
    wanted = [d for d in [raw_days[0] - timedelta(days=1), *raw_days, raw_days[-1] + timedelta(days=1)]
              if d <= berlin_today()]
    # raw days are independent: parse them in parallel (XML parsing is CPU bound)
    workers = max(1, min(len(wanted), os.cpu_count() or 1))
    with ProcessPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(parse_raw_day, wanted, [cache_dir] * len(wanted), [eva_names] * len(wanted)))
    parsed = [day for day, ok in zip(wanted, results) if ok]
    keep = {d.isoformat() for d in wanted}
    for stale in (cache_dir / "raw_parsed").glob("*"):
        if stale.name not in keep:
            shutil.rmtree(stale)
    if not parsed:
        return None, []
    output = cache_dir / "work" / "raw_stops.parquet"
    merge_snapshots(str(cache_dir / "raw_parsed" / "*" / "plan" / "*.parquet"),
                    str(cache_dir / "raw_parsed" / "*" / "change" / "*.parquet"),
                    datetime.combine(raw_days[0], datetime.min.time()),
                    datetime.combine(raw_days[-1] + timedelta(days=1), datetime.min.time()),
                    output)
    return str(output), [d.isoformat() for d in parsed if d in raw_days]

"""Builds the test data set: mock monthly file (October 2026) + mock raw IRIS days (1-5 November 2026),
run through the real pipeline (vendored parser, merge, build_data). Output dir is the first argument."""
import shutil
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from tools.pipeline import config  # noqa: E402
from tools.pipeline.sources import parse_iris_xml  # noqa: E402
from tools.pipeline.vendor_piebro.merge_snapshots import merge_snapshots  # noqa: E402
import json  # noqa: E402

out = Path(sys.argv[1])
work = out.parent / (out.name + "-work")
shutil.rmtree(work, ignore_errors=True)
(work / "monthly").mkdir(parents=True)
subprocess.run([sys.executable, str(ROOT / "test/make_mock.py"), str(work / "monthly/data-2026-10.parquet"),
                str(work / "strings.parquet")], check=True)
subprocess.run([sys.executable, str(ROOT / "test/make_mock_raw.py"), str(work / "rawsrc")], check=True)
eva_names = json.loads(config.EVA_NAMES_FILE.read_text())
for day_dir in sorted((work / "rawsrc/raw_data/year=2026/month=11").glob("day=*")):
    day = int(day_dir.name.removeprefix("day="))
    parse_iris_xml.main(2026, 11, sorted(day_dir.glob("*.parquet")), eva_names,
                        work / "parsed" / str(day) / "plan", work / "parsed" / str(day) / "change")
merge_snapshots(str(work / "parsed/*/plan/*.parquet"), str(work / "parsed/*/change/*.parquet"),
                datetime(2026, 11, 1), datetime(2026, 11, 6), work / "raw_stops.parquet")
subprocess.run([sys.executable, "-m", "tools.pipeline.build_data", "--out", str(out), "--cache", str(work / "cache"),
                "--last-day", "2026-11-05", "--monthly", str(work / "monthly/data-2026-10.parquet"),
                "--raw-stops", str(work / "raw_stops.parquet"), "--first-raw-day", "2026-11-01"],
               check=True, cwd=ROOT)

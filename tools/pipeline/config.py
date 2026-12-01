"""Fixed values of the data pipeline (shared with the app via data/index.json where needed)."""
from pathlib import Path

FORMAT_VERSION = 2                    # bump when the published file layout changes
WINDOW_DAYS = 92                      # rolling window: the last ~3 months up to yesterday
TIME_ZONE = "Europe/Berlin"

DATASET = "piebro/deutsche-bahn-data"
HF_API = f"https://huggingface.co/api/datasets/{DATASET}/tree/main"
HF_FILE = f"https://huggingface.co/datasets/{DATASET}/resolve/main"
MONTHLY_FOLDER = "monthly_processed_data"
RAW_FOLDER = "raw_data"
MONTH_FILE_PREFIX = "data-"

DOWNLOAD_TIMEOUT_S = 600
DOWNLOAD_CHUNK_BYTES = 8 * 1024 * 1024
DUCKDB_MEMORY_LIMIT = "8GB"
ZSTD_LEVEL = 15

# Train run shards: one file per (start day, train number bucket)
TRAIN_BUCKETS = 64

# Connection files for routing: long-distance network per day + regional/bus tiles per day
LONG_DISTANCE_TYPES = ["ICE", "IC", "EC", "ECE", "EN", "NJ", "FLX", "RJ", "RJX", "TGV", "EST", "ES", "THA", "WB", "D"]
TILE_LAT_DEG = 0.5                    # ~55 km
TILE_LON_DEG = 0.75                   # ~52 km at 51° N
UNPLACED_TILE = "x"                   # stations without known coordinates

# Minimum transfer time (minutes) by DB station category (1 = largest); also used within a station group
MIN_TRANSFER_BY_CATEGORY = {1: 8, 2: 7, 3: 5}
DEFAULT_MIN_TRANSFER = 4

PIPELINE_DIR = Path(__file__).resolve().parent
EVA_NAMES_FILE = PIPELINE_DIR / "vendor_piebro" / "eva_to_station_name.json"
DB_STATIONS_FILE = PIPELINE_DIR.parent.parent / "node_modules" / "db-stations" / "full.ndjson"

"""Station table: groups (physical station with coordinates, min transfer time, map tile) and
the IRIS station ids (EVA) belonging to each group. Coordinates/groups come from the db-stations
package (DB InfraGO station data, CC BY 4.0); unknown ids are matched by name or get their own group."""
import json
import math
import re

from . import config

NAME_NOISE = [r"\(tief\)", r"\(S-Bahn\)", r"\(S\)", r"Gl\.\s*[\d\s\-–]+", r"\(Bus\)", r"\(Bahnhofsvorplatz\)"]
NAME_REPLACEMENTS = [("hauptbahnhof", "hbf"), ("bahnhof", "bf"), ("  ", " ")]
COORDINATE_DECIMALS = 4


def normalise_eva(eva) -> str:
    return str(eva).lstrip("0") or "0"


def normalise_name(name: str) -> str:
    text = name or ""
    for pattern in NAME_NOISE:
        text = re.sub(pattern, " ", text, flags=re.IGNORECASE)
    text = text.lower()
    for old, new in NAME_REPLACEMENTS:
        text = text.replace(old, new)
    return re.sub(r"[^a-z0-9äöüß]+", " ", text).strip()


def tile_key(lat: float | None, lon: float | None) -> str:
    if lat is None or lon is None:
        return config.UNPLACED_TILE
    return f"{math.floor(lat / config.TILE_LAT_DEG)}_{math.floor(lon / config.TILE_LON_DEG)}"


def min_transfer(category) -> int:
    return config.MIN_TRANSFER_BY_CATEGORY.get(category, config.DEFAULT_MIN_TRANSFER)


def load_db_stations() -> list[dict]:
    with open(config.DB_STATIONS_FILE, encoding="utf-8") as handle:
        return [json.loads(line) for line in handle if line.strip()]


def build_station_table(data_stations: list[tuple[str, str]]):
    """data_stations: (eva, name) pairs seen in the data.
    Returns (groups, stations): groups = list of dicts, stations = list of (eva_norm, name, group_index)."""
    db_stations = load_db_stations()
    groups, group_by_eva, group_by_name = [], {}, {}
    for station in db_stations:
        location = station.get("location") or {}
        index = len(groups)
        groups.append({"name": station["name"], "lat": location.get("latitude"), "lon": location.get("longitude"),
                       "minTransfer": min_transfer(station.get("category")), "weight": station.get("weight") or 0,
                       "category": station.get("category"), "db": True})
        for eva in [station["id"], *station.get("additionalIds", [])]:
            group_by_eva[normalise_eva(eva)] = index
        group_by_name.setdefault(normalise_name(station["name"]), index)

    stations, matched_by = [], {"id": 0, "name": 0, "own": 0}
    for eva, name in sorted(set(data_stations)):
        key = normalise_eva(eva)
        if key in group_by_eva:
            group, how = group_by_eva[key], "id"
        elif normalise_name(name) in group_by_name:
            group, how = group_by_name[normalise_name(name)], "name"
        else:
            group, how = len(groups), "own"
            groups.append({"name": name or key, "lat": None, "lon": None,
                           "minTransfer": config.DEFAULT_MIN_TRANSFER, "weight": 0, "category": None, "db": False})
            group_by_name.setdefault(normalise_name(name), group)
        matched_by[how] += 1
        group_by_eva.setdefault(key, group)
        stations.append((key, name or groups[group]["name"], group))
    print(f"stations: {len(stations)} ids, matched by id {matched_by['id']}, by name {matched_by['name']}, "
          f"own group {matched_by['own']}")
    return groups, stations


def finalise_groups(groups: list[dict], used_groups: set[int]):
    """Keeps only groups used by the data, renumbers them and computes tiles. Returns (new_groups, old->new)."""
    remap, result = {}, []
    for old in sorted(used_groups):
        group = groups[old]
        remap[old] = len(result)
        result.append({**group, "tile": tile_key(group["lat"], group["lon"])})
    return result, remap


def stations_json(groups: list[dict], stations: list[tuple[str, str, int]]) -> dict:
    def rounded(value):
        return None if value is None else round(value, COORDINATE_DECIMALS)
    return {
        "groupColumns": ["name", "lat", "lon", "minTransfer", "tile", "weight", "category"],
        "groups": [[g["name"], rounded(g["lat"]), rounded(g["lon"]), g["minTransfer"], g["tile"], round(g["weight"]),
                    g["category"]] for g in groups],
        "stationColumns": ["eva", "name", "group"],
        "stations": [list(s) for s in stations],
    }

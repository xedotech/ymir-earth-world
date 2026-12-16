"""Rebuild a candidate USCRN snapshot without modifying installed data."""

import argparse
import hashlib
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.request import urlopen

BASE = "https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/"
# Station coordinates and elevations in feet from NOAA's station listing.
SITES = {
    "92826": ("FL_Everglades_City_5_NE", 25.90, -81.32, 4),
    "54808": ("IL_Champaign_9_SW", 40.05, -88.37, 700),
}
START = datetime(2026, 6, 1, tzinfo=UTC)
HOURS = 30 * 24


def extract(body: bytes, station: str) -> dict:
    name, lat, lon, elevation = SITES[station]
    window = []
    for line in body.decode("ascii").splitlines():
        fields = line.split()
        if not fields:
            continue
        if len(fields) < 15:
            raise ValueError("Short NOAA record")
        end = datetime.strptime(fields[1] + fields[2], "%Y%m%d%H%M").replace(tzinfo=UTC)
        if not START < end <= START + timedelta(hours=HOURS):
            continue
        if end != START + timedelta(hours=len(window) + 1):
            raise ValueError("Gaps, duplicate or out-of-order UTC readings")
        if fields[0] != station or (float(fields[6]), float(fields[7])) != (lon, lat):
            raise ValueError("Station identity or coordinates changed")
        if fields[14] != "0" or int(fields[13]) < 0:
            raise ValueError("Missing, negative or flagged solar radiation")
        window.append(line)
    if len(window) != HOURS:
        raise ValueError("Incomplete month")
    return {
        "station_id": station,
        "station_name": name.replace("_", " "),
        "latitude": lat,
        "longitude": lon,
        "elevation_ft": elevation,
        "metadata_url": "https://www.ncei.noaa.gov/access/crn/station-listing",
        "source_url": f"{BASE}2026/CRNH0203-2026-{name}.txt",
        "format_url": BASE + "README.txt",
        "source_window_sha256": hashlib.sha256(("\n".join(window) + "\n").encode()).hexdigest(),
        "first_start_utc": "2026-06-01T00:00:00Z",
        "end_exclusive_utc": "2026-07-01T00:00:00Z",
        "interval_minutes": 60,
        "unit": "W/m^2",
        "quality_flag": 0,
        "ghi": [int(line.split()[13]) for line in window],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    stations = {}
    for station, (name, *_) in SITES.items():
        url = f"{BASE}2026/CRNH0203-2026-{name}.txt"
        with urlopen(url, timeout=35) as response:
            stations[station] = extract(response.read(), station)
    snapshot = json.dumps(stations, sort_keys=True, separators=(",", ":")).encode()
    with args.output.open("xb") as out:
        out.write(snapshot)
    print(hashlib.sha256(snapshot).hexdigest(), args.output)


if __name__ == "__main__":
    main()

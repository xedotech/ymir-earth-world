"""Pin the verified observations and comparison data for the San Francisco tide replay."""

from __future__ import annotations

import hashlib
import json
import math
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

STATION = "9414290"
FIT_START, FIT_END = date(2025, 1, 1), date(2025, 3, 31)
TEST_START, TEST_END = date(2025, 4, 1), date(2025, 4, 14)
CONSTITUENTS = ("M2", "S2", "N2", "K1", "O1", "M4")
DATA_API = "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter"
HARMONICS_API = (
    f"https://api.tidesandcurrents.noaa.gov/mdapi/prod/webapi/stations/{STATION}"
    "/harcon.json?units=metric"
)
OUTPUT = Path(__file__).resolve().parents[1] / "src/ymir/data/sf_tide_replay.json"


def fetch(url: str) -> tuple[dict, dict[str, str]]:
    with urlopen(url, timeout=45) as response:
        body = response.read()
    data = json.loads(body)
    if "error" in data:
        raise ValueError(data["error"])
    return data, {"url": url, "sha256": hashlib.sha256(body).hexdigest()}


def hourly_series(start: date, end: date, product: str) -> tuple[dict, list[float], dict]:
    measured = product == "hourly_height"
    parameters = {
        "product": product,
        "station": STATION,
        "datum": "MSL",
        "units": "metric",
        "time_zone": "gmt",
        "format": "json",
        "application": "ymir-world",
        "begin_date": start.strftime("%Y%m%d"),
        "end_date": end.strftime("%Y%m%d"),
    }
    if not measured:
        parameters["interval"] = "h"
    payload, source = fetch(f"{DATA_API}?{urlencode(parameters)}")
    rows = payload["data" if measured else "predictions"]
    first = datetime.combine(start, datetime.min.time(), tzinfo=UTC)
    expected = [(first + timedelta(hours=i)).strftime("%Y-%m-%d %H:%M")
                for i in range(((end - start).days + 1) * 24)]
    if [row["t"] for row in rows] != expected:
        raise ValueError(f"{product} has incomplete or misaligned UTC timestamps")
    if measured and any(row.get("f") != "0,0" for row in rows):
        raise ValueError("The pinned verified window contains flagged gauge readings")
    values = [float(row["v"]) for row in rows]
    if not all(math.isfinite(v) for v in values):
        raise ValueError(f"{product} includes a non-finite reading")
    return payload.get("metadata", {}), values, source


def main() -> None:
    station, fit, fit_source = hourly_series(FIT_START, FIT_END, "hourly_height")
    station_check, measured, measured_source = hourly_series(TEST_START, TEST_END, "hourly_height")
    _, predicted, predicted_source = hourly_series(TEST_START, TEST_END, "predictions")
    if station != station_check or station.get("id") != STATION:
        raise ValueError("NOAA station identity did not match across measurement windows")
    harmonics, harmonic_source = fetch(HARMONICS_API)
    available = {row["name"]: float(row["speed"]) for row in harmonics["HarmonicConstituents"]}
    snapshot = {
        "station": station,
        "datum": "MSL",
        "unit": "m",
        "interval_hours": 1,
        "fit_start_utc": FIT_START.isoformat(),
        "fit_end_utc": FIT_END.isoformat(),
        "holdout_start_utc": TEST_START.isoformat(),
        "holdout_end_utc": TEST_END.isoformat(),
        "harmonic_speed_deg_per_hour": {name: available[name] for name in CONSTITUENTS},
        "fit_m": fit,
        "measured_m": measured,
        "noaa_prediction_m": predicted,
        "sources": {
            "fit": fit_source,
            "holdout": measured_source,
            "noaa_prediction": predicted_source,
            "constituent_speeds": harmonic_source,
        },
    }
    OUTPUT.write_text(json.dumps(snapshot, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    print(f"{OUTPUT}: {len(fit)} fit hours and {len(measured)} held-out hours")


if __name__ == "__main__":
    main()

"""Real-Earth Twin Engine — Real-District OSM 3D Silhouettes, Copernicus DEM, Open-Meteo Weather & ESRI Imagery."""

from __future__ import annotations

import copy
import json
import logging
import math
import re
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Any

import httpx

from ymir.engines.environment import EARTH_LOCATIONS, custom_location

LOGGER = logging.getLogger(__name__)

_DATA_DIR = Path(__file__).resolve().parents[1] / "data"
_CURATED_DISTRICT_CACHE: dict[str, dict[str, Any]] = {}

OVERPASS_MIRRORS: tuple[str, ...] = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://lz4.overpass-api.de/api/interpreter",
)
OSM_V06_MAP_URL = "https://api.openstreetmap.org/api/0.6/map.json"

ROAD_WIDTHS_M: dict[str, float] = {
    "motorway": 14.0,
    "trunk": 13.0,
    "primary": 11.5,
    "primary_link": 8.0,
    "secondary": 10.0,
    "tertiary": 8.5,
    "residential": 7.0,
    "unclassified": 7.5,
    "living_street": 5.5,
    "busway": 6.5,
    "service": 5.0,
    "pedestrian": 7.0,
    "footway": 3.2,
    "steps": 3.0,
    "path": 2.8,
}

FEATURED_DISTRICTS: list[dict[str, Any]] = [
    {
        "district_id": "sf_embarcadero",
        "name": "San Francisco — Embarcadero & Ferry Building",
        "lat": 37.7953,
        "lon": -122.3942,
        "radius_m": 340,
        "tagline": "1898 Ferry Building & Clock Tower, Harry Bridges Plaza, F-Market Streetcars, One Market, Hyatt Regency & Bayfront Microgrid",
    },
    {
        "district_id": "london_southbank",
        "name": "London — South Bank & Thames Embankment",
        "lat": 51.5033,
        "lon": -0.1195,
        "radius_m": 310,
        "tagline": "Thames Waterfront Civic Plaza, Queen's Walk, 3.5 GHz 5G FDTD Link Mast & Cardiopulmonary Biometeorology Pod",
    },
    {
        "district_id": "tokyo_shibuya",
        "name": "Tokyo — Shibuya Crossing & Station Valley",
        "lat": 35.6595,
        "lon": 139.7004,
        "radius_m": 300,
        "tagline": "Shibuya Scramble Crossing, Hachiko Forecourt, Dogenzaka Incline DEM & 66 kV Urban Feeder",
    },
    {
        "district_id": "lagos_victoria_island",
        "name": "Lagos — Victoria Island Coastal District",
        "lat": 6.4302,
        "lon": 3.4196,
        "radius_m": 320,
        "tagline": "Ahmadu Bello Way Atlantic Coastline, Adeola Odeku Commercial Grid & Tropical 31°C LFP Microgrid",
    },
    {
        "district_id": "sydney_harbour",
        "name": "Sydney — Circular Quay & Harbourfront",
        "lat": -33.8614,
        "lon": 151.2108,
        "radius_m": 310,
        "tagline": "Circular Quay Harbourfront, Enterable Harbour Science Pavilion, 2D CFD Wind Tunnel & Aerodynamics Rig",
    },
    {
        "district_id": "saopaulo_paulista",
        "name": "São Paulo — Avenida Paulista Civic Ridge",
        "lat": -23.5614,
        "lon": -46.6559,
        "radius_m": 310,
        "tagline": "Avenida Paulista High-Rise Corridor (815 m DEM), Paulista Engineering Pavilion, Structural FEA & 6-Bus OPF",
    },
]

GLOBAL_PLACES: list[dict[str, Any]] = [
    {"name": "San Francisco — Embarcadero & Ferry Building, USA", "lat": 37.7953, "lon": -122.3942, "location_id": None, "district_id": "sf_embarcadero"},
    {"name": "London — South Bank & Thames Embankment, UK", "lat": 51.5033, "lon": -0.1195, "location_id": "london", "district_id": "london_southbank"},
    {"name": "Tokyo — Shibuya Crossing & Station Valley, Japan", "lat": 35.6595, "lon": 139.7004, "location_id": "tokyo", "district_id": "tokyo_shibuya"},
    {"name": "Lagos — Victoria Island Coastal District, Nigeria", "lat": 6.4302, "lon": 3.4196, "location_id": "lagos", "district_id": "lagos_victoria_island"},
    {"name": "Sydney — Circular Quay & Harbourfront, Australia", "lat": -33.8614, "lon": 151.2108, "location_id": None, "district_id": "sydney_harbour"},
    {"name": "São Paulo — Avenida Paulista Civic Ridge, Brazil", "lat": -23.5614, "lon": -46.6559, "location_id": None, "district_id": "saopaulo_paulista"},
    {"name": "London, UK", "lat": 51.5007, "lon": -0.1246, "location_id": "london"},
    {"name": "Tokyo, Japan", "lat": 35.6812, "lon": 139.7671, "location_id": "tokyo"},
    {"name": "New York, USA", "lat": 40.7061, "lon": -74.0088, "location_id": None},
    {"name": "Paris, France", "lat": 48.8566, "lon": 2.3522, "location_id": None},
    {"name": "Zurich, Switzerland", "lat": 47.3769, "lon": 8.5417, "location_id": None},
    {"name": "Singapore", "lat": 1.2834, "lon": 103.8607, "location_id": None},
    {"name": "Sydney, Australia", "lat": -33.8568, "lon": 151.2153, "location_id": None},
    {"name": "Dubai, UAE", "lat": 25.1972, "lon": 55.2744, "location_id": None},
    {"name": "Mumbai, India", "lat": 19.0760, "lon": 72.8777, "location_id": "mumbai"},
    {"name": "Nairobi, Kenya", "lat": -1.2921, "lon": 36.8219, "location_id": "nairobi"},
    {"name": "Lagos, Nigeria", "lat": 6.4281, "lon": 3.4219, "location_id": "lagos"},
    {"name": "Kano, Nigeria", "lat": 12.0022, "lon": 8.5920, "location_id": "kano"},
    {"name": "Abuja, Nigeria", "lat": 9.0765, "lon": 7.3986, "location_id": "abuja"},
    {"name": "Riyadh, Saudi Arabia", "lat": 24.7136, "lon": 46.6753, "location_id": "riyadh"},
    {"name": "Phoenix, USA", "lat": 33.4484, "lon": -112.0740, "location_id": "phoenix"},
    {"name": "Reykjavik, Iceland", "lat": 64.1466, "lon": -21.9426, "location_id": "reykjavik"},
    {"name": "Accra, Ghana", "lat": 5.6037, "lon": -0.1870, "location_id": None},
    {"name": "Johannesburg, South Africa", "lat": -26.2041, "lon": 28.0473, "location_id": None},
    {"name": "Cairo, Egypt", "lat": 30.0444, "lon": 31.2357, "location_id": None},
    {"name": "Seoul, South Korea", "lat": 37.5665, "lon": 126.9780, "location_id": None},
    {"name": "Berlin, Germany", "lat": 52.5200, "lon": 13.4050, "location_id": None},
    {"name": "Sao Paulo, Brazil", "lat": -23.5505, "lon": -46.6333, "location_id": None},
]

_SITE_TWIN_TTL_S = 300
_DEGRADED_TWIN_TTL_S = 30
_SITE_TWIN_CACHE_LIMIT = 128
_SITE_TWIN_CACHE: dict[tuple[float, float, int], tuple[float, dict[str, Any]]] = {}
_SITE_TWIN_CACHE_LOCK = Lock()
_TILE_CACHE: dict[tuple[int, int, int], bytes] = {}
_GEOCODE_CACHE: dict[str, list[dict[str, Any]]] = {}


def _load_curated_district_snapshot(district_id: str) -> dict[str, Any] | None:
    if district_id in _CURATED_DISTRICT_CACHE:
        return copy.deepcopy(_CURATED_DISTRICT_CACHE[district_id])
    snap_path = _DATA_DIR / f"{district_id}_district.json"
    if snap_path.exists():
        _CURATED_DISTRICT_CACHE[district_id] = json.loads(snap_path.read_text(encoding="utf-8"))
        return copy.deepcopy(_CURATED_DISTRICT_CACHE[district_id])
    return None


def _cache_site_twin(key: tuple[float, float, int], twin: dict[str, Any]) -> None:
    complete = (
        twin["weather_live"]
        and twin.get("weather_model_time_utc") is not None
        and twin.get("dem") is not None
        and twin.get("osm_query_half_span_m", twin["radius_m"]) == twin["radius_m"]
    )
    ttl = _SITE_TWIN_TTL_S if complete else _DEGRADED_TWIN_TTL_S
    with _SITE_TWIN_CACHE_LOCK:
        _SITE_TWIN_CACHE.pop(key, None)
        if len(_SITE_TWIN_CACHE) >= _SITE_TWIN_CACHE_LIMIT:
            _SITE_TWIN_CACHE.pop(next(iter(_SITE_TWIN_CACHE)))
        _SITE_TWIN_CACHE[key] = (monotonic() + ttl, twin)


def _source_time_utc(value: object, *, assume_utc: bool = False) -> str | None:
    if not isinstance(value, str) or "T" not in value:
        return None
    try:
        stamp = datetime.fromisoformat(value)
    except ValueError:
        return None
    if stamp.tzinfo is None:
        if not assume_utc:
            return None
        stamp = stamp.replace(tzinfo=UTC)
    return stamp.astimezone(UTC).isoformat().replace("+00:00", "Z")


def latlon_to_local_m(lat: float, lon: float, origin_lat: float, origin_lon: float) -> tuple[float, float]:
    """Local flat-Earth metric projection around origin (East=+X, South=+Z for Three.js)."""
    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * max(0.15, math.cos(math.radians(origin_lat)))
    dx = (lon - origin_lon) * m_per_deg_lon
    dz = -(lat - origin_lat) * m_per_deg_lat
    return round(dx, 2), round(dz, 2)


def _tile_center_offset_m(lat: float, lon: float, zoom: int) -> tuple[float, float, float]:
    """Compute exact Web Mercator tile ground span and center offset (dx_m, dz_m) relative to (lat, lon)."""
    z = max(10, min(18, int(zoom)))
    lat_c = max(-85.0, min(85.0, float(lat)))
    lat_rad = math.radians(lat_c)
    n = 2.0 ** z
    xf = (lon + 180.0) / 360.0 * n
    yf = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    xtile = math.floor(xf)
    ytile = math.floor(yf)
    span_m = 40075016.686 * max(0.15, math.cos(lat_rad)) / n
    # Tile center is at (xtile + 0.5, ytile + 0.5); origin is at (xf, yf)
    dx_m = (xtile + 0.5 - xf) * span_m
    dz_m = (ytile + 0.5 - yf) * span_m
    return round(span_m, 2), round(dx_m, 2), round(dz_m, 2)


def _polygon_area_m2(pts: list[list[float]]) -> float:
    if len(pts) < 3:
        return 0.0
    s = 0.0
    for i in range(len(pts)):
        x1, z1 = pts[i]
        x2, z2 = pts[(i + 1) % len(pts)]
        s += x1 * z2 - x2 * z1
    return abs(s) * 0.5


def geocode_place(query: str) -> list[dict[str, Any]]:
    """Resolve any Earth city, district, landmark, or 'lat, lon' coordinate pair cleanly."""
    q = query.strip()
    if not q:
        return GLOBAL_PLACES[:10]

    coord_m = re.match(r"^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$", q)
    if coord_m:
        lat = max(-85.0, min(85.0, float(coord_m.group(1))))
        lon = max(-180.0, min(180.0, float(coord_m.group(2))))
        return [{"name": f"GPS ({lat:.4f}°, {lon:.4f}°)", "lat": lat, "lon": lon, "source": "direct_gps"}]

    ql = q.lower()
    if ql in _GEOCODE_CACHE:
        return _GEOCODE_CACHE[ql]

    local_hits = [
        p
        for p in GLOBAL_PLACES
        if ql in p["name"].lower()
        or (ql in {"embarcadero", "ferry building", "sf"} and p.get("district_id") == "sf_embarcadero")
        or (ql in {"south bank", "southbank", "thames", "waterloo"} and p.get("district_id") == "london_southbank")
        or (ql in {"shibuya", "scramble"} and p.get("district_id") == "tokyo_shibuya")
        or (ql in {"victoria island", "ahmadu bello", "adeola odeku"} and p.get("district_id") == "lagos_victoria_island")
        or (ql in {"circular quay", "sydney harbour", "opera house"} and p.get("district_id") == "sydney_harbour")
        or (ql in {"paulista", "avenida paulista", "masp"} and p.get("district_id") == "saopaulo_paulista")
    ]
    if local_hits:
        res = [{**h, "source": "ymir_atlas"} for h in local_hits[:5]]
        _GEOCODE_CACHE[ql] = res
        return res

    try:
        r = httpx.get(
            "https://nominatim.openstreetmap.org/search",
            params={"q": q, "format": "json", "limit": 5},
            headers={"User-Agent": "YmirWorld/1.0 (https://github.com/xedotech/ymir-earth-world)"},
            timeout=4.5,
        )
        if r.status_code == 200:
            items = r.json()
            if isinstance(items, list) and items:
                out = [
                    {
                        "name": str(it.get("display_name", q)).split(",")[0]
                        + (
                            ", " + str(it.get("display_name", "")).split(",")[-1].strip()
                            if "," in str(it.get("display_name", ""))
                            else ""
                        ),
                        "lat": float(it["lat"]),
                        "lon": float(it["lon"]),
                        "source": "osm_nominatim_live",
                    }
                    for it in items
                ]
                _GEOCODE_CACHE[ql] = out
                return out
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        LOGGER.debug("Nominatim geocode fallback: %s", exc)

    return []


def _synthetic_fallback_city_block(lat: float, lon: float) -> tuple[list[dict[str, Any]], list[list[list[float]]], list[dict[str, Any]]]:
    """Deterministic fallback metric city-block geometry clearly marked osm_live=False when Overpass is unavailable."""
    seed = abs(round(lat * 1000) * 73856093 ^ round(lon * 1000) * 19349663)
    buildings: list[dict[str, Any]] = []
    offsets = [
        (-52, -48, 22, 16), (-18, -50, 26, 18), (24, -46, 20, 22), (56, -42, 18, 16),
        (-54, -8, 18, 22), (34, -4, 24, 20), (62, -6, 16, 18),
        (-48, 38, 24, 16), (-10, 42, 28, 18), (30, 40, 22, 16), (60, 38, 18, 18),
    ]
    for i, (cx, cz, w, d) in enumerate(offsets):
        h = 10.0 + ((seed + i * 37) % 34)
        hw, hd = w * 0.5, d * 0.5
        poly = [[cx - hw, cz - hd], [cx + hw, cz - hd], [cx + hw, cz + hd], [cx - hw, cz + hd]]
        area = round(w * d, 1)
        buildings.append(
            {
                "id": f"block_{i + 1}",
                "kind": "commercial" if h > 22 else "building",
                "archetype": "glass_tower" if h > 28 else ("historic_brick" if i % 3 == 0 else "civic_midrise"),
                "roof_shape": "flat",
                "height_m": round(h, 1),
                "min_height_m": 0.0,
                "footprint_m2": area,
                "rooftop_kwp": 0.0,
                "polygon_m": poly,
                "center_m": [float(cx), float(cz)],
            }
        )
    roads = [
        [[-95.0, -24.0], [95.0, -24.0]],
        [[-95.0, 22.0], [95.0, 22.0]],
        [[-2.0, -95.0], [-2.0, 95.0]],
        [[46.0, -95.0], [46.0, 95.0]],
    ]
    roads_typed = [
        {"id": f"rd_fb_{i}", "name": f"Street {i + 1}", "highway": "primary" if i < 2 else "secondary", "width_m": 10.5, "lanes": 2, "oneway": False, "points_m": rd}
        for i, rd in enumerate(roads)
    ]
    return buildings, roads, roads_typed


def _fetch_live_weather(lat: float, lon: float, fallback_loc: Any) -> dict[str, Any]:
    weather = {
        "elevation_m": fallback_loc.altitude_m,
        "ambient_temp_C": fallback_loc.ambient_temp_mean_C,
        "relative_humidity_pct": fallback_loc.relative_humidity_pct,
        "wind_speed_m_s": fallback_loc.wind_speed_m_s,
        "shortwave_radiation_W_m2": 620.0,
        "surface_pressure_hpa": 1013.25,
        "precipitation_mm": 0.0,
        "cloud_cover_pct": 22.0,
        "weather_live": False,
        "weather_model_time_utc": None,
        "weather_model_interval_s": None,
    }
    try:
        r_w = httpx.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": lat,
                "longitude": lon,
                "timezone": "UTC",
                "current": "temperature_2m,relative_humidity_2m,wind_speed_10m,shortwave_radiation,surface_pressure,precipitation,cloud_cover",
            },
            timeout=4.0,
        )
        if r_w.status_code == 200:
            wjson = r_w.json()
            cur = wjson["current"]
            current_weather = {
                "ambient_temp_C": round(float(cur["temperature_2m"]), 2),
                "relative_humidity_pct": round(float(cur["relative_humidity_2m"]), 1),
                "wind_speed_m_s": round(float(cur["wind_speed_10m"]) / 3.6, 2),
                "shortwave_radiation_W_m2": round(float(cur["shortwave_radiation"]), 1),
                "surface_pressure_hpa": round(float(cur["surface_pressure"]), 1),
                "precipitation_mm": round(float(cur["precipitation"]), 2),
                "cloud_cover_pct": round(float(cur["cloud_cover"]), 1),
            }
            elevation = round(float(wjson.get("elevation", weather["elevation_m"])), 1)
            if all(math.isfinite(v) for v in current_weather.values()) and math.isfinite(elevation):
                interval = cur.get("interval")
                weather.update(
                    current_weather,
                    elevation_m=elevation,
                    weather_live=True,
                    weather_model_time_utc=_source_time_utc(
                        cur.get("time"), assume_utc=wjson.get("utc_offset_seconds", 0) == 0
                    ),
                    weather_model_interval_s=interval if type(interval) is int and interval > 0 else None,
                )
    except (httpx.HTTPError, TypeError, ValueError, KeyError) as exc:
        LOGGER.debug("Site twin Open-Meteo fallback: %s", exc)
    return weather


def _fetch_dem_grid(lat: float, lon: float, half_span_m: float = 240.0, grid_n: int = 5) -> dict[str, Any] | None:
    """Sample a real Copernicus GLO-90 DEM elevation grid around any GPS point via Open-Meteo."""
    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * max(0.15, math.cos(math.radians(lat)))
    dlat = half_span_m / m_per_deg_lat
    dlon = half_span_m / m_per_deg_lon
    lats, lons = [], []
    for r_i in range(grid_n):
        la = (lat + dlat) - (2.0 * dlat) * (r_i / (grid_n - 1))
        for c_i in range(grid_n):
            lo = (lon - dlon) + (2.0 * dlon) * (c_i / (grid_n - 1))
            lats.append(round(la, 6))
            lons.append(round(lo, 6))
    try:
        vals: list[float] = []
        chunk_size = 90
        for start in range(0, len(lats), chunk_size):
            r = httpx.get(
                "https://api.open-meteo.com/v1/elevation",
                params={
                    "latitude": ",".join(str(x) for x in lats[start : start + chunk_size]),
                    "longitude": ",".join(str(x) for x in lons[start : start + chunk_size]),
                },
                timeout=6.0,
            )
            if r.status_code != 200:
                return None
            chunk_vals = r.json().get("elevation", [])
            if not isinstance(chunk_vals, list):
                return None
            vals.extend(float(v) for v in chunk_vals)
        if len(vals) == grid_n * grid_n and all(math.isfinite(v) for v in vals):
            return {
                "grid_n": grid_n,
                "width_m": round(half_span_m * 2.0, 2),
                "depth_m": round(half_span_m * 2.0, 2),
                "center_m": [0.0, 0.0],
                "elevation_m": [vals[i * grid_n : (i + 1) * grid_n] for i in range(grid_n)],
            }
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        LOGGER.debug("DEM grid fetch skipped: %s", exc)
    return None


def _is_clear_of_buildings(
    px: float, pz: float, buildings: list[dict[str, Any]], pad_m: float = 3.0
) -> bool:
    for b in buildings:
        cx, cz = b.get("center_m", [0.0, 0.0])
        radius_m = math.sqrt(max(12.0, float(b.get("footprint_m2", 40.0))) / math.pi)
        if math.hypot(px - float(cx), pz - float(cz)) < radius_m + pad_m:
            return False
    return True


def _pick_open_anchor(
    preferred: list[tuple[float, float]],
    buildings: list[dict[str, Any]],
    existing: list[list[float]],
    min_sep_m: float = 14.0,
) -> list[float]:
    ring_candidates: list[tuple[float, float]] = list(preferred)
    for r in (16.0, 26.0, 38.0, 52.0):
        for deg in (25, 110, 200, 290, 65, 155, 245, 335):
            rad = math.radians(deg)
            ring_candidates.append((round(r * math.cos(rad), 1), round(r * math.sin(rad), 1)))

    for cx, cz in ring_candidates:
        if _is_clear_of_buildings(cx, cz, buildings) and all(
            math.hypot(cx - ex[0], cz - ex[1]) >= min_sep_m for ex in existing
        ):
            return [round(float(cx), 2), round(float(cz), 2)]

    for cx, cz in ring_candidates:
        if all(math.hypot(cx - ex[0], cz - ex[1]) >= min_sep_m * 0.7 for ex in existing):
            return [round(float(cx), 2), round(float(cz), 2)]

    return [12.0, 12.0]


def _build_live_osm_stations_and_route(
    lat: float,
    lon: float,
    weather: dict[str, Any],
    mapped_buildings: list[dict[str, Any]],
    roads_typed: list[dict[str, Any]],
    total_rooftop_kwp: float,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Attach multi-domain solver stations and eye-level waypoints when OSM buildings exist."""
    if not mapped_buildings:
        return (
            [],
            [
                {
                    "id": "wp_start",
                    "label": "District Origin",
                    "pos_m": [-16.0, 22.0],
                    "look_m": [12.0, 12.0],
                    "note": "Eye-level district entry.",
                }
            ],
        )

    road_points: list[tuple[float, float]] = []
    for rd in sorted(roads_typed, key=lambda r: len(r.get("points_m", [])), reverse=True):
        pts = rd.get("points_m", [])
        if len(pts) >= 2:
            mid = pts[len(pts) // 2]
            if abs(mid[0]) <= 75.0 and abs(mid[1]) <= 75.0:
                road_points.append((float(mid[0]), float(mid[1])))

    hero_bldg = max(
        mapped_buildings,
        key=lambda b: (float(b.get("height_m", 0.0)), float(b.get("footprint_m2", 0.0))),
    )
    hcx, hcz = hero_bldg.get("center_m", [0.0, 0.0])
    hero_h = float(hero_bldg.get("height_m", 12.0))
    hero_r = math.sqrt(max(12.0, float(hero_bldg.get("footprint_m2", 60.0))) / math.pi)
    vec_len = math.hypot(-float(hcx), -float(hcz))
    ux, uz = ((-float(hcx) / vec_len, -float(hcz) / vec_len) if vec_len > 1e-3 else (1.0, 0.0))
    hero_sidewalk = (float(hcx) + ux * (hero_r + 6.0), float(hcz) + uz * (hero_r + 6.0))

    mat_id = (
        "steel_304"
        if hero_bldg.get("archetype") in ("glass_tower", "modern_grid_tower")
        else "reinforced_concrete_c40"
    )
    hero_label = str(hero_bldg.get("name") or f"OSM Structure #{hero_bldg.get('osm_id', 'primary')}")
    tip_load_n = max(4500.0, min(42000.0, round(hero_h * 380.0, 1)))

    elev_m = float(weather.get("elevation_m", 10.0))
    amb_t = float(weather.get("ambient_temp_C", 20.0))
    rh_pct = float(weather.get("relative_humidity_pct", 65.0))
    wind_ms = float(weather.get("wind_speed_m_s", 3.5))
    site_label = f"GPS ({lat:.4f}°, {lon:.4f}°)"

    placed: list[list[float]] = []
    pos_microgrid = _pick_open_anchor([(12.0, 12.0), *road_points[:2]], mapped_buildings, placed)
    placed.append(pos_microgrid)
    pos_struct = _pick_open_anchor([hero_sidewalk, (22.0, -14.0)], mapped_buildings, placed)
    placed.append(pos_struct)
    pos_5g = _pick_open_anchor([*road_points[1:4], (-22.0, 16.0)], mapped_buildings, placed)
    placed.append(pos_5g)
    pos_aero = _pick_open_anchor([(28.0, 18.0), *road_points[:3], (-16.0, -28.0)], mapped_buildings, placed)
    placed.append(pos_aero)
    pos_cardio = _pick_open_anchor([*road_points[2:5], (-28.0, -10.0)], mapped_buildings, placed)
    placed.append(pos_cardio)

    clothing_clo = 1.05 if amb_t < 15.0 else (0.55 if amb_t > 26.0 else 0.8)
    stations = [
        {
            "id": "station_site_microgrid",
            "name": "District Rooftop & Plaza Solar Microgrid Station",
            "short_label": "Microgrid BESS",
            "pos_m": pos_microgrid,
            "pack_id": "energy_microgrid",
            "secondary_pack_id": "battery_electrochem",
            "spec": {
                "location_id": f"custom_{lat:.2f}_{lon:.2f}",
                "location_name": site_label,
                "latitude": lat,
                "longitude": lon,
                "altitude_m": max(0.0, min(8000.0, elev_m)),
                "ambient_temp_C": max(-20.0, min(55.0, amb_t)),
                "wind_speed_m_s": max(0.5, wind_ms),
                "pv_kwp": max(10.0, min(350.0, round(total_rooftop_kwp * 0.25, 1))),
                "battery_kwh": max(20.0, min(700.0, round(total_rooftop_kwp * 0.5, 1))),
                "daily_load_kwh": max(30.0, min(900.0, round(total_rooftop_kwp * 0.85, 1))),
                "chemistry": "lfp_cell",
            },
            "description": "Solar PV + LFP storage hub sized from available OSM building footprints.",
            "analytics_hint": "Runs pvlib solar irradiance + 720h blackout dispatch + PyBaMM LFP thermal aging.",
        },
        {
            "id": "station_site_structure",
            "name": f"{hero_label} Q4 Structural Engineering Bay",
            "short_label": "Structural FEA",
            "pos_m": pos_struct,
            "pack_id": "structural_fea_2d",
            "spec": {
                "material_id": mat_id,
                "length_m": 2.4,
                "height_m": 0.36,
                "thickness_m": 0.055,
                "tip_load_N": tip_load_n,
            },
            "description": f"2D plane-stress Q4 bilinear FEM stress rig grounded beside mapped {hero_label} ({hero_h:.1f} m).",
            "analytics_hint": "Verify Von Mises peak stress, cantilever tip deflection, and yield Factor of Safety.",
        },
        {
            "id": "station_site_5g_link",
            "name": "District 3.5 GHz Urban 5G FDTD Link Mast",
            "short_label": "5G FDTD Mast",
            "pos_m": pos_5g,
            "pack_id": "electromagnetics",
            "spec": {
                "frequency_GHz": 3.5,
                "distance_km": 0.85,
                "tx_power_dBm": 41.0,
                "dielectric_eps_r": 4.4,
            },
            "description": "3.5 GHz urban 5G sector mast running 1D Yee-grid Maxwell FDTD propagation & Friis link budget.",
            "analytics_hint": "Inspect dielectric wave propagation, copper skin depth, and Shannon capacity.",
        },
        {
            "id": "station_site_airflow",
            "name": "District Airflow & Brayton Test Rig",
            "short_label": "Aero Rig",
            "pos_m": pos_aero,
            "pack_id": "aerodynamics_thermo",
            "spec": {
                "location_name": site_label,
                "altitude_m": max(0.0, min(18000.0, elev_m)),
                "airspeed_m_s": max(10.0, min(120.0, round(24.0 + wind_ms * 3.0, 1))),
                "angle_of_attack_deg": 5.5,
                "wing_area_m2": 2.2,
                "aspect_ratio": 8.5,
                "chord_m": 0.45,
                "pressure_ratio": 12.0,
            },
            "description": "Prandtl-Glauert finite-wing airfoil & Brayton cycle aerodynamic testbed coupled to local elevation air.",
            "analytics_hint": "Check ISA density, Reynolds number, lift/drag polar, and Brayton efficiency.",
        },
        {
            "id": "station_site_cardio",
            "name": "Street-Level Biometric & ISO 9920 Pod",
            "short_label": "Cardio Pod",
            "pos_m": pos_cardio,
            "pack_id": "human_physiology_cardio",
            "spec": {
                "location_name": site_label,
                "altitude_m": max(0.0, min(8000.0, elev_m)),
                "ambient_temp_C": max(-10.0, min(50.0, amb_t)),
                "relative_humidity_pct": max(10.0, min(100.0, rh_pct)),
                "metabolic_mets": 3.5,
                "hydration_pct": 97.0,
                "clothing_clo": clothing_clo,
            },
            "description": "Active walker 2-element Windkessel cardiovascular + ISO 9920 thermal stress & alveolar PaO2 monitor.",
            "analytics_hint": "Verify arterial blood pressure, core temperature balance, and SpO2 under live weather.",
        },
    ]

    walk_route = [
        {
            "id": "wp_start",
            "label": "District Origin",
            "pos_m": [-16.0, 22.0],
            "look_m": pos_microgrid,
            "note": "Eye-level district entry.",
        },
        {
            "id": "wp_station",
            "label": "District Microgrid Hub",
            "pos_m": [round(pos_microgrid[0] - 8.0, 2), round(pos_microgrid[1] + 5.0, 2)],
            "look_m": pos_microgrid,
            "note": "Inspect solar PV and LFP storage.",
        },
        {
            "id": "wp_structure",
            "label": f"{hero_label} Structural Bay",
            "pos_m": [round(pos_struct[0] - 7.0, 2), round(pos_struct[1] + 6.0, 2)],
            "look_m": pos_struct,
            "note": "Inspect Q4 finite-element structural stress bay.",
        },
        {
            "id": "wp_corridor",
            "label": "5G & Cardiopulmonary Plaza",
            "pos_m": [round(pos_cardio[0] + 6.0, 2), round(pos_cardio[1] + 7.0, 2)],
            "look_m": pos_5g,
            "note": "Survey RF propagation and biometric heat-stress telemetry.",
        },
    ]
    return stations, walk_route


def _fetch_overpass_elements(
    mirror: str, query: str, timeout_s: float = 7.0
) -> tuple[list[dict[str, Any]], str | None] | None:
    try:
        r_osm = httpx.post(
            mirror,
            data={"data": query},
            headers={"User-Agent": "YmirWorld/1.0"},
            timeout=timeout_s,
        )
        if r_osm.status_code == 200:
            payload = r_osm.json()
            elements = payload.get("elements") if isinstance(payload, dict) else None
            if isinstance(elements, list) and not payload.get("remark"):
                metadata = payload.get("osm3s")
                data_time = metadata.get("timestamp_osm_base") if isinstance(metadata, dict) else None
                return elements, _source_time_utc(data_time)
    except (httpx.HTTPError, TypeError, ValueError, KeyError) as exc:
        LOGGER.debug("Overpass mirror %s unavailable: %s", mirror, exc)
    return None


def _parse_osm_elements(
    elements: list[dict[str, Any]], lat: float, lon: float
) -> tuple[
    list[dict[str, Any]],
    list[list[list[float]]],
    list[dict[str, Any]],
    list[dict[str, Any]],
    list[list[list[float]]],
    list[dict[str, Any]],
    list[list[list[float]]],
]:
    buildings: list[dict[str, Any]] = []
    roads: list[list[list[float]]] = []
    roads_typed: list[dict[str, Any]] = []
    trees: list[dict[str, Any]] = []
    water_polygons: list[list[list[float]]] = []
    waterways: list[dict[str, Any]] = []
    green_polygons: list[list[list[float]]] = []
    nodes: dict[int, tuple[float, float]] = {}

    for el in elements:
        if el.get("type") == "node" and "id" in el:
            nlat, nlon = float(el["lat"]), float(el["lon"])
            nodes[int(el["id"])] = (nlat, nlon)
            if el.get("tags", {}).get("natural") == "tree" and len(trees) < 200:
                tx, tz = latlon_to_local_m(nlat, nlon, lat, lon)
                trees.append({"x": tx, "z": tz, "kind": "deciduous"})

    for el in elements:
        if el.get("type") != "way":
            continue
        tags = el.get("tags", {})
        geom = el.get("geometry")
        if isinstance(geom, list) and len(geom) >= 2:
            nds = [
                (float(pt["lat"]), float(pt["lon"]))
                for pt in geom
                if isinstance(pt, dict) and "lat" in pt and "lon" in pt
            ]
        else:
            nds = [nodes[int(nid)] for nid in el.get("nodes", []) if int(nid) in nodes]
        if len(nds) < 2:
            continue
        pts_m = [list(latlon_to_local_m(nlat, nlon, lat, lon)) for nlat, nlon in nds]
        if ("building" in tags or "building:part" in tags) and len(pts_m) >= 3 and len(buildings) < 180:
            if pts_m[0] == pts_m[-1]:
                pts_m = pts_m[:-1]
            area = _polygon_area_m2(pts_m)
            if area < 12.0:
                continue
            h_val = 11.5
            if "height" in tags:
                m_h = re.search(r"(\d+(?:\.\d+)?)", str(tags["height"]))
                if m_h:
                    h_val = max(3.5, min(220.0, float(m_h.group(1))))
            elif "building:levels" in tags:
                m_lv = re.search(r"(\d+(?:\.\d+)?)", str(tags["building:levels"]))
                if m_lv:
                    h_val = max(3.5, min(220.0, float(m_lv.group(1)) * 3.5))
            min_h = 0.0
            if "min_height" in tags:
                m_mh = re.search(r"(\d+(?:\.\d+)?)", str(tags["min_height"]))
                if m_mh:
                    min_h = max(0.0, float(m_mh.group(1)))
            cx = sum(p[0] for p in pts_m) / len(pts_m)
            cz = sum(p[1] for p in pts_m) / len(pts_m)
            mat_tag = str(tags.get("building:material", "")).lower().strip()
            if "brick" in mat_tag or "stone" in mat_tag or "limestone" in mat_tag or "sandstone" in mat_tag or "masonry" in mat_tag:
                archetype = "historic_brick"
            elif "glass" in mat_tag or h_val >= 38.0:
                archetype = "glass_tower"
            elif h_val >= 22.0:
                archetype = "modern_grid_tower"
            else:
                archetype = "civic_midrise"

            if "wood" in mat_tag or "timber" in mat_tag:
                structural_material = "glulam_timber_gl28"
            elif "steel" in mat_tag or "metal" in mat_tag or "glass" in mat_tag or h_val >= 38.0:
                structural_material = "steel_304"
            elif "alumin" in mat_tag:
                structural_material = "al6061_frame"
            else:
                structural_material = "reinforced_concrete_c40"
            buildings.append(
                {
                    "id": f"osm_{el['id']}",
                    "osm_id": int(el["id"]),
                    "kind": str(tags.get("building") or tags.get("building:part") or "yes"),
                    "name": tags.get("name"),
                    "archetype": archetype,
                    "material_tag": mat_tag or None,
                    "structural_material": structural_material,
                    "roof_shape": str(tags.get("roof:shape") or "flat"),
                    "height_m": round(h_val, 1),
                    "min_height_m": round(min_h, 1),
                    "footprint_m2": round(area, 1),
                    "rooftop_kwp": round(area * 0.13, 1),
                    "polygon_m": pts_m[:32],
                    "center_m": [round(cx, 2), round(cz, 2)],
                }
            )
        elif "highway" in tags and len(roads_typed) < 120:
            hw = str(tags["highway"])
            if hw in ROAD_WIDTHS_M:
                pts_c = pts_m[:32]
                roads.append(pts_c)
                roads_typed.append(
                    {
                        "id": f"rd_{el['id']}",
                        "name": tags.get("name"),
                        "highway": hw,
                        "width_m": ROAD_WIDTHS_M[hw],
                        "lanes": 2,
                        "oneway": tags.get("oneway") == "yes",
                        "points_m": pts_c,
                    }
                )
        elif (
            (tags.get("natural") == "water" or tags.get("waterway") == "riverbank")
            and len(pts_m) >= 3
            and len(water_polygons) < 32
        ):
            poly_w = pts_m[:-1] if pts_m[0] == pts_m[-1] else pts_m
            if len(poly_w) >= 3 and _polygon_area_m2(poly_w) >= 24.0:
                water_polygons.append(poly_w[:48])
        elif tags.get("waterway") in ("river", "canal", "stream") and len(waterways) < 32:
            ww = str(tags["waterway"])
            default_w = {"river": 42.0, "canal": 16.0, "stream": 7.0}[ww]
            w_val = default_w
            if "width" in tags:
                m_w = re.search(r"(\d+(?:\.\d+)?)", str(tags["width"]))
                if m_w:
                    w_val = max(4.0, min(90.0, float(m_w.group(1))))
            waterways.append(
                {
                    "id": f"ww_{el['id']}",
                    "name": tags.get("name"),
                    "waterway": ww,
                    "width_m": round(w_val, 1),
                    "points_m": pts_m[:48],
                }
            )
        elif (
            (
                tags.get("leisure") in ("park", "garden", "pitch", "playground")
                or tags.get("landuse") in ("grass", "forest", "meadow", "recreation_ground", "village_green")
                or tags.get("natural") in ("wood", "grassland")
            )
            and len(pts_m) >= 3
            and len(green_polygons) < 36
        ):
            poly_g = pts_m[:-1] if pts_m[0] == pts_m[-1] else pts_m
            if len(poly_g) >= 3 and _polygon_area_m2(poly_g) >= 30.0:
                green_polygons.append(poly_g[:48])
    return buildings, roads, roads_typed, trees, water_polygons, waterways, green_polygons


def fetch_real_earth_site_twin(lat: float, lon: float, radius_m: float = 260.0) -> dict[str, Any]:
    """Fetch real OpenStreetMap 3D buildings/parts, streets, DEM terrain & live Open-Meteo weather for any GPS point."""
    lat = max(-85.0, min(85.0, float(lat)))
    lon = max(-180.0, min(180.0, float(lon)))
    rad = int(max(80, min(400, round(radius_m))))

    # Curated districts have fixed local projection origins; nearby pins resolve fresh via live OSM.
    matched_featured = next(
        (d for d in FEATURED_DISTRICTS if (round(lat, 4), round(lon, 4)) == (d["lat"], d["lon"])),
        None,
    )
    cache_key = (
        (matched_featured["lat"], matched_featured["lon"], matched_featured["radius_m"])
        if matched_featured is not None
        else (round(lat, 5), round(lon, 5), rad)
    )
    with _SITE_TWIN_CACHE_LOCK:
        cached = _SITE_TWIN_CACHE.get(cache_key)
        if cached is not None:
            expires_at, twin = cached
            if expires_at > monotonic():
                return twin
            _SITE_TWIN_CACHE.pop(cache_key)

    base_loc = custom_location(lat, lon)
    for preset in EARTH_LOCATIONS.values():
        if abs(preset.latitude - lat) < 0.25 and abs(preset.longitude - lon) < 0.25:
            base_loc = preset.model_copy(deep=True)
            break

    weather = _fetch_live_weather(lat, lon, base_loc)
    zoom = 16

    if matched_featured is not None:
        snap = _load_curated_district_snapshot(str(matched_featured["district_id"]))
        if snap is not None:
            tile_span_m, off_x, off_z = _tile_center_offset_m(snap["lat"], snap["lon"], zoom)
            buildings = snap["buildings"]
            total_rooftop_area = round(sum(b["footprint_m2"] for b in buildings), 1)
            total_rooftop_kwp = round(sum(b["rooftop_kwp"] for b in buildings), 1)
            twin = {
                **snap,
                **weather,
                "elevation_m": snap.get("elevation_m", weather["elevation_m"]),
                "geometry_source": "curated_osm",
                "building_count": len(buildings),
                "road_count": len(snap.get("roads_typed", [])),
                "total_rooftop_m2": total_rooftop_area,
                "total_rooftop_pv_kwp": total_rooftop_kwp,
                "tile_zoom": zoom,
                "tile_span_m": tile_span_m,
                "tile_offset_m": [off_x, off_z],
                "fetched_at_utc": datetime.now(UTC).isoformat(),
            }
            _cache_site_twin(cache_key, twin)
            return twin

    geometry_source = "synthetic_preview"
    buildings: list[dict[str, Any]] = []
    roads: list[list[list[float]]] = []
    roads_typed: list[dict[str, Any]] = []
    trees: list[dict[str, Any]] = []
    water_polygons: list[list[list[float]]] = []
    waterways: list[dict[str, Any]] = []
    green_polygons: list[list[list[float]]] = []

    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * max(0.15, math.cos(math.radians(lat)))
    dlat = rad / m_per_deg_lat
    dlon = rad / m_per_deg_lon
    bbox = f"{lat - dlat:.6f},{lon - dlon:.6f},{lat + dlat:.6f},{lon + dlon:.6f}"
    query = (
        f"[out:json][timeout:6][bbox:{bbox}];"
        f"("
        f'way["building"];'
        f'way["building:part"];'
        f'way["highway"];'
        f'way["natural"="water"];'
        f'way["waterway"~"river|canal|riverbank"];'
        f'way["leisure"~"park|garden"];'
        f'way["landuse"~"grass|forest|recreation_ground"];'
        f'node["natural"="tree"];'
        f");"
        f"out geom qt;"
    )

    osm_provider_label = "Live OpenStreetMap Overpass API (ODbL)"
    osm_result: tuple[list[dict[str, Any]], str | None] | None = None
    osm_query_half_span_m = rad

    if OVERPASS_MIRRORS:
        osm_result = _fetch_overpass_elements(OVERPASS_MIRRORS[0], query, timeout_s=7.0)

    if osm_result is None:
        rad_v06 = min(rad, 200)
        dlat_v06 = rad_v06 / m_per_deg_lat
        dlon_v06 = rad_v06 / m_per_deg_lon
        bbox_v06 = f"{lon - dlon_v06:.6f},{lat - dlat_v06:.6f},{lon + dlon_v06:.6f},{lat + dlat_v06:.6f}"
        try:
            r_v06 = httpx.get(
                OSM_V06_MAP_URL,
                params={"bbox": bbox_v06},
                headers={"User-Agent": "YmirWorld/1.0", "Accept": "application/json"},
                timeout=15.0,
            )
            if r_v06.status_code == 200:
                payload_v06 = r_v06.json()
                elems_v06 = payload_v06.get("elements") if isinstance(payload_v06, dict) else None
                if isinstance(elems_v06, list):
                    osm_result = (elems_v06, None)
                    osm_query_half_span_m = rad_v06
                    osm_provider_label = "Live OpenStreetMap API v0.6 (ODbL)"
        except (httpx.HTTPError, TypeError, ValueError, KeyError) as exc:
            LOGGER.debug("OSM API v0.6 fallback unavailable: %s", exc)

    if osm_result is None:
        for mirror in OVERPASS_MIRRORS[1:]:
            osm_result = _fetch_overpass_elements(mirror, query, timeout_s=7.0)
            if osm_result is not None:
                break

    osm_data_base_utc = None
    if osm_result is not None:
        osm_elements, osm_data_base_utc = osm_result
        buildings, roads, roads_typed, trees, water_polygons, waterways, green_polygons = _parse_osm_elements(
            osm_elements, lat, lon
        )
        geometry_source = (
            "live_osm"
            if buildings or roads_typed or trees or water_polygons or waterways or green_polygons
            else "no_mapped_features"
        )

    mapped_buildings = buildings if geometry_source == "live_osm" else []
    if geometry_source == "synthetic_preview":
        buildings, roads, roads_typed = _synthetic_fallback_city_block(lat, lon)
        trees = []

    dem_grid = _fetch_dem_grid(lat, lon, half_span_m=float(rad), grid_n=5)
    tile_span_m, off_x, off_z = _tile_center_offset_m(lat, lon, zoom)
    total_rooftop_area = round(sum(b["footprint_m2"] for b in mapped_buildings), 1)
    total_rooftop_kwp = round(sum(b["rooftop_kwp"] for b in mapped_buildings), 1)

    # A multi-domain scenario can be attached only where the provider supplied building footprints.
    inspectable_stations, walk_route = _build_live_osm_stations_and_route(
        lat, lon, weather, mapped_buildings, roads_typed, total_rooftop_kwp
    )

    geometry_notes = {
        "live_osm": (
            osm_provider_label,
            "Available OSM height and level tags are extruded with procedural facades. Missing heights are estimated.",
        ),
        "no_mapped_features": (
            osm_provider_label,
            "The provider returned no renderable map features within its query bounds.",
        ),
        "synthetic_preview": (
            "Generated preview geometry",
            "The map service could not provide a complete response. Buildings and streets shown here are illustrative.",
        ),
    }
    geometry_provenance, geometry_limit = geometry_notes[geometry_source]
    twin = {
        "district_id": None,
        "name": f"GPS Site ({lat:.4f}°, {lon:.4f}°)",
        "lat": round(lat, 5),
        "lon": round(lon, 5),
        "radius_m": rad,
        **weather,
        "geometry_source": geometry_source,
        "osm_live": geometry_source == "live_osm",
        "osm_attribution": geometry_provenance,
        "osm_data_base_utc": osm_data_base_utc,
        "osm_query_half_span_m": osm_query_half_span_m if osm_result is not None else None,
        "dem_attribution": "Copernicus GLO-90 DEM via Open-Meteo" if dem_grid else "Flat sea-level fallback",
        "imagery_attribution": "ESRI World Imagery Aerial Orthophoto (zoom 16)",
        "material_attribution": "CC0 1.0 Poly Haven PBR + original procedural facades",
        "building_count": len(buildings),
        "road_count": len(roads_typed),
        "total_rooftop_m2": total_rooftop_area,
        "total_rooftop_pv_kwp": total_rooftop_kwp,
        "tile_zoom": zoom,
        "tile_span_m": tile_span_m,
        "tile_offset_m": [off_x, off_z],
        "dem": dem_grid,
        "buildings": buildings,
        "roads": roads,
        "roads_typed": roads_typed,
        "trams": [],
        "piers": [],
        "coastline": [],
        "water_polygons": water_polygons,
        "waterways": waterways,
        "green_polygons": green_polygons,
        "trees": trees,
        "walk_route": walk_route,
        "inspectable_stations": inspectable_stations,
        "approximations": [
            {
                "layer": "Building Footprints",
                "source": geometry_provenance,
                "approximation": geometry_limit,
            },
            {
                "layer": "Terrain",
                "source": "Copernicus GLO-90 DEM via Open-Meteo" if dem_grid else "Flat fallback",
                "approximation": (
                    "Coarse 5x5 samples interpolated across the site extent."
                    if dem_grid else "Elevation samples are unavailable. Surface shape is illustrative."
                ),
            },
        ],
        "fetched_at_utc": datetime.now(UTC).isoformat(),
    }
    if geometry_source != "synthetic_preview":
        _cache_site_twin(cache_key, twin)
    return twin


def fetch_satellite_tile_bytes(lat: float, lon: float, zoom: int = 16) -> bytes | None:
    """Fetch real ESRI World Imagery aerial satellite tile JPEG for exact GPS coordinates."""
    z = max(10, min(18, int(zoom)))
    lat_rad = math.radians(max(-85.0, min(85.0, float(lat))))
    n = 2.0 ** z
    xtile = int((lon + 180.0) / 360.0 * n)
    ytile = int((1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n)
    key = (z, xtile, ytile)
    if key in _TILE_CACHE:
        return _TILE_CACHE[key]

    url = f"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{ytile}/{xtile}"
    try:
        r = httpx.get(url, timeout=4.5)
        if r.status_code == 200 and r.content[:2] == b"\xff\xd8":
            _TILE_CACHE[key] = r.content
            return r.content
    except httpx.HTTPError as exc:
        LOGGER.debug("Satellite tile fetch unavailable: %s", exc)
    return None

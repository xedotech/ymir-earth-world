"""Real-Earth Twin Engine — Real-District OSM 3D Silhouettes, Copernicus DEM, Open-Meteo Weather & ESRI Imagery."""

from __future__ import annotations

import copy
import json
import logging
import math
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from ymir.engines.environment import EARTH_LOCATIONS, custom_location

LOGGER = logging.getLogger(__name__)

_DATA_DIR = Path(__file__).resolve().parents[1] / "data"
_CURATED_DISTRICT_CACHE: dict[str, dict[str, Any]] = {}

OVERPASS_MIRRORS: tuple[str, ...] = (
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
)

ROAD_WIDTHS_M: dict[str, float] = {
    "motorway": 14.0,
    "trunk": 13.0,
    "primary": 11.5,
    "primary_link": 8.0,
    "secondary": 10.0,
    "tertiary": 8.5,
    "residential": 7.0,
    "unclassified": 7.5,
    "busway": 6.5,
    "service": 5.0,
    "pedestrian": 7.0,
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

_SITE_TWIN_CACHE: dict[tuple[float, float, int], dict[str, Any]] = {}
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

    return [GLOBAL_PLACES[0]]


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
    }
    try:
        r_w = httpx.get(
            "https://api.open-meteo.com/v1/forecast",
            params={
                "latitude": lat,
                "longitude": lon,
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
                weather.update(current_weather, elevation_m=elevation, weather_live=True)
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
        if len(vals) == grid_n * grid_n:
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
    if cache_key in _SITE_TWIN_CACHE:
        return _SITE_TWIN_CACHE[cache_key]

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
            _SITE_TWIN_CACHE[cache_key] = twin
            return twin

    geometry_source = "synthetic_preview"
    buildings: list[dict[str, Any]] = []
    roads: list[list[list[float]]] = []
    roads_typed: list[dict[str, Any]] = []
    trees: list[dict[str, Any]] = []

    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * max(0.15, math.cos(math.radians(lat)))
    dlat = rad / m_per_deg_lat
    dlon = rad / m_per_deg_lon
    bbox = f"{lat - dlat:.6f},{lon - dlon:.6f},{lat + dlat:.6f},{lon + dlon:.6f}"
    query = (
        f"[out:json][timeout:8][bbox:{bbox}];"
        f"("
        f'way["building"];'
        f'way["building:part"];'
        f'way["highway"];'
        f'node["natural"="tree"];'
        f");"
        f"(._;>;);"
        f"out body;"
    )

    for mirror in OVERPASS_MIRRORS:
        try:
            r_osm = httpx.post(
                mirror,
                data={"data": query},
                headers={"User-Agent": "YmirWorld/1.0"},
                timeout=7.0,
            )
            if r_osm.status_code == 200:
                payload = r_osm.json()
                elements = payload.get("elements") if isinstance(payload, dict) else None
                if not isinstance(elements, list) or payload.get("remark"):
                    continue

                buildings, roads, roads_typed, trees = [], [], [], []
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
                        mat_tag = str(tags.get("building:material", "")).lower()
                        if "brick" in mat_tag:
                            archetype = "historic_brick"
                        elif "glass" in mat_tag or h_val >= 38.0:
                            archetype = "glass_tower"
                        elif h_val >= 22.0:
                            archetype = "modern_grid_tower"
                        else:
                            archetype = "civic_midrise"
                        buildings.append(
                            {
                                "id": f"osm_{el['id']}",
                                "osm_id": int(el["id"]),
                                "kind": str(tags.get("building") or tags.get("building:part") or "yes"),
                                "name": tags.get("name"),
                                "archetype": archetype,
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

                geometry_source = (
                    "live_osm" if buildings or roads_typed or trees else "no_mapped_features"
                )
                break
        except (httpx.HTTPError, TypeError, ValueError, KeyError) as exc:
            LOGGER.debug("Overpass mirror %s unavailable: %s", mirror, exc)

    mapped_buildings = buildings if geometry_source == "live_osm" else []
    if geometry_source == "synthetic_preview":
        buildings, roads, roads_typed = _synthetic_fallback_city_block(lat, lon)
        trees = []

    dem_grid = _fetch_dem_grid(lat, lon, half_span_m=float(rad), grid_n=5)
    tile_span_m, off_x, off_z = _tile_center_offset_m(lat, lon, zoom)
    total_rooftop_area = round(sum(b["footprint_m2"] for b in mapped_buildings), 1)
    total_rooftop_kwp = round(sum(b["rooftop_kwp"] for b in mapped_buildings), 1)

    # A design scenario can be attached only where the provider supplied building footprints.
    inspectable_stations = [
        {
            "id": "station_site_microgrid",
            "name": "District Rooftop & Plaza Solar Microgrid Station",
            "short_label": "Microgrid BESS",
            "pos_m": [12.0, 12.0],
            "pack_id": "energy_microgrid",
            "secondary_pack_id": "battery_electrochem",
            "spec": {
                "location_id": f"custom_{lat:.2f}_{lon:.2f}",
                "location_name": f"GPS ({lat:.4f}°, {lon:.4f}°)",
                "latitude": lat,
                "longitude": lon,
                "altitude_m": weather["elevation_m"],
                "ambient_temp_C": weather["ambient_temp_C"],
                "wind_speed_m_s": weather["wind_speed_m_s"],
                "pv_kwp": max(10.0, min(350.0, round(total_rooftop_kwp * 0.25, 1))),
                "battery_kwh": max(20.0, min(700.0, round(total_rooftop_kwp * 0.5, 1))),
                "daily_load_kwh": max(30.0, min(900.0, round(total_rooftop_kwp * 0.85, 1))),
                "chemistry": "lfp_cell",
            },
            "description": "Illustrative solar PV and storage design estimated from available OSM footprints.",
            "analytics_hint": "Runs pvlib solar irradiance + 720h blackout dispatch + PyBaMM LFP thermal aging.",
        }
    ] if mapped_buildings else []

    walk_route = [
        {"id": "wp_start", "label": "District Origin", "pos_m": [-16.0, 22.0], "look_m": [12.0, 12.0], "note": "Eye-level district entry."},
    ]
    if inspectable_stations:
        walk_route.append(
            {"id": "wp_station", "label": "District Microgrid Hub", "pos_m": [4.0, 16.0], "look_m": [14.0, 12.0], "note": "Inspect the illustrative microgrid design."}
        )

    geometry_notes = {
        "live_osm": (
            "Live OpenStreetMap Overpass API (ODbL)",
            "Available OSM height and level tags are extruded with procedural facades. Missing heights are estimated.",
        ),
        "no_mapped_features": (
            "Live OpenStreetMap Overpass API (ODbL)",
            "The query returned no renderable buildings, roads or trees within the requested area.",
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
                "layer": "Terrain & Imagery",
                "source": "Open-Meteo Copernicus GLO-90 5x5 DEM + ESRI zoom-16 tile",
                "approximation": "Coarse 5x5 DEM grid smoothly interpolated across site radius.",
            },
        ],
        "fetched_at_utc": datetime.now(UTC).isoformat(),
    }
    if geometry_source != "synthetic_preview":
        _SITE_TWIN_CACHE[cache_key] = twin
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

"""District ingestion and validation contract for curated 1:1 meter real-world districts."""

from __future__ import annotations

import math
import re
from datetime import UTC, datetime
from typing import Any

import httpx

from ymir.engines.earth_twin import (
    OVERPASS_MIRRORS,
    ROAD_WIDTHS_M,
    _fetch_dem_grid,
    _polygon_area_m2,
    _tile_center_offset_m,
    latlon_to_local_m,
)
from ymir.packs import PACK_REGISTRY

MATERIAL_ATTRIBUTION = (
    "CC0 1.0 Poly Haven PBR (Asphalt, Concrete, Sandstone, Brick, Pavers, Daylight HDRI) "
    "+ original procedural architectural facade/window shaders"
)


def _is_finite_pair(val: Any) -> bool:
    return (
        isinstance(val, (list, tuple))
        and len(val) == 2
        and all(isinstance(v, (int, float)) and math.isfinite(float(v)) for v in val)
    )


def validate_district_snapshot(data: dict[str, Any]) -> list[str]:
    """Validate that a real-district snapshot satisfies geometric, provenance, and solver contracts."""
    errors: list[str] = []
    required_strings = (
        "district_id",
        "name",
        "osm_snapshot_utc",
        "osm_attribution",
        "dem_attribution",
        "imagery_attribution",
        "material_attribution",
    )
    for field in required_strings:
        val = data.get(field)
        if not isinstance(val, str) or not val.strip():
            errors.append(f"Missing or empty string field '{field}'.")

    lat = data.get("lat")
    lon = data.get("lon")
    radius_m = data.get("radius_m")
    if not isinstance(lat, (int, float)) or not (-85.0 <= float(lat) <= 85.0):
        errors.append("Invalid 'lat' coordinate.")
    if not isinstance(lon, (int, float)) or not (-180.0 <= float(lon) <= 180.0):
        errors.append("Invalid 'lon' coordinate.")
    if not isinstance(radius_m, (int, float)) or float(radius_m) < 100.0:
        errors.append("Invalid 'radius_m' (must be >= 100 m).")
    if data.get("osm_live") is not True:
        errors.append("'osm_live' must be True for curated real-district snapshots.")

    dem = data.get("dem")
    if not isinstance(dem, dict):
        errors.append("Missing 'dem' object.")
    else:
        grid_n = dem.get("grid_n")
        elev = dem.get("elevation_m")
        if not isinstance(grid_n, int) or grid_n < 5:
            errors.append("'dem.grid_n' must be an int >= 5.")
        elif (
            not isinstance(dem.get("width_m"), (int, float))
            or float(dem["width_m"]) <= 0.0
            or not isinstance(dem.get("depth_m"), (int, float))
            or float(dem["depth_m"]) <= 0.0
        ):
            errors.append("'dem.width_m' and 'dem.depth_m' must be positive.")
        elif not isinstance(elev, list) or len(elev) != grid_n:
            errors.append("'dem.elevation_m' must match grid_n rows.")
        else:
            for r_idx, row in enumerate(elev):
                if (
                    not isinstance(row, list)
                    or len(row) != grid_n
                    or not all(isinstance(v, (int, float)) and math.isfinite(float(v)) for v in row)
                ):
                    errors.append(f"'dem.elevation_m[{r_idx}]' must have {grid_n} finite values.")
                    break

    buildings = data.get("buildings")
    if not isinstance(buildings, list) or len(buildings) < 5:
        errors.append("'buildings' must contain at least 5 mapped features.")
    else:
        for idx, b in enumerate(buildings):
            if not isinstance(b, dict) or not b.get("id"):
                errors.append(f"Building[{idx}] missing id.")
                break
            if not isinstance(b.get("height_m"), (int, float)) or float(b["height_m"]) <= 0.0:
                errors.append(f"Building[{idx}] has invalid height_m.")
                break
            if not isinstance(b.get("footprint_m2"), (int, float)) or float(b["footprint_m2"]) <= 0.0:
                errors.append(f"Building[{idx}] has invalid footprint_m2.")
                break
            poly = b.get("polygon_m")
            if not isinstance(poly, list) or len(poly) < 3 or not all(_is_finite_pair(pt) for pt in poly):
                errors.append(f"Building[{idx}] has invalid polygon_m.")
                break
            if not _is_finite_pair(b.get("center_m")):
                errors.append(f"Building[{idx}] has invalid center_m.")
                break

    roads = data.get("roads_typed")
    if not isinstance(roads, list) or len(roads) < 3:
        errors.append("'roads_typed' must contain at least 3 mapped streets.")
    else:
        for idx, rd in enumerate(roads):
            if not isinstance(rd, dict) or not rd.get("id") or not rd.get("highway"):
                errors.append(f"Road[{idx}] missing id or highway.")
                break
            if not isinstance(rd.get("width_m"), (int, float)) or float(rd["width_m"]) <= 0.0:
                errors.append(f"Road[{idx}] has invalid width_m.")
                break
            pts = rd.get("points_m")
            if not isinstance(pts, list) or len(pts) < 2 or not all(_is_finite_pair(pt) for pt in pts):
                errors.append(f"Road[{idx}] has invalid points_m.")
                break

    walk_route = data.get("walk_route")
    if not isinstance(walk_route, list) or len(walk_route) < 2:
        errors.append("'walk_route' must contain at least 2 waypoints.")
    else:
        for idx, wp in enumerate(walk_route):
            if (
                not isinstance(wp, dict)
                or not wp.get("id")
                or not wp.get("label")
                or not wp.get("note")
                or not _is_finite_pair(wp.get("pos_m"))
                or not _is_finite_pair(wp.get("look_m"))
            ):
                errors.append(f"Waypoint[{idx}] fails walk_route schema.")
                break

    stations = data.get("inspectable_stations")
    if not isinstance(stations, list) or len(stations) < 2:
        errors.append("'inspectable_stations' must contain at least 2 solver stations.")
    else:
        for idx, st in enumerate(stations):
            if not isinstance(st, dict):
                errors.append(f"Station[{idx}] must be an object.")
                break
            pack_id = st.get("pack_id")
            if (
                not st.get("id")
                or not st.get("name")
                or not st.get("short_label")
                or not _is_finite_pair(st.get("pos_m"))
                or pack_id not in PACK_REGISTRY
                or not isinstance(st.get("spec"), dict)
                or not st.get("description")
                or not st.get("analytics_hint")
            ):
                errors.append(f"Station[{idx}] fails station/pack contract ('{pack_id}').")
                break

    approximations = data.get("approximations")
    if not isinstance(approximations, list) or len(approximations) < 1:
        errors.append("'approximations' must document layer sources and limits.")
    else:
        for idx, ap in enumerate(approximations):
            if (
                not isinstance(ap, dict)
                or not ap.get("layer")
                or not ap.get("source")
                or not ap.get("approximation")
            ):
                errors.append(f"Approximation[{idx}] missing layer/source/approximation.")
                break

    return errors


def _estimate_building_style(tags: dict[str, Any], footprint_m2: float) -> tuple[float, bool, str]:
    raw_h: float | None = None
    tagged = False
    if "height" in tags:
        m_h = re.search(r"(\d+(?:\.\d+)?)", str(tags["height"]))
        if m_h:
            raw_h = float(m_h.group(1))
            tagged = True
    elif "building:levels" in tags:
        m_lv = re.search(r"(\d+(?:\.\d+)?)", str(tags["building:levels"]))
        if m_lv:
            raw_h = float(m_lv.group(1)) * 3.6
            tagged = True

    btype = str(tags.get("building") or tags.get("building:part") or "yes").lower()
    if raw_h is None:
        if btype in {"commercial", "office", "hotel", "apartments", "train_station"}:
            raw_h = 26.0 if footprint_m2 > 900.0 else 16.0
        elif btype in {"retail", "public", "civic", "university", "hospital"}:
            raw_h = 15.0
        else:
            raw_h = 12.0 if footprint_m2 > 350.0 else 8.5

    height_m = max(3.5, min(260.0, raw_h))
    mat_tag = str(tags.get("building:material", "")).lower()
    if "brick" in mat_tag:
        archetype = "historic_brick"
    elif "glass" in mat_tag or height_m >= 42.0:
        archetype = "glass_tower"
    elif height_m >= 22.0 or btype in {"commercial", "office", "hotel"}:
        archetype = "modern_grid_tower"
    else:
        archetype = "civic_midrise"
    return round(height_m, 1), tagged, archetype


def ingest_live_district_snapshot(
    *,
    district_id: str,
    name: str,
    lat: float,
    lon: float,
    radius_m: int,
    walk_route: list[dict[str, Any]],
    inspectable_stations: list[dict[str, Any]],
    scene_notes: str,
) -> dict[str, Any]:
    """Ingest live OpenStreetMap geometry + Copernicus GLO-90 DEM into a validated snapshot."""
    m_per_deg_lat = 111_320.0
    m_per_deg_lon = 111_320.0 * max(0.15, math.cos(math.radians(lat)))
    dlat = radius_m / m_per_deg_lat
    dlon = radius_m / m_per_deg_lon
    bbox = f"{lat - dlat:.6f},{lon - dlon:.6f},{lat + dlat:.6f},{lon + dlon:.6f}"
    query = (
        f"[out:json][timeout:20][bbox:{bbox}];"
        f"("
        f'way["building"];'
        f'way["building:part"];'
        f'way["highway"];'
        f'node["natural"="tree"];'
        f");"
        f"(._;>;);"
        f"out body;"
    )

    elements: list[dict[str, Any]] | None = None
    osm_attribution = "OpenStreetMap contributors (ODbL) via Overpass API"
    mirror_errors: list[str] = []
    for mirror in OVERPASS_MIRRORS:
        try:
            resp = httpx.post(
                mirror,
                data={"data": query},
                headers={
                    "User-Agent": "YmirWorld/1.0 (district-ingestor)",
                    "Accept": "application/json",
                },
                timeout=25.0,
            )
            if resp.status_code == 200:
                payload = resp.json()
                raw_els = payload.get("elements") if isinstance(payload, dict) else None
                if isinstance(raw_els, list) and not payload.get("remark") and raw_els:
                    elements = raw_els
                    break
                mirror_errors.append(f"{mirror}: empty/remark={payload.get('remark')!r}")
            else:
                mirror_errors.append(f"{mirror}: HTTP {resp.status_code}")
        except (httpx.HTTPError, ValueError) as exc:
            mirror_errors.append(f"{mirror}: {exc}")

    if elements is None:
        osm_bbox = f"{lon - dlon:.6f},{lat - dlat:.6f},{lon + dlon:.6f},{lat + dlat:.6f}"
        try:
            v06 = httpx.get(
                "https://api.openstreetmap.org/api/0.6/map.json",
                params={"bbox": osm_bbox},
                headers={
                    "User-Agent": "YmirWorld/1.0 (district-ingestor)",
                    "Accept": "application/json",
                },
                timeout=20.0,
            )
            if v06.status_code == 200:
                payload = v06.json()
                raw_els = payload.get("elements") if isinstance(payload, dict) else None
                if isinstance(raw_els, list) and raw_els:
                    elements = raw_els
                    osm_attribution = "OpenStreetMap contributors (ODbL) via OSM v0.6 Map API"
                else:
                    mirror_errors.append("api.openstreetmap.org/api/0.6/map.json: empty payload")
            else:
                mirror_errors.append(f"api.openstreetmap.org/api/0.6/map.json: HTTP {v06.status_code}")
        except (httpx.HTTPError, ValueError) as exc:
            mirror_errors.append(f"api.openstreetmap.org/api/0.6/map.json: {exc}")

    if elements is None:
        raise RuntimeError(f"Live OSM ingestion failed for '{district_id}': {'; '.join(mirror_errors)}")

    nodes: dict[int, tuple[float, float]] = {}
    trees: list[dict[str, Any]] = []
    for el in elements:
        if el.get("type") == "node" and "id" in el:
            nlat, nlon = float(el["lat"]), float(el["lon"])
            nodes[int(el["id"])] = (nlat, nlon)
            if el.get("tags", {}).get("natural") == "tree" and len(trees) < 180:
                tx, tz = latlon_to_local_m(nlat, nlon, lat, lon)
                trees.append({"x": tx, "z": tz, "kind": "deciduous"})

    buildings: list[dict[str, Any]] = []
    roads: list[list[list[float]]] = []
    roads_typed: list[dict[str, Any]] = []
    trams: list[dict[str, Any]] = []
    tagged_heights = 0
    estimated_heights = 0

    for el in elements:
        if el.get("type") != "way":
            continue
        tags = el.get("tags", {})
        nds = [nodes[int(nid)] for nid in el.get("nodes", []) if int(nid) in nodes]
        if len(nds) < 2:
            continue
        pts_m = [list(latlon_to_local_m(nlat, nlon, lat, lon)) for nlat, nlon in nds]

        if ("building" in tags or "building:part" in tags) and len(pts_m) >= 3:
            poly = pts_m[:-1] if pts_m[0] == pts_m[-1] else pts_m
            if len(poly) < 3:
                continue
            area = _polygon_area_m2(poly)
            if area < 15.0:
                continue
            h_val, is_tagged, archetype = _estimate_building_style(tags, area)
            if is_tagged:
                tagged_heights += 1
            else:
                estimated_heights += 1
            min_h = 0.0
            if "min_height" in tags:
                m_mh = re.search(r"(\d+(?:\.\d+)?)", str(tags["min_height"]))
                if m_mh:
                    min_h = max(0.0, float(m_mh.group(1)))
            cx = sum(p[0] for p in poly) / len(poly)
            cz = sum(p[1] for p in poly) / len(poly)
            buildings.append(
                {
                    "id": f"osm_{el['id']}",
                    "osm_id": int(el["id"]),
                    "kind": str(tags.get("building") or tags.get("building:part") or "yes"),
                    "name": tags.get("name"),
                    "archetype": archetype,
                    "roof_shape": str(tags.get("roof:shape") or "flat"),
                    "height_m": h_val,
                    "min_height_m": round(min_h, 1),
                    "footprint_m2": round(area, 1),
                    "rooftop_kwp": round(area * 0.13, 1),
                    "polygon_m": poly[:36],
                    "center_m": [round(cx, 2), round(cz, 2)],
                }
            )
        elif "highway" in tags and len(roads_typed) < 180:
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
        elif "railway" in tags and len(trams) < 24:
            trams.append({"id": f"rail_{el['id']}", "points_m": pts_m[:32]})

    # Keep all height-tagged buildings plus largest footprints up to 200 elements
    buildings.sort(key=lambda b: (b["height_m"] >= 20.0, b["footprint_m2"]), reverse=True)
    buildings = buildings[:200]

    dem_grid = _fetch_dem_grid(lat, lon, half_span_m=float(radius_m), grid_n=11)
    if dem_grid is None:
        raise RuntimeError(f"Open-Meteo Copernicus GLO-90 DEM fetch failed for '{district_id}'.")

    center_elev = float(dem_grid["elevation_m"][5][5])
    zoom = 16
    tile_span_m, off_x, off_z = _tile_center_offset_m(lat, lon, zoom)
    total_rooftop_m2 = round(sum(b["footprint_m2"] for b in buildings), 1)
    total_rooftop_kwp = round(sum(b["rooftop_kwp"] for b in buildings), 1)

    snapshot: dict[str, Any] = {
        "district_id": district_id,
        "name": name,
        "lat": round(lat, 5),
        "lon": round(lon, 5),
        "radius_m": int(radius_m),
        "elevation_m": round(center_elev, 1),
        "osm_live": True,
        "osm_snapshot_utc": datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "osm_attribution": osm_attribution,
        "dem_attribution": "Copernicus GLO-90 DEM via Open-Meteo Elevation API",
        "imagery_attribution": "ESRI World Imagery Aerial Orthophoto (zoom 16)",
        "material_attribution": MATERIAL_ATTRIBUTION,
        "tile_zoom": zoom,
        "tile_span_m": tile_span_m,
        "tile_offset_m": [off_x, off_z],
        "dem": dem_grid,
        "building_count": len(buildings),
        "road_count": len(roads_typed),
        "total_rooftop_m2": total_rooftop_m2,
        "total_rooftop_pv_kwp": total_rooftop_kwp,
        "buildings": buildings,
        "roads": roads,
        "roads_typed": roads_typed,
        "trams": trams,
        "piers": [],
        "coastline": [],
        "trees": trees,
        "walk_route": walk_route,
        "inspectable_stations": inspectable_stations,
        "approximations": [
            {
                "layer": "Building Footprints & Heights",
                "source": "Live OpenStreetMap Overpass API (ODbL)",
                "approximation": (
                    f"{len(buildings)} mapped footprints ({tagged_heights} ways with explicit OSM height/level tags; "
                    f"{estimated_heights} ways estimated from OSM building class and footprint area). {scene_notes}"
                ),
            },
            {
                "layer": "Terrain Elevation Grid",
                "source": "Copernicus GLO-90 DEM (11x11 grid via Open-Meteo)",
                "approximation": "90 m raster sampled across an 11x11 bilinear grid; curbs and local underpasses are interpolated.",
            },
            {
                "layer": "Photorealistic vs Procedural Mode",
                "source": "Cesium ion Google Photorealistic 3D Tiles (localhost token) / Procedural OSM fallback",
                "approximation": (
                    "Photorealistic mode streams aerial-photogrammetry outer shells (no enterable interiors); "
                    "OSM fallback extrudes footprints with CC0 Poly Haven PBR and procedural facade materials."
                ),
            },
        ],
    }

    errors = validate_district_snapshot(snapshot)
    if errors:
        raise ValueError(f"Ingested snapshot for '{district_id}' failed contract: {errors}")
    return snapshot

"""Bounded access to curated district roads and buildings, in snapshot-local metres."""

from __future__ import annotations

import hashlib
import json
import math
from collections import defaultdict
from functools import lru_cache
from importlib.resources import files
from itertools import pairwise
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from ymir.engines.earth_twin import FEATURED_DISTRICTS

router = APIRouter(prefix="/api/earth/district-tiles")
_SIZE_M = 96
_LIMIT_BYTES = 96 * 1024
_SCHEMA = "ymir.district-tiles.v1"
_DISTRICTS = frozenset(d["district_id"] for d in FEATURED_DISTRICTS)
_LAYERS = ("buildings", "roads_typed")
Coord = tuple[int, int]
TileCoord = Annotated[int, Query(ge=-1024, le=1024)]
Ring = Annotated[int, Query(ge=0, le=1)]
Version = Annotated[str, Query(pattern=r"^[a-f0-9]{64}$")]


def _axis_cells(a: float, b: float, pad: float = 0) -> range:
    # Closed cells overlap exactly on grid lines. Round toward the adjacent tile at
    # exact lower boundaries (including signed zero), not away from negative cells.
    return range(
        math.ceil((min(a, b) - pad) / _SIZE_M) - 1,
        math.floor((max(a, b) + pad) / _SIZE_M) + 1,
    )


def _rect_cells(x0: float, z0: float, x1: float, z1: float, pad: float = 0) -> set[Coord]:
    return {(x, z) for x in _axis_cells(x0, x1, pad) for z in _axis_cells(z0, z1, pad)}


def _footprint_cells(points: list[list[float]]) -> set[Coord]:
    xs, zs = zip(*points, strict=True)
    return _rect_cells(min(xs), min(zs), max(xs), max(zs))


def _road_cells(points: list[list[float]], width: float) -> set[Coord]:
    # Conservative rectangular bounds per full line segment, including its corridor.
    # The payload is not a clipping procedure and does not change the stored path.
    cells: set[Coord] = set()
    for (x0, z0), (x1, z1) in pairwise(points):
        cells.update(_rect_cells(x0, z0, x1, z1, width / 2))
    return cells


def _load_index(district: str) -> tuple[dict, dict, dict]:
    blob = files("ymir").joinpath("data", f"{district}_district.json").read_bytes()
    snap = json.loads(blob)
    if snap["district_id"] != district:
        raise ValueError("Snapshot identity mismatch")
    version = hashlib.sha256((f"{_SCHEMA}:{_SIZE_M}\0").encode() + blob).hexdigest()
    cached: dict[Coord, list[tuple[str, int]]] = defaultdict(list)
    for layer in _LAYERS:
        known_ids: set[str] = set()
        for order, feature in enumerate(snap[layer]):
            feature_id = feature["id"]
            if feature_id in known_ids:
                raise ValueError("Duplicate feature identity in district layer")
            known_ids.add(feature_id)
            if layer == "buildings":
                cells = _footprint_cells(feature["polygon_m"])
            else:
                cells = _road_cells(feature["points_m"], feature["width_m"])
            if not cells:
                raise ValueError("Empty feature coverage")
            for cell in cells:
                cached[cell].append((layer, order))
    x, z = zip(*cached, strict=True)
    info = {
        "schema": _SCHEMA,
        "district_id": district,
        "name": snap["name"],
        "version": version,
        "source": "curated_osm_snapshot",
        "source_sha256": hashlib.sha256(blob).hexdigest(),
        "attribution": snap["osm_attribution"],
        "snapshot_utc": snap.get("osm_snapshot_utc"),
        "coverage": "partial_curated_snapshot",
        "local_frame": {
            "origin_lat": snap["lat"],
            "origin_lon": snap["lon"],
            "x": "east_m",
            "z": "south_m",
        },
        "tile_size_m": _SIZE_M,
        "tile_extent_inclusive_xz": [min(x), min(z), max(x), max(z)],
        "layer_counts": {layer: len(snap[layer]) for layer in _LAYERS},
        "max_ring": 1,
        "max_json_bytes": _LIMIT_BYTES,
        "excludes": ["terrain", "imagery", "untyped_roads", "props", "physics", "other_layers"],
    }
    return info, snap, dict(cached)


@lru_cache(maxsize=len(_DISTRICTS))
def _index(district: str) -> tuple[dict, dict, dict]:
    if district not in _DISTRICTS:
        raise HTTPException(status_code=404, detail="No curated geometry snapshot for this district.")
    try:
        return _load_index(district)
    except (OSError, ArithmeticError, ValueError, KeyError, TypeError) as error:
        raise HTTPException(status_code=503, detail="Curated geometry snapshot unavailable.") from error


@router.get("/{district}/manifest")
def district_tile_manifest(district: str) -> dict[str, Any]:
    info, _, _ = _index(district)
    return info


def _assert_version(info: dict, version: str) -> None:
    if version != info["version"]:
        raise HTTPException(
            status_code=409,
            detail={"reason": "snapshot_version_changed", "current_version": info["version"]},
        )


def _json(data: Any) -> bytes:
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


@router.get("/{district}/terrain")
def district_terrain_reference(district: str, version: Version) -> Response:
    """Read stored DEM samples for a selected geometry revision, never extrapolate."""
    info, snap, _ = _index(district)
    _assert_version(info, version)
    grid = snap.get("dem")
    attribution = snap.get("dem_attribution")

    def number(value: Any, lo: float, hi: float) -> bool:
        return type(value) in (int, float) and lo <= value <= hi and math.isfinite(value)

    def unavailable() -> HTTPException:
        return HTTPException(status_code=503, detail="Stored terrain reference is unavailable.")

    if not isinstance(grid, dict) or not isinstance(attribution, str) or not 1 <= len(attribution) <= 160:
        raise unavailable()
    n = grid.get("grid_n")
    center, rows = grid.get("center_m"), grid.get("elevation_m")
    if (type(n) is not int or not 2 <= n <= 32
        or not isinstance(center, list) or len(center) != 2
        or not all(number(v, -5000, 5000) for v in center)
        or not all(number(grid.get(k), 1, 5000) for k in ("width_m", "depth_m"))
        or not isinstance(rows, list) or len(rows) != n
        or any(not isinstance(r, list) or len(r) != n for r in rows)
        or not all(number(v, -500, 9000) for r in rows for v in r)):
        raise unavailable()
    fields = {k: grid[k] for k in ("grid_n", "center_m", "width_m", "depth_m", "elevation_m")}
    data = _json({
        "schema": "ymir.terrain-reference.v1",
        "district_id": district,
        "version": version,
        "sample_sha256": hashlib.sha256(_json(fields)).hexdigest(),
        "attribution": attribution,
        "vertical_reference": "as_stored_not_survey_verified",
        "row_axis": "south_m",
        "column_axis": "east_m",
        **fields,
    })
    if len(data) > 16 * 1024:
        raise unavailable()
    return Response(data, media_type="application/json", headers={"Cache-Control": "public, max-age=3600"})


@router.get("/{district}/terrain-relief")
def district_terrain_relief(district: str, version: Version) -> Response:
    """Frozen comparison of two products, not an absolute-elevation validation."""
    info, _, _ = _index(district)
    _assert_version(info, version)
    if district != "sf_embarcadero":
        raise HTTPException(status_code=404, detail="No relative elevation comparison for this district.")
    try:
        raw = files("ymir").joinpath("data", "sf_relief_reference.json").read_bytes()
        if not 1 <= len(raw) <= 24 * 1024:
            raise ValueError("Unexpected comparison size")
        data = json.loads(raw)
        if (
            data["schema"] != "ymir.terrain-relief-reference.v1"
            or data["district_id"] != district
            or data["source_snapshot_sha256"] != info["source_sha256"]
        ):
            raise ValueError("Terrain comparison provenance differs")
        payload = _json({**data, "version": version})
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise HTTPException(status_code=503, detail="Relative elevation comparison unavailable.") from error
    return Response(payload, media_type="application/json", headers={"Cache-Control": "public, max-age=3600"})


def _membership(window: dict) -> str:
    ids = [
        window["schema"],
        window["district_id"],
        window["version"],
        window["center_xz"],
        window["ring"],
        *[[row["id"] for row in window[layer]] for layer in _LAYERS],
    ]
    return hashlib.sha256(_json(ids)).hexdigest()


def _window(info: dict, snap: dict, index: dict, x: int, z: int, ring: int) -> dict:
    west, north, east, south = info["tile_extent_inclusive_xz"]
    if not (west <= x <= east and north <= z <= south):
        raise HTTPException(status_code=404, detail={"reason": "outside_snapshot_extent"})

    keys: set[tuple[str, int]] = set()
    tiles = []
    for tx in range(x - ring, x + ring + 1):
        for tz in range(z - ring, z + ring + 1):
            present = index.get((tx, tz), ())
            keys.update(present)
            if present:
                coverage = "partial_curated_snapshot"
            elif west <= tx <= east and north <= tz <= south:
                coverage = "no_features_in_snapshot"
            else:
                coverage = "outside_snapshot_extent"
            tiles.append({"xz": [tx, tz], "coverage": coverage})

    ordered = sorted(keys)
    result = {
        "schema": _SCHEMA,
        "district_id": info["district_id"],
        "version": info["version"],
        "coverage": "partial_curated_snapshot",
        "center_xz": [x, z],
        "ring": ring,
        "tiles": tiles,
        **{layer: [snap[layer][i] for k, i in ordered if k == layer] for layer in _LAYERS},
    }
    result["membership_sha256"] = _membership(result)
    return result


def _bounded_bytes(data: dict) -> bytes:
    raw = _json(data)
    if len(raw) > _LIMIT_BYTES:
        raise HTTPException(
            status_code=413,
            detail={
                "reason": "window_budget_exceeded",
                "suggested_ring": 0 if data["ring"] else None,
            },
        )
    return raw


@router.get("/{district}/window", response_model=None)
def district_tile_window(
    district: str, version: Version, x: TileCoord, z: TileCoord, ring: Ring = 0
) -> Response:
    info, snap, index = _index(district)
    _assert_version(info, version)
    raw = _bounded_bytes(_window(info, snap, index, x, z, ring))
    return Response(content=raw, media_type="application/json")


@router.get("/{district}/delta", response_model=None)
def district_tile_delta(
    district: str,
    version: Version,
    x: TileCoord,
    z: TileCoord,
    ring: Ring,
    base_x: TileCoord,
    base_z: TileCoord,
    base_ring: Ring,
    base_membership: Version,
) -> Response:
    info, snap, index = _index(district)
    _assert_version(info, version)
    target = _window(info, snap, index, x, z, ring)
    raw_full = _bounded_bytes(target)
    try:
        base = _window(info, snap, index, base_x, base_z, base_ring)
    except HTTPException as error:
        if error.status_code != 404:
            raise
        raise HTTPException(status_code=409, detail={"reason": "base_window_unknown"}) from error
    if base_membership != base["membership_sha256"]:
        raise HTTPException(status_code=409, detail={"reason": "base_membership_changed"})
    # A delta starts from the exact last complete window, not an arbitrary list of
    # cached IDs. Version binds IDs to original records and layer order.
    changes = {}
    for layer in _LAYERS:
        prior_ids = {row["id"] for row in base[layer]}
        next_ids = {row["id"] for row in target[layer]}
        changes[layer] = {
            "remove": [row["id"] for row in base[layer] if row["id"] not in next_ids],
            "insert": [
                [i, row] for i, row in enumerate(target[layer]) if row["id"] not in prior_ids
            ],
        }
    update = {
        **{k: v for k, v in target.items() if k not in _LAYERS},
        "base": {
            "center_xz": base["center_xz"],
            "ring": base_ring,
            "membership_sha256": base_membership,
        },
        "changes": changes,
    }
    raw_delta = _json(update)
    # Falling back to a full target is cheaper for distant jumps or sparse tiles.
    return Response(content=min((raw_full, raw_delta), key=len), media_type="application/json")

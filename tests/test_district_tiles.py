"""Independent closed-box membership and HTTP contract checks."""

import json
from importlib.resources import files
from itertools import pairwise

import pytest
from fastapi.testclient import TestClient

from ymir.api import district_tiles as tiles
from ymir.api.server import app


def _overlap(a, b):
    """Closed rectangles; point/line on a shared tile edge belongs to both."""
    return not (a[2] < b[0] or b[2] < a[0] or a[3] < b[1] or b[3] < a[1])


def _geometry_boxes(layer, feature):
    if layer == "buildings":
        xs, zs = zip(*feature["polygon_m"], strict=True)
        return [(min(xs), min(zs), max(xs), max(zs))]
    padding = feature["width_m"] / 2
    pts = feature["points_m"]
    return [
        (
            min(p[0], q[0]) - padding, min(p[1], q[1]) - padding,
            max(p[0], q[0]) + padding, max(p[1], q[1]) + padding,
        )
        for p, q in pairwise(pts)
    ]


@pytest.mark.parametrize("district", sorted(tiles._DISTRICTS))
def test_every_tile_matches_independent_closed_box_scan(district):
    info, snapshot, _ = tiles._index(district)
    source = json.loads(files("ymir").joinpath("data", f"{district}_district.json").read_bytes())
    assert snapshot == source
    west, north, east, south = info["tile_extent_inclusive_xz"]
    dim = info["tile_size_m"]
    for ring in (0, 1):
        layer_rows = {
            k: [(row, _geometry_boxes(k, row)) for row in source[k]] for k in tiles._LAYERS
        }
        seen = {k: set() for k in tiles._LAYERS}
        for x in range(west, east + 1):
            for z in range(north, south + 1):
                box = ((x - ring) * dim, (z - ring) * dim,
                       (x + ring + 1) * dim, (z + ring + 1) * dim)
                result = tiles.district_tile_window(district, info["version"], x, z, ring)
                assert len(result.body) <= info["max_json_bytes"]
                got = json.loads(result.body)
                assert len(got["tiles"]) == (2 * ring + 1) ** 2
                assert got["version"] == info["version"]
                for layer, rows in layer_rows.items():
                    want = [f for f, bounds in rows if any(_overlap(box, b) for b in bounds)]
                    assert got[layer] == want  # Exact source records and stable order, not just IDs.
                    ids = [f["id"] for f in want]
                    assert len(ids) == len(set(ids))
                    seen[layer].update(ids)
        assert seen == {k: {f["id"] for f in source[k]} for k in tiles._LAYERS}


def test_boundary_membership_and_corridor():
    assert tiles._rect_cells(0, 0, 0, 0) == {(-1, -1), (-1, 0), (0, -1), (0, 0)}
    assert set(tiles._axis_cells(-96.1, -96.1)) == {-2}
    assert set(tiles._axis_cells(-96, -96)) == {-2, -1}
    assert (1, 0) in tiles._road_cells([[94, 3], [95, 6]], 4)
    assert (1, 0) not in tiles._road_cells([[94, 3], [95, 6]], 0)
    assert (0, 0) in tiles._road_cells([[-1, 48], [200, 48]], 0)


def test_http_preserves_version_coverage_and_budget(monkeypatch):
    district = "london_southbank"
    base = f"/api/earth/district-tiles/{district}"
    client = TestClient(app)
    info = client.get(base + "/manifest").json()
    version = info["version"]
    query = {"version": version, "x": 0, "z": 0, "ring": 1}
    local = client.get(base + "/window", params=query)
    assert local.status_code == 200
    assert local.json()["coverage"] == "partial_curated_snapshot"
    assert len(local.content) <= info["max_json_bytes"]
    assert "OpenStreetMap" in info["attribution"]
    assert client.get(base + "/window", params={**query, "version": "0" * 64}).json() == {
        "detail": {"reason": "snapshot_version_changed", "current_version": version}
    }
    assert client.get(base + "/window", params={**query, "version": "bad"}).status_code == 422
    assert client.get(base + "/window", params={**query, "ring": 2}).status_code == 422
    assert client.get("/api/earth/district-tiles/unlisted/manifest").status_code == 404
    west, north, _, _ = info["tile_extent_inclusive_xz"]
    perimeter = client.get(base + "/window", params={**query, "x": west, "z": north})
    assert any(t["coverage"] == "outside_snapshot_extent" for t in perimeter.json()["tiles"])
    assert client.get(base + "/window", params={**query, "x": west - 1}).json() == {
        "detail": {"reason": "outside_snapshot_extent"}
    }
    monkeypatch.setattr(tiles, "_LIMIT_BYTES", 64)
    oversized = client.get(base + "/window", params=query)
    assert oversized.status_code == 413
    assert oversized.json() == {"detail": {"reason": "window_budget_exceeded", "suggested_ring": 0}}


def _apply_changes(base, update):
    if "changes" not in update:
        return update
    for layer in tiles._LAYERS:
        diff = update["changes"][layer]
        repeated = {f["id"] for f in base[layer]}
        removed = set(diff["remove"])
        assert removed <= repeated
        rows = [f for f in base[layer] if f["id"] not in removed]
        for index, value in diff["insert"]:
            assert value["id"] not in repeated
            rows.insert(index, value)
        update[layer] = rows
    del update["base"]
    del update["changes"]
    return update


@pytest.mark.parametrize("district", sorted(tiles._DISTRICTS))
def test_delta_roundtrip_for_moves_and_jumps(district):
    info = tiles.district_tile_manifest(district)
    v = info["version"]
    west, north, east, south = info["tile_extent_inclusive_xz"]
    path = [(0, 0, 1), (1, 0, 1), (1, -1, 1), (0, 0, 1),
            (west, north, 0), (east, south, 1), (0, 0, 0), (0, 0, 1)]
    used_delta = False
    for (bx, bz, br), (x, z, ring) in pairwise(path):
        base = json.loads(tiles.district_tile_window(district, v, bx, bz, br).body)
        target = tiles.district_tile_window(district, v, x, z, ring)
        response = tiles.district_tile_delta(
            district, v, x, z, ring, bx, bz, br, base["membership_sha256"],
        )
        assert len(response.body) <= min(info["max_json_bytes"], len(target.body))
        change = json.loads(response.body)
        if "changes" in change:
            assert change["base"]["membership_sha256"] == base["membership_sha256"]
            used_delta = True
        assert _apply_changes(base, change) == json.loads(target.body)
    assert used_delta


def test_http_delta_rejects_bad_base_and_distinguishes_missing_target():
    client = TestClient(app)
    path = "/api/earth/district-tiles/london_southbank"
    info = client.get(path + "/manifest").json()
    v = info["version"]
    base = client.get(path + "/window", params={"version": v, "x": 0, "z": 0, "ring": 1}).json()
    params = {"version": v, "x": 1, "z": 0, "ring": 1, "base_x": 0, "base_z": 0,
              "base_ring": 1, "base_membership": base["membership_sha256"]}
    good = client.get(path + "/delta", params=params)
    assert good.status_code == 200
    assert "changes" in good.json()
    assert client.get(path + "/delta", params={**params, "base_membership": "0" * 64}).json() == {
        "detail": {"reason": "base_membership_changed"}
    }
    assert client.get(path + "/delta", params={**params, "base_x": 999}).json() == {
        "detail": {"reason": "base_window_unknown"}
    }
    assert client.get(path + "/delta", params={**params, "x": 999}).status_code == 404
    assert client.get(path + "/delta", params={**params, "version": "0" * 64}).status_code == 409


@pytest.mark.parametrize("district", sorted(tiles._DISTRICTS))
def test_terrain_endpoint_exact_stored_samples_and_version(district):
    import hashlib

    client = TestClient(app)
    base = f"/api/earth/district-tiles/{district}"
    manifest = client.get(base + "/manifest").json()
    response = client.get(base + "/terrain", params={"version": manifest["version"]})
    assert response.status_code == 200 and len(response.content) < 16 * 1024
    packet = response.json()
    source = json.loads(files("ymir").joinpath("data", f"{district}_district.json").read_bytes())
    grid = {k: source["dem"][k] for k in ("grid_n", "center_m", "width_m", "depth_m", "elevation_m")}
    expected = hashlib.sha256(json.dumps(grid, separators=(",", ":")).encode()).hexdigest()
    assert {k: packet[k] for k in grid} == grid
    assert packet["sample_sha256"] == expected
    assert packet["district_id"] == district and packet["version"] == manifest["version"]
    assert packet["vertical_reference"] == "as_stored_not_survey_verified"
    assert client.get(base + "/terrain", params={"version": "0"*64}).status_code == 409


def test_terrain_endpoint_refuses_unknown_or_invalid_grid(monkeypatch):
    from copy import deepcopy

    client = TestClient(app)
    assert client.get("/api/earth/district-tiles/other/terrain", params={"version": "0"*64}).status_code == 404
    d = "london_southbank"
    m, s, i = tiles._index(d)
    bad = deepcopy(s)
    bad["dem"]["elevation_m"][0][0] = None
    monkeypatch.setattr(tiles, "_index", lambda _: (m, bad, i))
    response = client.get(f"/api/earth/district-tiles/{d}/terrain", params={"version": m["version"]})
    assert response.status_code == 503 and "elevation_m" not in response.json()


def test_sf_reference_is_tied_to_unique_snapshot_and_relative_anchor():
    import hashlib

    client = TestClient(app)
    base = "/api/earth/district-tiles/sf_embarcadero"
    version = client.get(base+"/manifest").json()["version"]
    response = client.get(base+"/terrain-relief", params={"version": version})
    assert response.status_code == 200 and len(response.content) < 24 * 1024
    value = response.json()
    data = files("ymir").joinpath("data", "sf_embarcadero_district.json").read_bytes()
    assert value["source_snapshot_sha256"] == hashlib.sha256(data).hexdigest()
    assert value["version"] == version
    assert value["sources"]["datum"] == "separate_anchor_zero_no_vertical_transform"
    assert value["sources"]["reference_type"] == "different_product_not_ground_truth"
    assert len(value["profiles"]) == 6
    assert all(len(p["x_m"]) == 7 and p["stored_rel_m"][0] == p["usgs_rel_m"][0] == 0 for p in value["profiles"])
    assert client.get(base+"/terrain-relief", params={"version": "f"*64}).status_code == 409
    other = "/api/earth/district-tiles/lagos_victoria_island"
    actual_other_version = client.get(other+"/manifest").json()["version"]
    assert client.get(other+"/terrain-relief", params={"version": actual_other_version}).status_code == 404


def test_terrain_relief_does_not_bind_other_snapshot_checksum(monkeypatch):
    from copy import deepcopy

    info, s, index = tiles._index("sf_embarcadero")
    fake = deepcopy(info)
    fake["source_sha256"] = "a"*64
    monkeypatch.setattr(tiles, "_index", lambda _: (fake, s, index))
    client = TestClient(app)
    r = client.get("/api/earth/district-tiles/sf_embarcadero/terrain-relief", params={"version": fake["version"]})
    assert r.status_code == 503 and "profiles" not in r.json()

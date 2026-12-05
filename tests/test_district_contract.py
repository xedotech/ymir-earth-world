"""District contract, curated multi-district ingestion provenance, and station execution tests."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ymir.api.server import app
from ymir.engines.district_contract import validate_district_snapshot
from ymir.engines.earth_twin import FEATURED_DISTRICTS, fetch_real_earth_site_twin

client = TestClient(app)
DATA_DIR = Path(__file__).resolve().parents[1] / "src" / "ymir" / "data"


def test_featured_districts_endpoint_exposes_multi_continent_districts() -> None:
    res = client.get("/api/earth/districts")
    assert res.status_code == 200
    districts = res.json()["districts"]
    ids = {d["district_id"] for d in districts}
    assert {"sf_embarcadero", "tokyo_shibuya", "lagos_victoria_island"} <= ids


@pytest.mark.parametrize("featured", FEATURED_DISTRICTS, ids=[d["district_id"] for d in FEATURED_DISTRICTS])
def test_curated_district_snapshot_and_stations_pass_contract(featured: dict[str, object]) -> None:
    did = str(featured["district_id"])
    snap_path = DATA_DIR / f"{did}_district.json"
    assert snap_path.exists(), f"Missing curated snapshot {snap_path}"
    snap = json.loads(snap_path.read_text(encoding="utf-8"))
    errors = validate_district_snapshot(snap)
    assert errors == [], f"District '{did}' failed contract: {errors}"

    twin = fetch_real_earth_site_twin(float(featured["lat"]), float(featured["lon"]))
    assert twin["district_id"] == did
    assert twin["geometry_source"] == "curated_osm"
    assert twin["building_count"] >= 5
    assert twin["road_count"] >= 3
    assert twin["dem"] is not None

    if did == "sf_embarcadero":
        station_ids = {s["id"] for s in snap["inspectable_stations"]}
        wp_ids = {w["id"] for w in snap["walk_route"]}
        assert "station_ferry_nave_structural" in station_ids
        assert "wp_ferry_nave_interior" in wp_ids
    elif did == "tokyo_shibuya":
        wp_ids = {w["id"] for w in snap["walk_route"]}
        assert "wp_shibuya_pavilion_interior" in wp_ids
    elif did == "lagos_victoria_island":
        wp_ids = {w["id"] for w in snap["walk_route"]}
        assert "wp_lagos_pavilion_interior" in wp_ids

    for station in snap["inspectable_stations"]:
        resp = client.post(
            f"/api/packs/{station['pack_id']}/run",
            json={"spec": station["spec"], "proposed_by": "test_district_contract"},
        )
        assert resp.status_code == 200, f"Station '{station['id']}' HTTP {resp.status_code}: {resp.text}"
        data = resp.json()
        assert data["pack_id"] == station["pack_id"]
        assert data["checks"], f"Station '{station['id']}' produced no checks."
        assert all(c["passed"] for c in data["checks"]), f"Failed checks in '{station['id']}': {data['checks']}"

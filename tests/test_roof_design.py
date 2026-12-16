"""Exercise the curated footprint -> edited array -> energy -> persisted proof chain."""

import json
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from ymir.api import server
from ymir.engines import roof_design
from ymir.engines.environment import get_location
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import CalibrationStatus, sha256_of
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle

EXAMPLES = {
    "sf_embarcadero": ("osm_193054131", 40),
    "lagos_victoria_island": ("osm_594743343", 64),
    "london_southbank": ("osm_106485310", 148),
    "saopaulo_paulista": ("osm_405790919", 103),
    "sydney_harbour": ("osm_621342707", 160),
    "tokyo_shibuya": ("osm_904734439", 108),
}
LAYOUT = "/api/earth/roof-layout"
RUN = "/api/packs/energy_microgrid/run"
DATA = Path(__file__).resolve().parents[1] / "src/ymir/data"


def grid(district="sf_embarcadero"):
    return {
        "district_id": district,
        "building_id": EXAMPLES[district][0],
        "clearance_mm": 1000,
        "gap_mm": 50,
        "rotate": False,
    }


def scenario(layout):
    return {
        "roof_design": {
            **layout["grid"],
            "slots_sha256": layout["slots_sha256"],
            "excluded": [0, 2, 6],
        },
        "daily_load_kwh": 65.0,
        "battery_kwh": 30.0,
    }


def preview(**overrides):
    return roof_design.preview(roof_design.Grid.model_validate({**grid(), **overrides}))


@pytest.mark.parametrize("district", EXAMPLES)
def test_district_layout_binds_actual_snapshot_and_energy(district):
    client = TestClient(server.app)
    response = client.post(LAYOUT, json=grid(district))
    assert response.status_code == 200, response.text[:160]
    layout = response.json()
    snapshot = json.loads((DATA / f"{district}_district.json").read_bytes())
    building_id, expected = EXAMPLES[district]
    building = next(b for b in snapshot["buildings"] if b["id"] == building_id)
    assert layout["source"]["footprint_sha256"] == sha256_of(building)
    assert layout["source"]["snapshot_utc"] == snapshot["osm_snapshot_utc"]
    assert layout["polygon_m"] == building["polygon_m"]
    assert (layout["width_m"], layout["length_m"]) == (1.1205, 1.7325)
    assert len(layout["centers_m"]) == expected
    assert layout["slots_sha256"] == sha256_of(
        [layout["source"], grid(district), layout["centers_m"]]
    )
    pack = get_pack("energy_microgrid")
    inputs = pack.build_input(scenario(layout))
    assert pack.build_input(inputs) == inputs
    assert inputs["location_id"] == get_location(district).location_id
    assert inputs["module_count"] == expected - 3
    assert inputs["slot_count"] == expected
    assert inputs["pv_kwp"] == pytest.approx((expected - 3) * 0.420)
    result = pack.execute(inputs)
    assert result.calibration_status == CalibrationStatus.NOT_YET_CALIBRATED
    passed = {c.name for c in result.checks if c.passed}
    assert all(c.passed for c in result.checks)
    assert {"identical_demand", "array_count_and_reference", "validity_envelope"} <= passed
    for case in ("without_array", "with_array", "lower", "upper"):
        assert f"{case}_hourly_energy_conservation" in passed
    capacity, pv, grid_base, grid_new, shortage_base, shortage_new = [
        c.quantity for c in result.claims
    ]
    assert capacity.unit == "kW" and capacity.value == inputs["pv_kwp"]
    assert capacity.uncertainty == pytest.approx(0.03 * capacity.value)
    assert pv.unit == "kWh" and pv.value > 0
    assert pv.uncertainty == pytest.approx(0.03 * pv.value)
    # With zero PV, no backup and enough demand to reach the LFP reserve,
    # only the initial usable energy can reduce import + shortage.
    available_ac = 30.0 * (0.70 - 0.20) * 0.94
    assert grid_base.value + shortage_base.value == pytest.approx(30 * 65.0 - available_ac)
    assert grid_base.uncertainty == shortage_base.uncertainty == 0
    assert 0 <= grid_new.value <= grid_base.value
    assert 0 <= shortage_new.value <= shortage_base.value
    displaced = grid_base.value + shortage_base.value - grid_new.value - shortage_new.value
    assert 0 < displaced <= pv.value + 1e-8


def test_exclusion_identity_survives_sqlite_reopen_and_replay(tmp_path):
    db = tmp_path / "design.sqlite"
    request = scenario(preview())
    pack = get_pack("energy_microgrid")
    saved = pack.execute(request, ledger=ClaimLedger(db, database_url=""))
    restored = ClaimLedger(db, database_url="").get_run(saved.run_id)
    assert restored is not None
    assert restored.inputs["roof_design"] == request["roof_design"]
    assert restored.inputs["roof_design_sha256"] == sha256_of(request["roof_design"])
    same = pack.execute(restored.inputs)
    assert (same.run_id, same.inputs_sha256, same.outputs_sha256) == (
        saved.run_id,
        saved.inputs_sha256,
        saved.outputs_sha256,
    )
    proof = json.loads(json.dumps(build_proof_pack_json(restored)))
    assert verify_proof_pack_bundle(proof)["verified"]

    # Removing different slots need not change output in an unshaded model.
    alternate = deepcopy(request)
    alternate["roof_design"]["excluded"] = [1, 2, 6]
    other = pack.execute(alternate)
    assert other.run_id != saved.run_id and other.outputs_sha256 == saved.outputs_sha256
    assert other.inputs["roof_design_sha256"] != saved.inputs["roof_design_sha256"]
    proof["inputs"]["roof_design"]["excluded"] = [1, 2, 6]
    proof["bundle_sha256"] = sha256_of({k: v for k, v in proof.items() if k != "bundle_sha256"})
    verdict = verify_proof_pack_bundle(proof)
    assert verdict["manifest_intact"] and not verdict["verified"]


def test_layout_rejects_foreign_and_nonflat_footprints_and_extra_coordinates():
    client = TestClient(server.app)
    snapshot = json.loads((DATA / "sf_embarcadero_district.json").read_bytes())
    pitched = next(b for b in snapshot["buildings"] if b["roof_shape"] != "flat")
    for bad in [
        {"district_id": "elsewhere"},
        {"building_id": EXAMPLES["tokyo_shibuya"][0]},
        {"building_id": pitched["id"]},
        {"polygon_m": [[0, 0]]},
        {"clearance_mm": True},
        {"rotate": "false"},
        {"gap_mm": -1},
    ]:
        assert client.post(LAYOUT, json={**grid(), **bad}).status_code == 422


def test_changed_footprint_stale_slots_and_scenario_overrides(monkeypatch):
    client = TestClient(server.app)
    layout = preview()
    spec = scenario(layout)
    rotated = preview(rotate=True)
    assert (rotated["width_m"], rotated["length_m"]) == (layout["length_m"], layout["width_m"])
    assert rotated["slots_sha256"] != layout["slots_sha256"]
    for patch in [{"rotate": True}, {"gap_mm": 51}, {"slots_sha256": "0" * 64}]:
        stale = {**spec, "roof_design": {**spec["roof_design"], **patch}}
        assert client.post(RUN, json={"spec": stale}).status_code == 400
    pack = get_pack("energy_microgrid")
    for override in [
        {"days": 7},
        {"pv_kwp": 400},
        {"solar_benchmark": "54808"},
        {"has_diesel_backup": True},
    ]:
        with pytest.raises(ValueError):
            pack.build_input({**spec, **override})
    canonical = pack.build_input(spec)
    with pytest.raises(ValueError):
        pack.build_input({**canonical, "module_count": 1})
    changed = roof_design._load_curated_district_snapshot(grid()["district_id"])
    b = next(b for b in changed["buildings"] if b["id"] == grid()["building_id"])
    b["polygon_m"] = [[x + 1, z] for x, z in b["polygon_m"]]
    monkeypatch.setattr(roof_design, "_load_curated_district_snapshot", lambda _: changed)
    with pytest.raises(ValueError, match="layout changed"):
        pack.build_input(spec)


@pytest.mark.parametrize(
    "bad", [[0, 0], [2, 1], [-1], [True], [40], list(range(39)), list(range(40))]
)
def test_invalid_removed_slots_and_out_of_envelope_arrays(bad):
    request = scenario(preview())
    request["roof_design"]["excluded"] = bad
    with pytest.raises(ValueError):
        get_pack("energy_microgrid").build_input(request)

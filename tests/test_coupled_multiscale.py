"""Coupled multi-scale physics DAGs, Reality-Gap anchors, and Proof Pack tamper-evidence tests."""

from __future__ import annotations

import copy

import pytest
from fastapi.testclient import TestClient

from ymir.api.server import LEDGER, _seed_reality_gap_anchors, app
from ymir.engines.coupled_worlds import COUPLED_CHAINS, run_coupled_world_chain
from ymir.packs import PACK_REGISTRY, get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle


@pytest.mark.parametrize(
    "location_id",
    ["london_southbank", "san_francisco_embarcadero", "tokyo", "lagos", "sydney_harbour", "saopaulo_paulista"],
)
def test_all_four_coupled_chains_execute_and_preserve_lineage(location_id: str) -> None:
    _seed_reality_gap_anchors()
    assert len(COUPLED_CHAINS) >= 6
    for chain_id, meta in COUPLED_CHAINS.items():
        res = run_coupled_world_chain(chain_id, location_id=location_id, ledger=LEDGER)
        assert res["chain_id"] == chain_id
        assert res["nodes_executed"] == len(meta["nodes"])
        steps = res["steps"]
        assert len(steps) == len(meta["nodes"])

        for step in steps:
            assert step["claims_count"] >= 2
            assert step["envelope_inside"] is True, f"{chain_id}/{location_id}/{step['node_id']} breached envelope"

        # Verify coupled downstream lineage propagation via Pint GraphEdge
        assert any(step["parent_claim_ids"] for step in steps[1:]), f"{chain_id} lacked parent_claim_ids"


def test_bootstrap_exposes_all_12_seeded_reality_gap_anchors_calibrated() -> None:
    with TestClient(app) as tc:
        boot = tc.get("/api/world/bootstrap")
        assert boot.status_code == 200
        boot_json = boot.json()
        gaps = boot_json["reality_gaps"]
        packs_meta = {p["pack_id"]: p for p in boot_json["packs"]}

    expected_names = {
        "Chen et al. (2000) Supply-Chain Bullwhip Bound (L=14 & L=28 d)",
        "ASML Low-NA (0.33) & High-NA (0.55) Rayleigh Half-Pitch Resolution (13.5 nm)",
        "ITU-R P.525 Free-Space Path Loss (2.4 GHz & 28 GHz, 1 km)",
        "Cengel & Boles Non-Ideal Brayton Cycle Thermal Efficiency (rp=10 & 20)",
        "Erickson & Maksimovic Synchronous Buck Efficiency (48V->24V, 1200 W)",
        "Richardson 2nd-Order Convergence Proof (Damped Harmonic Oscillator)",
        "Atkins van 't Hoff Thermodynamic Equilibrium (300 K & 600 K)",
        "Newton-Euler EV Highway Consumption (90 & 110 km/h, 21 degC)",
        "Clinical 2-Compartment Pharmacokinetics AUC (500 mg Dose, CL=8 L/h)",
        "JESD22-B111 Drop-Shock Impact Velocity (1.0 m & 2.0 m)",
        "EN 590 Diesel Thermochemical Balance & 24h Grid Reliability (pvlib)",
        "Closed-Form BOM CAPEX, 5-Yr TCO & Deterministic LCOE Identity",
    }
    found = {g["anchor_name"]: g for g in gaps}
    assert len(found) >= 22
    for name in expected_names:
        assert name in found, f"Missing blind anchor '{name}'"
        assert found[name]["calibrated"] is True, f"Anchor '{name}' failed tolerance: {found[name]}"

    calibrated_pack_ids = {g["pack_id"] for g in gaps if g["calibrated"]}
    for pid in PACK_REGISTRY:
        if pid == "hypothesis_relativity":
            assert packs_meta[pid]["calibration_status"] == "HYPOTHESIS_ONLY"
        elif pid in {"coastal_tide_replay", "microgrid_plan_comparison"}:
            # Neither newer pack ships a calibrated anchor. Do not inherit the base grid's badge.
            assert pid not in calibrated_pack_ids
            assert packs_meta[pid]["calibration_status"] == "NOT_YET_CALIBRATED"
            assert packs_meta[pid]["reality_gap_pct"] is None
        else:
            assert pid in calibrated_pack_ids, f"Pack '{pid}' has no calibrated blind anchor"
            assert packs_meta[pid]["calibration_status"] == "CALIBRATED", (
                f"Pack '{pid}' reported {packs_meta[pid]['calibration_status']}"
            )


def test_proof_pack_export_and_tamper_detection_roundtrip() -> None:
    result = get_pack("structural_fea_2d").execute(
        {
            "material_id": "steel_304",
            "length_m": 2.0,
            "height_m": 0.25,
            "thickness_m": 0.08,
            "tip_load_N": 4500.0,
        },
        ledger=LEDGER,
    )
    bundle = build_proof_pack_json(result)
    ok = verify_proof_pack_bundle(bundle)
    assert ok["verified"] is True
    assert ok["manifest_intact"] is True
    assert ok["outputs_match"] is True

    tampered = copy.deepcopy(bundle)
    tampered["claims"][0]["quantity"]["value"] = 999999.0
    bad = verify_proof_pack_bundle(tampered)
    assert bad["verified"] is False
    assert bad["manifest_intact"] is False

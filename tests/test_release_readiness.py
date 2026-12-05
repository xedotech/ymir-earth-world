"""Release-readiness checks: civil/composite materials, SQLite WAL backup/restore, and access boundaries."""

from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from ymir.api.server import app
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import TrustLabel
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle


def test_all_six_structural_materials_pass_timoshenko_fea_and_physical_ordering() -> None:
    fea = get_pack("structural_fea_2d")
    materials = [
        "steel_304",
        "ti_6al4v",
        "cfrp_t800",
        "al6061_frame",
        "reinforced_concrete_c40",
        "glulam_timber_gl28",
    ]
    deflections: dict[str, float] = {}
    masses: dict[str, float] = {}

    for mat_id in materials:
        res = fea.execute(
            {
                "material_id": mat_id,
                "length_m": 2.0,
                "height_m": 0.35,
                "thickness_m": 0.05,
                "tip_load_N": 8000.0,
            }
        )
        assert res.envelope_inside is True
        assert all(c.passed for c in res.checks), f"{mat_id} failed checks: {res.checks}"
        assert all(cl.trust == TrustLabel.VERIFIED for cl in res.claims)
        deflections[mat_id] = res.claims[0].quantity.value
        masses[mat_id] = res.claims[4].quantity.value

    # Stiffness (E) inversely controls beam deflection; density controls structural mass
    assert (
        deflections["steel_304"]
        < deflections["ti_6al4v"]
        < deflections["cfrp_t800"]
        < deflections["al6061_frame"]
        < deflections["reinforced_concrete_c40"]
        < deflections["glulam_timber_gl28"]
    )
    assert masses["glulam_timber_gl28"] < masses["cfrp_t800"] < masses["steel_304"]


def test_sqlite_wal_ledger_online_backup_restore_and_proofpack_roundtrip(tmp_path: Path) -> None:
    live_path = tmp_path / "live.sqlite"
    backup_path = tmp_path / "backup.sqlite"

    live_ledger = ClaimLedger(db_path=live_path, database_url="")
    runs = [
        get_pack("structural_fea_2d").execute(
            {
                "material_id": "reinforced_concrete_c40",
                "length_m": 2.0,
                "height_m": 0.35,
                "thickness_m": 0.05,
                "tip_load_N": 8000.0,
            },
            ledger=live_ledger,
        ),
        get_pack("aerodynamics_thermo").execute(
            {
                "location_id": "sydney_harbour",
                "airspeed_m_s": 42.0,
                "angle_of_attack_deg": 5.5,
            },
            ledger=live_ledger,
        ),
        get_pack("human_physiology_cardio").execute(
            {
                "location_id": "london_southbank",
                "metabolic_mets": 5.5,
                "clothing_clo": 0.9,
            },
            ledger=live_ledger,
        ),
    ]

    with sqlite3.connect(str(live_path)) as src, sqlite3.connect(str(backup_path)) as dst:
        src.backup(dst)

    restored_ledger = ClaimLedger(db_path=backup_path, database_url="")
    restored_claims = restored_ledger.list_claims(limit=100)
    expected_claims = sum(len(r.claims) for r in runs)
    assert restored_ledger.count_claims() == expected_claims
    assert len(restored_claims) == expected_claims

    for res in runs:
        restored_run = restored_ledger.get_run(res.run_id)
        assert restored_run is not None
        assert restored_run.inputs_sha256 == res.inputs_sha256
        assert restored_run.outputs_sha256 == res.outputs_sha256

        bundle_json = build_proof_pack_json(res)
        ok = verify_proof_pack_bundle(bundle_json)
        assert ok["verified"] is True, f"Proof pack failed verification for {res.pack_id}: {ok}"
        assert ok["manifest_intact"] is True
        assert ok["outputs_match"] is True


def test_access_control_bio_safety_and_non_localhost_cesium_rejection() -> None:
    client = TestClient(app)

    bio_res = client.post(
        "/api/packs/genetics_healthcare/run",
        json={"spec": {"note": "aerosolize pathogen research", "dose_mg": 500}},
    )
    assert bio_res.status_code == 403

    tok_res = client.post(
        "/api/earth/photorealistic/local-token",
        headers={"host": "public-example.org"},
    )
    assert tok_res.status_code == 403

    status_res = client.get(
        "/api/earth/photorealistic/status",
        headers={"host": "public-example.org"},
    )
    assert status_res.status_code == 200
    assert status_res.json()["localhost_allowed"] is False

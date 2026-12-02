"""End-to-end FastAPI, Proof Pack PDF/JSON, Field CSV Calibration, Discovery & Agent Connector tests."""

from __future__ import annotations

import copy
import io

from fastapi.testclient import TestClient

from ymir.api.server import app

client = TestClient(app)


def test_api_health_and_bootstrap() -> None:
    r = client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok"
    assert data["packs_installed"] == 17

    b = client.get("/api/world/bootstrap")
    assert b.status_code == 200
    bd = b.json()
    assert len(bd["locations"]) == 10
    assert len(bd["packs"]) == 17
    assert len(bd["reality_gaps"]) >= 4


def test_api_run_pack_proofpack_pdf_json_and_tamper() -> None:
    r = client.post("/api/packs/semiconductor_euv/run", json={"spec": {"numerical_aperture": 0.55, "resist_dose_mJ_cm2": 50.0}})
    assert r.status_code == 200
    run = r.json()
    run_id = run["run_id"]
    assert len(run["claims"]) >= 5

    # Export JSON Proof Pack & simulate JavaScript JSON float->int round-trip (e.g. 50.0 -> 50)
    jres = client.get(f"/api/proofpack/{run_id}/json")
    assert jres.status_code == 200
    bundle = jres.json()
    bundle["inputs"]["resist_dose_mJ_cm2"] = 50  # int instead of 50.0 (exact JS behavior!)
    vres = client.post("/api/proofpack/verify", json=bundle)
    assert vres.status_code == 200
    assert vres.json()["verified"] is True
    assert vres.json()["manifest_intact"] is True

    # Tamper 1 field -> must fail verification
    tampered = copy.deepcopy(bundle)
    tampered["inputs"]["resist_dose_mJ_cm2"] = 50.5
    tver = client.post("/api/proofpack/verify", json=tampered)
    assert tver.status_code == 200
    assert tver.json()["verified"] is False

    # Export PDF Proof Pack
    pres = client.get(f"/api/proofpack/{run_id}/pdf")
    assert pres.status_code == 200
    assert pres.content.startswith(b"%PDF")

    # Zoom to Source claim lookup
    cid = run["claims"][0]["claim_id"]
    cres = client.get(f"/api/ledger/claims/{cid}")
    assert cres.status_code == 200
    assert cres.json()["claim"]["claim_id"] == cid


def test_api_field_csv_calibration_discovery_and_mcp_agents() -> None:
    # Field CSV Calibration upload (use isolated anchor name and clean test DB safety)
    csv_bytes = b"timestamp,predicted,measured\n1,95.0,92.5\n2,93.0,90.2\n3,91.0,88.1\n"
    fres = client.post(
        "/api/reality-gap/calibrate-csv",
        data={"pack_id": "battery_electrochem", "anchor_name": "Harsh-Climate Field BMS Telemetry (LFP 30kWh)"},
        files={"file": ("site_a.csv", io.BytesIO(csv_bytes), "text/csv")},
    )
    assert fres.status_code == 200
    assert fres.json()["calibrated"] is True
    assert fres.json()["mae_pct"] < 5.0

    # Discovery synthesis & safety block
    sres = client.post(
        "/api/discovery/synthesize",
        json={"reactants": {"CO2": 1, "H2": 3}, "products": {"CH3OH": 1, "H2O": 1}, "temperature_K": 320.0},
    )
    assert sres.status_code == 200
    assert sres.json()["balanced"] is True

    # Safety block HTTP 403 check
    blocked = client.post("/api/packs/chemistry_kinetics_md/run", json={"spec": {"note": "TNT synthesis detonator"}})
    assert blocked.status_code == 403

    # External AI Agent MCP Tool Connector Manifest & Execution
    mres = client.get("/api/agents/tools")
    assert mres.status_code == 200
    assert len(mres.json()["tools"]) == 19

    call_res = client.post(
        "/api/agents/call",
        json={"agent_name": "test-external-agent", "tool_name": "ymir_run_orbital_satellite", "arguments": {"altitude_km": 600.0}},
    )
    assert call_res.status_code == 200
    assert call_res.json()["result"]["pack_id"] == "orbital_satellite"


def test_api_result_cache_async_jobs_and_agent_audit() -> None:
    import time

    # First run misses cache; identical second run hits content-addressed cache!
    r1 = client.post("/api/packs/orbital_satellite/run", json={"spec": {"altitude_km": 625.0}})
    assert r1.status_code == 200
    r2 = client.post("/api/packs/orbital_satellite/run", json={"spec": {"altitude_km": 625.0}})
    assert r2.status_code == 200
    assert r2.json()["cache_hit"] is True

    # Async job submission + completion polling
    j = client.post("/api/jobs", json={"pack_id": "quantum_states", "spec": {"quantum_n": 3}})
    assert j.status_code == 200
    jid = j.json()["job_id"]
    for _ in range(30):
        st = client.get(f"/api/jobs/{jid}").json()
        if st["status"] == "completed":
            break
        time.sleep(0.1)
    assert st["status"] == "completed"
    assert st["run_id"] is not None

    # Runtime metrics endpoint
    m = client.get("/api/metrics")
    assert m.status_code == 200
    assert m.json()["cache"]["hits"] >= 1

    # Multi-agent mission audit must pass cleanly with zero false positives!
    ev_m = client.post("/api/agents/mission", json={"mission": "tesla_ev", "location_id": "lagos"})
    assert ev_m.status_code == 200
    assert ev_m.json()["ledger_audit_all_grounded"] is True


"""End-to-end FastAPI, Proof Pack PDF/JSON, Field CSV Calibration, Discovery & Agent Connector tests."""

from __future__ import annotations

import copy
import io

from fastapi.testclient import TestClient

from ymir.api.server import app
from ymir.packs import PACK_REGISTRY

client = TestClient(app)


def test_api_health_and_bootstrap() -> None:
    r = client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok"
    assert data["packs_installed"] == 25

    b = client.get("/api/world/bootstrap")
    assert b.status_code == 200
    bd = b.json()
    assert len(bd["locations"]) == 10
    assert len(bd["packs"]) == data["packs_installed"]
    assert {pack["pack_id"] for pack in bd["packs"]} == set(PACK_REGISTRY)
    assert any(pack["pack_id"] == "coastal_tide_replay" for pack in bd["packs"])
    assert len(bd["reality_gaps"]) >= 10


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
    names = [tool["name"] for tool in mres.json()["tools"]]
    assert len(names) == len(set(names))
    assert set(names) == {f"ymir_run_{pid}" for pid in PACK_REGISTRY} | {
        "ymir_synthesize_chemistry", "ymir_inverse_design", "ymir_audit_epc_quote",
        "ymir_run_coupled_chain",
    }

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


def test_api_quote_underwriting_audit_and_bankable_pdf() -> None:
    # Overpriced NMC quote in 42C room + real BMS SOH log CSV
    bms_csv = "month,soh_pct\n0,100.0\n6,94.0\n12,88.0\n18,82.0\n24,76.0\n"
    res = client.post(
        "/api/quote/audit",
        json={
            "project_name": "Hospital Backup Underwriting Test",
            "epc_vendor": "Test EPC Ltd",
            "location_id": "lagos",
            "currency": "USD",
            "quoted_total_amount": 38500.0,
            "pv_kwp": 15.0,
            "battery_kwh": 25.0,
            "inverter_kva": 12.0,
            "chemistry": "nmc_cell",
            "daily_load_kwh": 70.0,
            "installer_claimed_life_years": 5.0,
            "inverter_room_temp_C": 42.0,
            "has_diesel_backup": True,
            "bms_csv_text": bms_csv,
        },
    )
    assert res.status_code == 200
    audit = res.json()
    assert audit["audit_id"].startswith("qa_")
    assert audit["verdict"] == "REJECT_QUOTE"
    assert audit["financials"]["overcharge_pct"] > 25.0
    assert audit["physics_audit"]["life_gap_months"] > 12.0
    assert len(audit["counter_specs"]) == 3
    assert audit["bms_calibration"] is not None
    assert audit["bms_calibration"]["n_points"] == 5

    # Bankable Quote Underwriting PDF & JSON exports
    pdf_res = client.get(f"/api/quote/{audit['audit_id']}/pdf")
    assert pdf_res.status_code == 200
    assert pdf_res.content.startswith(b"%PDF")
    assert len(pdf_res.content) > 2000

    json_res = client.get(f"/api/quote/{audit['audit_id']}/json")
    assert json_res.status_code == 200
    assert json_res.json()["bundle_sha256"] == audit["bundle_sha256"]

    # Fair cooled LFP quote should NOT be rejected
    good = client.post(
        "/api/quote/audit",
        json={
            "project_name": "Bankable Cooled LFP Site",
            "epc_vendor": "Fair EPC",
            "location_id": "nairobi",
            "currency": "USD",
            "quoted_total_amount": 25000.0,
            "pv_kwp": 18.0,
            "battery_kwh": 35.0,
            "inverter_kva": 18.0,
            "chemistry": "lfp_cell",
            "daily_load_kwh": 60.0,
            "installer_claimed_life_years": 5.0,
            "inverter_room_temp_C": 25.0,
            "cooling_factor": 2.0,
            "has_diesel_backup": True,
        },
    )
    assert good.status_code == 200
    assert good.json()["verdict"] in {"BANKABLE_GO", "NEGOTIATE_PRICE"}


def test_api_auth_keys_lifecycle_and_dual_backend_sql(tmp_path) -> None:
    from ymir.kernel.auth import AuthManager
    from ymir.kernel.ledger import ClaimLedger

    # Create API key via REST
    c_res = client.post(
        "/api/auth/keys",
        json={"owner_name": "Audit Test User", "organization": "Ymir QA", "tier": "T1_VERIFIED_PRO"},
    )
    assert c_res.status_code == 200
    created = c_res.json()
    raw_secret = created["api_key"]
    key_id = created["key_id"]
    assert raw_secret.startswith("ymir_")

    # Valid X-Ymir-API-Key succeeds & increments calls_used
    run_ok = client.post(
        "/api/packs/orbital_satellite/run",
        json={"spec": {"altitude_km": 550.0}},
        headers={"X-Ymir-API-Key": raw_secret},
    )
    assert run_ok.status_code == 200

    keys_list = client.get("/api/auth/keys").json()
    assert keys_list["database_backend"] == "sqlite-wal"
    matched = next(k for k in keys_list["keys"] if k["key_id"] == key_id)
    assert matched["calls_used"] >= 1
    assert matched["active"] is True

    # Revoke key -> subsequent request with that key must fail HTTP 401
    del_res = client.delete(f"/api/auth/keys/{key_id}")
    assert del_res.status_code == 200
    run_revoked = client.post(
        "/api/packs/orbital_satellite/run",
        json={"spec": {"altitude_km": 550.0}},
        headers={"X-Ymir-API-Key": raw_secret},
    )
    assert run_revoked.status_code == 401

    # Strict require_auth=True rejects anonymous requests
    strict_auth = AuthManager(tmp_path / "strict_auth.sqlite", require_auth=True)
    ok_anon, _, _ = strict_auth.verify_key(None)
    assert ok_anon is False
    k_obj = strict_auth.create_key("Strict Owner", "Strict Org")
    ok_real, _, info = strict_auth.verify_key(k_obj["api_key"])
    assert ok_real is True and info is not None and info["calls_used"] == 1

    # Dual-backend placeholder translator check without needing live Postgres daemon
    ledger = ClaimLedger(tmp_path / "dual_test.sqlite")
    assert ledger.backend_name == "sqlite-wal"
    assert ledger._p("SELECT * FROM claims WHERE claim_id = ?") == "SELECT * FROM claims WHERE claim_id = ?"
    ledger.is_postgres = True
    assert ledger.backend_name == "postgresql"
    assert ledger._p("SELECT * FROM claims WHERE claim_id = ?") == "SELECT * FROM claims WHERE claim_id = %s"


def test_api_real_district_embarcadero_stations_coupled_dags_and_iot() -> None:
    # Featured real district list & geocode edge cases
    dres = client.get("/api/earth/districts")
    assert dres.status_code == 200
    assert any(d["district_id"] == "sf_embarcadero" for d in dres.json()["districts"])

    g_gps = client.get("/api/earth/geocode", params={"q": "37.7953, -122.3942"})
    assert g_gps.status_code == 200
    assert g_gps.json()["results"][0]["source"] == "direct_gps"

    g_empty = client.get("/api/earth/geocode", params={"q": ""})
    assert g_empty.status_code == 200
    assert len(g_empty.json()["results"]) >= 5

    # Flagship real-source San Francisco Embarcadero & Ferry Building district
    twin_res = client.get("/api/earth/site-twin", params={"lat": 37.7953, "lon": -122.3942, "radius_m": 340})
    assert twin_res.status_code == 200
    twin = twin_res.json()
    assert twin["district_id"] == "sf_embarcadero"
    assert twin["osm_live"] is True
    assert twin["building_count"] >= 100
    assert twin["road_count"] >= 100
    assert len(twin["trams"]) >= 10
    assert len(twin["trees"]) >= 100
    assert twin["dem"] is not None and twin["dem"]["grid_n"] == 11
    assert len(twin["walk_route"]) == 7
    assert len(twin["inspectable_stations"]) == 4
    assert len(twin["approximations"]) >= 5
    assert any(b.get("archetype") == "ferry_tower" for b in twin["buildings"])
    assert any(b.get("archetype") == "hyatt_stepped" for b in twin["buildings"])

    # Execute every inspectable in-scene district station's real physics solver & verify claims
    for st in twin["inspectable_stations"]:
        sres = client.post(f"/api/packs/{st['pack_id']}/run", json={"spec": st["spec"]})
        assert sres.status_code == 200, f"Station {st['id']} failed: {sres.text}"
        sdata = sres.json()
        assert len(sdata["claims"]) >= 3
        assert all(chk["passed"] for chk in sdata["checks"])

    # Coupled multi-scale physics DAG execution
    chains = client.get("/api/world/coupled-chains")
    assert chains.status_code == 200
    assert len(chains.json()["chains"]) == 6
    crun = client.post(
        "/api/world/coupled-run",
        json={"chain_id": "earth_to_human_cognition", "location_id": "london"},
    )
    assert crun.status_code == 200
    assert crun.json()["nodes_executed"] == 3

    # Live HIL/IoT telemetry pulse & calibration
    pulse = client.post("/api/iot/simulate-pulse/sf-embarcadero-01", params={"location_id": "london"})
    assert pulse.status_code == 200
    assert pulse.json()["points_count"] == 6
    cal = client.post("/api/iot/calibrate/sf-embarcadero-01")
    assert cal.status_code == 200
    assert cal.json()["calibrated"] is True




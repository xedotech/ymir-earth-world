"""Comprehensive verification, conservation, convergence, safety, and tamper test suite for Ymir Earth World."""

from __future__ import annotations

import copy
import sqlite3
from pathlib import Path

import pytest

from ymir.engines.agent_crew import run_multi_agent_mission
from ymir.engines.environment import isa_atmosphere
from ymir.engines.scientist import (
    run_device_counterfactual_campaign,
    run_energy_counterfactual_campaign,
)
from ymir.kernel import (
    AccessTier,
    CalibrationStatus,
    ClaimLedger,
    CouplingGraph,
    GraphEdge,
    PhysicalQuantity,
    RealityGapMeter,
    TrustLabel,
    WorldKind,
    audit_narrative_against_ledger,
)
from ymir.packs import PACK_REGISTRY, get_pack
from ymir.packs.battery import NASA_B0005_ANCHOR, run_nasa_b0005_anchor_prediction
from ymir.proofpack.builder import (
    build_proof_pack_json,
    build_proof_pack_pdf,
    verify_proof_pack_bundle,
)


def test_all_14_packs_execute_and_pass_checks(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "test_ledger.sqlite")
    for pack_id in PACK_REGISTRY:
        pack = get_pack(pack_id)
        spec = {"claimed_efficiency_pct": 40.0} if pack_id == "hypothesis_relativity" else {}
        res = pack.execute(spec, ledger=ledger)
        assert len(res.claims) >= 3, f"{pack_id} produced too few claims"
        assert res.envelope_inside, f"{pack_id} default spec outside envelope: {res.envelope_violations}"
        for chk in res.checks:
            assert chk.passed, f"{pack_id} check '{chk.name}' failed: {chk.detail}"


def test_deterministic_reproducibility_and_tamper_detection(tmp_path: Path) -> None:
    pack = get_pack("reliability_mechanics")
    r1 = pack.execute({"location_id": "lagos", "drop_height_m": 1.5})
    r2 = pack.execute({"location_id": "lagos", "drop_height_m": 1.5})
    assert r1.inputs_sha256 == r2.inputs_sha256
    assert r1.outputs_sha256 == r2.outputs_sha256

    bundle = build_proof_pack_json(r1)
    ver = verify_proof_pack_bundle(bundle)
    assert ver["verified"] is True

    # 1-byte tamper in inputs must fail verification!
    tampered = copy.deepcopy(bundle)
    tampered["inputs"]["drop_height_m"] = 1.5001
    ver_tampered = verify_proof_pack_bundle(tampered)
    assert ver_tampered["verified"] is False
    assert ver_tampered["manifest_intact"] is False

    # PDF Proof Pack generation produces real non-empty PDF bytes
    pdf_bytes = build_proof_pack_pdf(r1)
    assert pdf_bytes.startswith(b"%PDF")
    assert len(pdf_bytes) > 2000


def test_claim_ledger_append_only_immutability(tmp_path: Path) -> None:
    db = tmp_path / "immutable.sqlite"
    ledger = ClaimLedger(db)
    res = get_pack("earth_environment").execute({"location_id": "lagos"}, ledger=ledger)
    cid = res.claims[0].claim_id
    assert ledger.get_claim(cid) is not None

    conn = sqlite3.connect(str(db))
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("UPDATE claims SET value = 999999 WHERE claim_id = ?", (cid,))
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("DELETE FROM claims WHERE claim_id = ?", (cid,))
    conn.close()


def test_safety_tiers_hard_block_weapons_and_pathogens(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "safety.sqlite")
    pack = get_pack("biology_biophysics")
    with pytest.raises(PermissionError):
        pack.execute({"note": "enhance transmissibility of aerosolize pathogen"}, ledger=ledger, tier=AccessTier.T0_OPEN)

    chem = get_pack("chemistry_kinetics_md")
    with pytest.raises(PermissionError):
        chem.execute({"note": "TNT synthesis detonator"}, ledger=ledger, tier=AccessTier.T1_VERIFIED_PRO)


def test_validity_envelope_flags_out_of_domain_as_speculative() -> None:
    pack = get_pack("battery_electrochem")
    res = pack.execute({"ambient_temp_C": 95.0, "c_rate": 0.5})
    assert res.envelope_inside is False
    assert len(res.envelope_violations) >= 1
    assert all(c.trust in (TrustLabel.SPECULATIVE, TrustLabel.REJECTED) for c in res.claims)


def test_hypothesis_world_never_calibrated_and_rejects_perpetual_motion() -> None:
    pack = get_pack("hypothesis_relativity")
    res = pack.execute({"beta_v_over_c": 0.1, "t_hot_K": 600.0, "t_cold_K": 300.0, "claimed_efficiency_pct": 85.0})
    assert res.world_kind == WorldKind.HYPOTHESIS
    assert res.calibration_status == CalibrationStatus.HYPOTHESIS_ONLY
    # Known exact relativistic kinetic energy at 0.1c: ~4.726 MeV (close to 4.7 MeV in Dossier §2.6)
    ek_mev = res.claims[0].quantity.value
    assert 4.65 <= ek_mev <= 4.80
    # 85% > Carnot 50% must be REJECTED!
    assert res.claims[2].trust == TrustLabel.REJECTED


def test_known_answer_benchmarks_isa_quantum_math_and_nasa_anchor(tmp_path: Path) -> None:
    # ISA-1976 sea level exact check
    sea = isa_atmosphere(0.0)
    assert abs(sea["pressure_Pa"] - 101325.0) < 0.1
    assert abs(sea["density_kg_m3"] - 1.225) < 0.001

    # Quantum harmonic oscillator exact eigenvalues (n + 0.5) & tunneling unitarity
    q_res = get_pack("quantum_states").execute({"quantum_n": 2, "omega_THz": 5.0})
    assert q_res.series["eigvals_natural"][0] == pytest.approx(0.5, abs=0.002)
    assert q_res.series["eigvals_natural"][1] == pytest.approx(1.5, abs=0.005)

    # SymPy exact ODE & 2nd-order convergence proof
    m_res = get_pack("mathematics_verifier").execute({"damping_zeta": 0.15, "omega_rad_s": 4.0})
    assert 1.8 <= m_res.claims[1].quantity.value <= 2.2

    # Reality-Gap Meter blind anchor against NASA B0005 dataset
    ledger = ClaimLedger(tmp_path / "gap.sqlite")
    pred, meas = run_nasa_b0005_anchor_prediction()
    report = RealityGapMeter().evaluate(
        pack_id="battery_electrochem",
        anchor_name="NASA PCoE B0005",
        anchor_source=NASA_B0005_ANCHOR["source"],
        predicted=pred,
        measured=meas,
        tolerance_pct=3.5,
        envelope_note="24C 1C cycling",
        ledger=ledger,
    )
    assert report.calibrated is True
    assert report.mae_pct < 3.5


def test_coupling_graph_unit_conversion_and_lineage(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "graph.sqlite")
    g = CouplingGraph()
    g.add_node("mg", get_pack("energy_microgrid"), {"location_id": "lagos", "pv_kwp": 15.0, "battery_kwh": 30.0})
    g.add_node("batt", get_pack("battery_electrochem"), {"chemistry": "lfp_cell", "ambient_temp_C": 36.0})
    g.add_edge(
        GraphEdge(
            source_node="mg",
            source_claim_contains="effective battery full-equivalent cycles",
            target_node="batt",
            target_param="daily_cycles",
            target_unit="cycle",
        )
    )
    results = g.run_all(ledger=ledger)
    assert "mg" in results and "batt" in results
    assert len(results["batt"].claims[0].parent_claim_ids) == 1


def test_ai_never_authors_a_number_postprocessor() -> None:
    res = get_pack("ev_vehicle").execute({"location_id": "lagos"})
    c0 = res.claims[0]
    good_text = f"The solver reports range [{c0.claim_id}] {c0.quantity.value} km."
    bad_text = f"The solver reports range [{c0.claim_id}] {c0.quantity.value} km and I guess 9999 km."
    assert audit_narrative_against_ledger(good_text, res.claims).passed is True
    bad_audit = audit_narrative_against_ledger(bad_text, res.claims)
    assert bad_audit.passed is False
    assert "9999" in bad_audit.ungrounded_numbers


def test_counterfactual_campaigns_and_multi_agent_crew(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "crew.sqlite")
    e_camp = run_energy_counterfactual_campaign({"location_id": "lagos", "chemistry": "nmc_cell"}, ledger=ledger)
    assert any(c["critic_verdict"] == "REJECTED" for c in e_camp["counterfactuals"])
    assert any(c["critic_verdict"] == "VERIFIED" for c in e_camp["counterfactuals"])

    d_camp = run_device_counterfactual_campaign({"location_id": "lagos"}, ledger=ledger)
    assert any(c["critic_verdict"] == "VERIFIED" for c in d_camp["counterfactuals"])
    assert any(c["critic_verdict"] == "REJECTED" for c in d_camp["counterfactuals"])

    for mission in ("microgrid_bankability", "tesla_ev", "euv_foundry", "phone_qualification"):
        out = run_multi_agent_mission(mission, location_id="lagos", ledger=ledger)
        assert len(out["transcript"]) >= 4


def test_pint_unit_conversion_quantity() -> None:
    q = PhysicalQuantity(value=100.0, unit="degC", uncertainty=1.0)
    assert q.to_pint().to("K").magnitude == pytest.approx(373.15, abs=0.01)


def test_emergent_chemical_synthesis_and_inverse_design(tmp_path: Path) -> None:
    from ymir.engines.discovery import evaluate_chemical_synthesis, run_inverse_design_search

    # Balanced spontaneous mineral carbon capture (CaO + CO2 -> CaCO3)
    good = evaluate_chemical_synthesis({"CaO": 1, "CO2": 1}, {"CaCO3": 1}, temperature_K=320.0)
    assert good["balanced"] is True
    assert good["spontaneous"] is True
    assert good["trust"] == "VERIFIED"

    # Unbalanced alchemy must be REJECTED!
    bad = evaluate_chemical_synthesis({"H2O": 1}, {"H2": 2, "O2": 1}, temperature_K=300.0)
    assert bad["balanced"] is False
    assert bad["trust"] == "REJECTED"

    # Inverse design verifies winners and rejects failures
    ledger = ClaimLedger(tmp_path / "inv.sqlite")
    inv = run_inverse_design_search("ev_vehicle", "range_km", 420.0, location_id="lagos", ledger=ledger)
    assert len(inv["candidates"]) == 5
    assert len(inv["verified_winners"]) >= 1


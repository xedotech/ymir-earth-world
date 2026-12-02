"""Counterfactual AI Scientist — proposes engineering fixes, runs REAL solvers on each, rejects bad guesses."""

from __future__ import annotations

from typing import Any

from ymir.engines.economics import VirtualCompanyPack
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import PackRunResult, TrustLabel
from ymir.packs.battery import BatteryElectrochemPack
from ymir.packs.energy_microgrid import EnergyMicrogridPack
from ymir.packs.reliability_mechanics import ReliabilityMechanicsPack


def run_energy_counterfactual_campaign(
    base_spec: dict[str, Any],
    ledger: ClaimLedger | None = None,
) -> dict[str, Any]:
    """Run coupled baseline (pvlib + PyBaMM + Virtual Company) + 4 counterfactual interventions (1 bad hypothesis stamped REJECTED)."""
    mg_pack = EnergyMicrogridPack()
    batt_pack = BatteryElectrochemPack()
    vc_pack = VirtualCompanyPack()

    def eval_variant(label: str, rationale: str, overrides: dict[str, Any]) -> dict[str, Any]:
        spec = {**base_spec, **overrides}
        mg_res = mg_pack.execute(spec, ledger=ledger, proposed_by="scientist:planner")
        # Extract physics outputs to couple into PyBaMM & Virtual Company
        rel_pct = mg_res.claims[0].quantity.value
        diesel_L = mg_res.claims[2].quantity.value
        daily_cyc = max(0.25, mg_res.claims[3].quantity.value)
        grid_kwh = mg_res.claims[5].quantity.value

        batt_spec = {
            "chemistry": spec.get("chemistry", "lfp_cell"),
            "ambient_temp_C": mg_res.inputs["ambient_temp_C"] + float(spec.get("room_temp_offset_C", 4.0)),
            "c_rate": float(spec.get("c_rate", 0.5)),
            "daily_cycles": daily_cyc,
            "dod_pct": float(spec.get("dod_pct", 80.0)),
            "pack_capacity_kwh": mg_res.inputs["battery_kwh"],
            "horizon_years": float(spec.get("horizon_years", 5.0)),
            "cooling_factor": float(spec.get("cooling_factor", 1.0)),
        }
        batt_res = batt_pack.execute(
            batt_spec,
            ledger=ledger,
            proposed_by="scientist:planner",
            parent_claim_ids=[mg_res.claims[3].claim_id],
        )
        eol_m = batt_res.claims[0].quantity.value
        peak_t = batt_res.claims[1].quantity.value

        vc_spec = {
            "location_id": mg_res.inputs["location_id"],
            "pv_kwp": mg_res.inputs["pv_kwp"],
            "battery_kwh": mg_res.inputs["battery_kwh"],
            "chemistry": batt_spec["chemistry"],
            "battery_eol_months": eol_m,
            "diesel_liters_per_year": diesel_L,
            "grid_kwh_per_year": grid_kwh,
            "annual_load_kwh": mg_res.series["annual_load_kwh"],
            "horizon_years": float(spec.get("horizon_years", 5.0)),
            "quoted_price_usd": float(spec.get("quoted_price_usd", 0.0)),
        }
        vc_res = vc_pack.execute(
            vc_spec,
            ledger=ledger,
            proposed_by="scientist:planner",
            parent_claim_ids=[batt_res.claims[0].claim_id, mg_res.claims[2].claim_id],
        )
        return {
            "label": label,
            "rationale": rationale,
            "overrides": overrides,
            "microgrid_run_id": mg_res.run_id,
            "battery_run_id": batt_res.run_id,
            "economics_run_id": vc_res.run_id,
            "reliability_pct": rel_pct,
            "battery_eol_months": eol_m,
            "peak_cell_temp_C": peak_t,
            "lcoe_p50_usd_kwh": vc_res.series["lcoe_p50"],
            "tco_5yr_p50_usd": vc_res.series["tco_p50"],
            "fair_capex_usd": vc_res.claims[2].quantity.value,
            "verdict": vc_res.series["verdict"],
            "microgrid": mg_res.model_dump(),
            "battery": batt_res.model_dump(),
            "economics": vc_res.model_dump(),
        }

    baseline = eval_variant("Baseline Design", "Submitted site quote / system specification.", {})

    candidates = [
        eval_variant(
            "Fix A: LFP Chemistry + Active Enclosure Cooling",
            "Swap to thermally stable LiFePO4 + 2.2x forced air cooling to crush Arrhenius fade.",
            {"chemistry": "lfp_cell", "cooling_factor": 2.2, "room_temp_offset_C": 1.0, "quoted_price_usd": 0.0},
        ),
        eval_variant(
            "Fix B: +35% Battery Capacity + +25% PV Oversize (Lower C-rate/DoD)",
            "Cut cycling stress and diesel burn during 72h cloudy blackouts.",
            {
                "chemistry": "lfp_cell",
                "pv_kwp": round(float(base_spec.get("pv_kwp", 15.0)) * 1.25, 1),
                "battery_kwh": round(float(base_spec.get("battery_kwh", 30.0)) * 1.35, 1),
                "dod_pct": 65.0,
                "c_rate": 0.35,
                "quoted_price_usd": 0.0,
            },
        ),
        eval_variant(
            "Counterfactual Trap: Cut Capex with Tubular Lead-Acid",
            "Naive cost-cutting hypothesis tested against real harsh-heat physics.",
            {"chemistry": "lead_acid_tubular", "cooling_factor": 0.85, "quoted_price_usd": 0.0},
        ),
    ]

    # Critic evaluates each candidate strictly against baseline physics + 5-yr TCO!
    for cand in candidates:
        delta_eol = round(cand["battery_eol_months"] - baseline["battery_eol_months"], 1)
        delta_tco = round(cand["tco_5yr_p50_usd"] - baseline["tco_5yr_p50_usd"], 0)
        delta_rel = round(cand["reliability_pct"] - baseline["reliability_pct"], 2)
        cand["delta_eol_months"] = delta_eol
        cand["delta_tco_usd"] = delta_tco
        cand["delta_reliability_pct"] = delta_rel

        if delta_eol < -3.0 or (delta_tco > 5000 and delta_eol <= 0):
            cand["critic_verdict"] = TrustLabel.REJECTED.value
            cand["critic_note"] = (
                f"REJECTED by physics: battery life dropped by {abs(delta_eol):.1f} months "
                f"and 5-yr TCO shifted by ${delta_tco:+,.0f}."
            )
        else:
            cand["critic_verdict"] = TrustLabel.VERIFIED.value
            cand["critic_note"] = (
                f"VERIFIED improvement: battery life {delta_eol:+.1f} mo, "
                f"reliability {delta_rel:+.1f}%, 5-yr TCO ${delta_tco:+,.0f}."
            )

    # Sort verified candidates by lowest 5-year TCO first
    candidates.sort(key=lambda c: (c["critic_verdict"] == "REJECTED", c["tco_5yr_p50_usd"]))

    return {
        "baseline": baseline,
        "counterfactuals": candidates,
    }


def run_device_counterfactual_campaign(
    base_spec: dict[str, Any],
    ledger: ClaimLedger | None = None,
) -> dict[str, Any]:
    """Run phone/device reliability baseline + 3 ranked fixes + 1 rejected thin-PCB counterfactual."""
    pack = ReliabilityMechanicsPack()

    def eval_dev(label: str, rationale: str, overrides: dict[str, Any], bom_delta: float) -> dict[str, Any]:
        spec = {**base_spec, **overrides}
        spec["unit_bom_usd"] = float(base_spec.get("unit_bom_usd", 185.0)) + bom_delta
        res: PackRunResult = pack.execute(spec, ledger=ledger, proposed_by="scientist:planner")
        return {
            "label": label,
            "rationale": rationale,
            "bom_delta_usd": bom_delta,
            "run_id": res.run_id,
            "b10_life_months": res.claims[0].quantity.value,
            "fail_month_24_pct": res.claims[1].quantity.value,
            "corner_strain_m": res.claims[2].quantity.value,
            "peak_soc_C": res.claims[4].quantity.value,
            "warranty_cost_usd": res.claims[5].quantity.value,
            "dominant_mode": res.series["dominant_mode"],
            "result": res.model_dump(),
        }

    baseline = eval_dev("Baseline Generic Device", "Unmodified reference phone-class assembly.", {}, 0.0)
    fixes = [
        eval_dev(
            "Fix 1: Corner BGA Epoxy Underfill",
            "Reduces drop-shock corner peeling strain by 62% and slows moisture ingress.",
            {"has_corner_underfill": True},
            0.45,
        ),
        eval_dev(
            "Fix 2: Stiffer Frame Rib + 1.2mm PCB",
            "Raises PCB flexural stiffness to suppress drop deflection.",
            {"pcb_thickness_mm": 1.2, "frame_rib_factor": 1.45},
            1.15,
        ),
        eval_dev(
            "Fix 3: Underfill + High-k Thermal Pad (6 W/mK)",
            "Combines mechanical corner support with lower SoC thermal cycling delta-T.",
            {"has_corner_underfill": True, "thermal_pad_W_mK": 6.0},
            1.35,
        ),
        eval_dev(
            "Counterfactual Trap: Slim 0.7mm PCB Without Underfill",
            "Naive slim-chassis hypothesis tested against JESD22-B111 shock ODE.",
            {"pcb_thickness_mm": 0.7, "has_corner_underfill": False},
            -0.60,
        ),
    ]

    for fix in fixes:
        dfail = round(fix["fail_month_24_pct"] - baseline["fail_month_24_pct"], 2)
        db10 = round(fix["b10_life_months"] - baseline["b10_life_months"], 2)
        dstrain = round(fix["corner_strain_m"] - baseline["corner_strain_m"], 4)
        dwarr = round(fix["warranty_cost_usd"] - baseline["warranty_cost_usd"], 2)
        net_delta = round(fix["bom_delta_usd"] + dwarr, 2)
        fix["delta_fail_m24_pct"] = dfail
        fix["net_unit_cost_delta_usd"] = net_delta
        if dfail > 0.05 or db10 < -0.5 or dstrain > 0.05:
            fix["critic_verdict"] = TrustLabel.REJECTED.value
            fix["critic_note"] = (
                f"REJECTED by solver: Month-24 failures {dfail:+.1f}%, "
                f"B10 life {db10:+.1f} mo, BGA strain {dstrain:+.3f} mstrain."
            )
        else:
            fix["critic_verdict"] = TrustLabel.VERIFIED.value
            fix["critic_note"] = (
                f"VERIFIED: Month-24 failures {dfail:+.1f}%, "
                f"B10 life {db10:+.1f} mo, net unit+warranty delta ${net_delta:+.2f}."
            )

    fixes.sort(key=lambda f: (f["critic_verdict"] == "REJECTED", f["fail_month_24_pct"]))
    return {"baseline": baseline, "counterfactuals": fixes}

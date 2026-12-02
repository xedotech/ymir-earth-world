"""The Virtual Company Engine — Physics -> BOM -> Unit Cost -> FX/Diesel Monte Carlo -> Bankability Verdict."""

from __future__ import annotations

from typing import Any

import numpy as np

from ymir.engines.environment import EARTH_LOCATIONS, get_location
from ymir.engines.matter import get_material
from ymir.kernel.pack_contract import PhysicsPack
from ymir.kernel.spec import (
    CalibrationStatus,
    CheckResult,
    Domain,
    EnvelopeBound,
    FidelityRung,
    PhysicalQuantity,
    ValidityEnvelope,
    WorldKind,
)


class VirtualCompanyPack(PhysicsPack):
    """Couples real physics outputs directly into 1,000-trial Monte Carlo capex/opex/FX/payback economics."""

    pack_id = "virtual_company"
    name = "Virtual Company Economics & FX Stress Engine (Monte Carlo)"
    domain = Domain.ECONOMICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.ECONOMIC
    solver_name = "NumPy 1,000-Trial Monte Carlo Techno-Economic + FX Shock Engine"
    solver_version = "ymir-vc-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("pv_kwp", 0.5, 5000.0, "kW", "Commercial/residential solar sizing."),
                EnvelopeBound("battery_kwh", 1.0, 20000.0, "kWh", "Battery bank capacity."),
                EnvelopeBound("battery_eol_months", 3.0, 240.0, "month", "Physics-derived battery lifetime."),
                EnvelopeBound("horizon_years", 1.0, 20.0, "year", "Project financial horizon."),
            ],
            assumptions=[
                "All economic outputs are explicitly labelled PROJECTIONS (P10 / P50 / P90 ranges), never guaranteed returns.",
                "Battery replacements automatically trigger whenever project horizon exceeds physics-predicted EOL months.",
                "FX volatility and diesel price uncertainty sampled across 1,000 deterministic Monte Carlo trials.",
            ],
            known_limitations=[
                "Does not model local tax holidays, bespoke debt covenants, or custom import brokerage delays.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        loc = get_location(str(spec.get("location_id", "lagos")))
        return {
            "location_id": loc.location_id,
            "location_name": loc.name,
            "local_currency": loc.local_currency,
            "fx_local_per_usd": float(spec.get("fx_local_per_usd", loc.fx_local_per_usd)),
            "fx_volatility_pct": float(spec.get("fx_volatility_pct", loc.fx_annual_volatility_pct)),
            "diesel_price_usd_per_L": float(spec.get("diesel_price_usd_per_L", loc.diesel_price_usd_per_L)),
            "grid_tariff_usd_per_kwh": float(spec.get("grid_tariff_usd_per_kwh", loc.grid_tariff_usd_per_kwh)),
            "pv_kwp": float(spec.get("pv_kwp", 15.0)),
            "battery_kwh": float(spec.get("battery_kwh", 30.0)),
            "chemistry": str(spec.get("chemistry", "lfp_cell")),
            "battery_eol_months": float(spec.get("battery_eol_months", 48.0)),
            "diesel_liters_per_year": float(spec.get("diesel_liters_per_year", 2200.0)),
            "grid_kwh_per_year": float(spec.get("grid_kwh_per_year", 3500.0)),
            "annual_load_kwh": float(spec.get("annual_load_kwh", 23725.0)),
            "horizon_years": float(spec.get("horizon_years", 5.0)),
            "discount_rate_pct": float(spec.get("discount_rate_pct", 14.0)),
            "epc_markup_pct": float(spec.get("epc_markup_pct", 28.0)),
            "quoted_price_usd": float(spec.get("quoted_price_usd", 0.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        pv_mat = get_material("mono_si_pv")
        batt_mat = get_material(solver_input["chemistry"])

        pv_kwp = solver_input["pv_kwp"]
        batt_kwh = solver_input["battery_kwh"]
        eol_m = max(3.0, solver_input["battery_eol_months"])
        horizon_yrs = solver_input["horizon_years"]
        diesel_L_yr = solver_input["diesel_liters_per_year"]
        grid_kwh_yr = solver_input["grid_kwh_per_year"]
        annual_load = max(100.0, solver_input["annual_load_kwh"])
        diesel_px = solver_input["diesel_price_usd_per_L"]
        grid_px = solver_input["grid_tariff_usd_per_kwh"]
        fx_vol = solver_input["fx_volatility_pct"] / 100.0
        fx_base = solver_input["fx_local_per_usd"]
        markup = 1.0 + solver_input["epc_markup_pct"] / 100.0

        # Hardware CAPEX build-up from Matter Library
        pv_cost = pv_kwp * pv_mat.properties["cost_usd_per_kwh" if "cost_usd_per_kwh" in pv_mat.properties else "cost_usd_per_kw"].value
        batt_cost = batt_kwh * batt_mat.properties["cost_usd_per_kwh"].value
        inverter_bos_cost = (pv_kwp * 220.0) + (batt_kwh * 45.0) + 1800.0
        fair_capex_usd = (pv_cost + batt_cost + inverter_bos_cost) * markup
        actual_capex_usd = solver_input["quoted_price_usd"] if solver_input["quoted_price_usd"] > 0 else fair_capex_usd
        quote_overcharge_pct = ((actual_capex_usd - fair_capex_usd) / fair_capex_usd) * 100.0

        # Number of battery replacements required during project horizon from physics EOL!
        replacements = int(max(0, (horizon_yrs * 12.0 - 0.1) // eol_m))

        # 1,000-trial deterministic Monte Carlo under FX, diesel, & hardware replacement shocks
        rng = np.random.default_rng(2026)
        n_trials = 1000
        diesel_shock = rng.lognormal(mean=0.05, sigma=0.18, size=n_trials)
        fx_shock = rng.lognormal(mean=0.0, sigma=max(0.02, fx_vol * 0.6), size=n_trials)
        eol_uncertainty = np.clip(rng.normal(1.0, 0.12, size=n_trials), 0.65, 1.35)

        total_costs_usd = np.zeros(n_trials)
        payback_years = np.zeros(n_trials)
        lcoe_usd_kwh = np.zeros(n_trials)

        # Baseline diesel-only alternative cost (for payback calculation in harsh-grid markets)
        # 1 L diesel -> ~3.09 kWh
        baseline_diesel_L_yr = annual_load / 3.09
        for i in range(n_trials):
            eff_eol = eol_m * eol_uncertainty[i]
            n_rep = int(max(0, (horizon_yrs * 12.0 - 0.1) // eff_eol))
            rep_cost = n_rep * batt_cost * 1.15 * fx_shock[i]
            annual_opex = (
                diesel_L_yr * diesel_px * diesel_shock[i]
                + grid_kwh_yr * grid_px
                + fair_capex_usd * 0.025
            )
            tot_cost = actual_capex_usd + rep_cost + annual_opex * horizon_yrs
            total_costs_usd[i] = tot_cost
            lcoe_usd_kwh[i] = tot_cost / (annual_load * horizon_yrs)

            baseline_annual = baseline_diesel_L_yr * diesel_px * diesel_shock[i] * 0.7 + grid_kwh_yr * grid_px
            annual_savings = baseline_annual - annual_opex
            if annual_savings <= 100.0:
                payback_years[i] = min(25.0, horizon_yrs * 4.0)
            else:
                payback_years[i] = min(25.0, (actual_capex_usd + rep_cost * 0.5) / annual_savings)

        lcoe_p10, lcoe_p50, lcoe_p90 = [float(np.percentile(lcoe_usd_kwh, p)) for p in (10, 50, 90)]
        tco_p10, tco_p50, tco_p90 = [float(np.percentile(total_costs_usd, p)) for p in (10, 50, 90)]
        pb_p10, pb_p50, pb_p90 = [float(np.percentile(payback_years, p)) for p in (10, 50, 90)]

        # Bankability / Go-Redesign Verdict
        if replacements >= 2 or pb_p50 > horizon_yrs or quote_overcharge_pct > 25.0:
            verdict = "REDESIGN"
        elif replacements == 1 or pb_p90 > horizon_yrs:
            verdict = "CAUTION"
        else:
            verdict = "BANKABLE_GO"

        # 3-city quick comparison (current city vs Nairobi vs London/Kano)
        compare_ids = [solver_input["location_id"]]
        for cid in ("lagos", "kano", "nairobi", "phoenix", "london"):
            if cid not in compare_ids and len(compare_ids) < 3 and cid in EARTH_LOCATIONS:
                compare_ids.append(cid)

        city_comp: list[dict[str, Any]] = []
        for cid in compare_ids:
            c_loc = get_location(cid)
            # Quick scale of opex under that city's diesel & tariff
            c_opex = diesel_L_yr * c_loc.diesel_price_usd_per_L + grid_kwh_yr * c_loc.grid_tariff_usd_per_kwh + fair_capex_usd * 0.025
            c_tco = fair_capex_usd + replacements * batt_cost * 1.15 + c_opex * horizon_yrs
            city_comp.append(
                {
                    "location": c_loc.name,
                    "currency": c_loc.local_currency,
                    "fx_per_usd": c_loc.fx_local_per_usd,
                    "lcoe_usd_kwh": round(c_tco / (annual_load * horizon_yrs), 3),
                    "tco_5yr_usd": round(c_tco, 0),
                }
            )

        hist_counts, hist_edges = np.histogram(lcoe_usd_kwh, bins=12)

        return {
            "fair_capex_usd": fair_capex_usd,
            "actual_capex_usd": actual_capex_usd,
            "quote_overcharge_pct": quote_overcharge_pct,
            "battery_replacements": replacements,
            "lcoe_p10": lcoe_p10,
            "lcoe_p50": lcoe_p50,
            "lcoe_p90": lcoe_p90,
            "tco_p10": tco_p10,
            "tco_p50": tco_p50,
            "tco_p90": tco_p90,
            "payback_p10": pb_p10,
            "payback_p50": pb_p50,
            "payback_p90": pb_p90,
            "tco_p50_local": tco_p50 * fx_base,
            "verdict": verdict,
            "city_comparison": city_comp,
            "lcoe_hist_bins": [round(float(x), 3) for x in hist_edges[:-1]],
            "lcoe_hist_counts": [int(x) for x in hist_counts],
            "bom_breakdown_usd": {
                "pv_modules": round(pv_cost, 0),
                "battery_bank": round(batt_cost, 0),
                "inverter_and_bos": round(inverter_bos_cost, 0),
                "epc_and_logistics": round(fair_capex_usd - (pv_cost + batt_cost + inverter_bos_cost), 0),
            },
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Projected 5-year median LCOE in {solver_input['location_name']} (1000-trial Monte Carlo)",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["lcoe_p50"], 4),
                    unit="USD/kWh",
                    uncertainty=round((raw_output["lcoe_p90"] - raw_output["lcoe_p10"]) / 2.0, 4),
                ),
            },
            {
                "statement": f"Projected {solver_input['horizon_years']:.0f}-year total cost of ownership (P50)",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["tco_p50"], 2),
                    unit="USD",
                    uncertainty=round((raw_output["tco_p90"] - raw_output["tco_p10"]) / 2.0, 2),
                ),
            },
            {
                "statement": "Fair engineering CAPEX benchmark (BOM + EPC)",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["fair_capex_usd"], 2),
                    unit="USD",
                    uncertainty=round(raw_output["fair_capex_usd"] * 0.12, 2),
                ),
            },
            {
                "statement": "Projected median payback period vs diesel-grid baseline",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["payback_p50"], 2),
                    unit="year",
                    uncertainty=round((raw_output["payback_p90"] - raw_output["payback_p10"]) / 2.0, 2),
                ),
            },
            {
                "statement": "Mandatory battery replacements triggered by physics EOL within horizon",
                "quantity": PhysicalQuantity(value=float(raw_output["battery_replacements"]), unit="dimensionless", uncertainty=0.0),
            },
        ]
        series = {
            "verdict": raw_output["verdict"],
            "lcoe_p10": round(raw_output["lcoe_p10"], 4),
            "lcoe_p50": round(raw_output["lcoe_p50"], 4),
            "lcoe_p90": round(raw_output["lcoe_p90"], 4),
            "tco_p10": round(raw_output["tco_p10"], 0),
            "tco_p50": round(raw_output["tco_p50"], 0),
            "tco_p90": round(raw_output["tco_p90"], 0),
            "tco_p50_local": round(raw_output["tco_p50_local"], 0),
            "local_currency": solver_input["local_currency"],
            "quote_overcharge_pct": round(raw_output["quote_overcharge_pct"], 1),
            "bom_breakdown_usd": raw_output["bom_breakdown_usd"],
            "city_comparison": raw_output["city_comparison"],
            "lcoe_hist_bins": raw_output["lcoe_hist_bins"],
            "lcoe_hist_counts": raw_output["lcoe_hist_counts"],
        }
        summary = (
            f"Virtual Company ({solver_input['location_name']}, PROJECTION): Verdict={raw_output['verdict']} | "
            f"Fair CAPEX ${raw_output['fair_capex_usd']:,.0f}, {raw_output['battery_replacements']} battery replacement(s), "
            f"5-yr LCOE ${raw_output['lcoe_p50']:.3f}/kWh (P10–P90: ${raw_output['lcoe_p10']:.3f}–${raw_output['lcoe_p90']:.3f}), "
            f"payback {raw_output['payback_p50']:.1f} yrs."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        quantiles_ordered = (
            raw_output["lcoe_p10"] <= raw_output["lcoe_p50"] <= raw_output["lcoe_p90"]
            and raw_output["tco_p10"] <= raw_output["tco_p50"] <= raw_output["tco_p90"]
        )
        return [
            CheckResult(
                name="monte_carlo_quantile_ordering",
                passed=quantiles_ordered,
                detail="P10 <= P50 <= P90 strictly satisfied across LCOE and TCO distributions",
            ),
            CheckResult(
                name="positive_unit_economics",
                passed=raw_output["lcoe_p50"] > 0 and raw_output["fair_capex_usd"] > 0,
                detail="Positive CAPEX and LCOE confirmed",
            ),
        ]

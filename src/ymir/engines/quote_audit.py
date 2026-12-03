"""Real EPC Solar + Battery + Inverter Quote & BMS Telemetry Underwriting Engine."""

from __future__ import annotations

import csv
import io
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field

from ymir.engines.economics import VirtualCompanyPack
from ymir.engines.environment import get_location
from ymir.kernel.gap import RealityGapMeter
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import sha256_of
from ymir.packs.battery import BatteryElectrochemPack
from ymir.packs.energy_microgrid import EnergyMicrogridPack

CURRENCY_FX_PER_USD: dict[str, float] = {
    "USD": 1.0,
    "NGN": 1580.0,
    "KES": 129.0,
    "INR": 84.5,
    "SAR": 3.75,
    "GBP": 0.79,
    "EUR": 0.92,
    "JPY": 152.0,
    "ISK": 138.0,
    "ZAR": 18.2,
    "GHS": 15.8,
    "BRL": 5.8,
}


class QuoteAuditSpec(BaseModel):
    project_name: str = Field(default="Commercial Solar-Battery Microgrid")
    epc_vendor: str = Field(default="Submitted EPC Proposal")
    location_id: str = Field(default="lagos")
    currency: str = Field(default="USD")
    quoted_total_amount: float = Field(default=32000.0, gt=0.0)
    pv_kwp: float = Field(default=15.0, ge=0.5, le=5000.0)
    battery_kwh: float = Field(default=25.0, ge=1.0, le=20000.0)
    inverter_kva: float = Field(default=15.0, ge=1.0, le=5000.0)
    chemistry: str = Field(default="nmc_cell")
    daily_load_kwh: float = Field(default=65.0, ge=1.0, le=30000.0)
    installer_claimed_life_years: float = Field(default=5.0, ge=0.5, le=20.0)
    inverter_room_temp_C: float = Field(default=40.0, ge=-10.0, le=60.0)
    cooling_factor: float = Field(default=1.0, ge=0.4, le=4.0)
    has_diesel_backup: bool = Field(default=True)
    horizon_years: float = Field(default=5.0, ge=1.0, le=15.0)
    bms_csv_text: str | None = Field(default=None)


def _evaluate_bms_telemetry(
    bms_csv_text: str | None,
    batt_series: dict[str, Any],
    project_name: str,
    ledger: ClaimLedger | None,
) -> dict[str, Any] | None:
    if not bms_csv_text or not bms_csv_text.strip():
        return None
    reader = csv.DictReader(io.StringIO(bms_csv_text.strip()))
    rows = [r for r in reader if any((v or "").strip() for v in r.values())]
    if not rows:
        return None

    meter = RealityGapMeter()
    cols = {k.strip().lower(): k for k in rows[0] if k}

    if "predicted" in cols and "measured" in cols:
        report = meter.calibrate_from_csv_rows(
            pack_id="battery_electrochem",
            anchor_name=f"BMS Telemetry: {project_name}",
            rows=rows,
            predicted_key=cols["predicted"],
            measured_key=cols["measured"],
            tolerance_pct=10.0,
            ledger=ledger,
        )
        return {
            "mode": "direct_predicted_vs_measured",
            **report.model_dump(),
        }

    # Support real BMS SOH logs: month + soh_pct (or measured_soh / soh)
    month_col = cols.get("month") or cols.get("months")
    soh_col = cols.get("soh_pct") or cols.get("measured_soh") or cols.get("soh")
    if month_col and soh_col:
        pred_months: list[int] = batt_series.get("months", [])
        pred_soh: list[float] = batt_series.get("soh_pct", [])
        if pred_months and pred_soh:
            predicted_pts: list[float] = []
            measured_pts: list[float] = []
            for row in rows:
                try:
                    m_val = round(float(row[month_col]))
                    s_val = float(row[soh_col])
                except (ValueError, TypeError):
                    continue
                idx = max(0, min(len(pred_soh) - 1, m_val))
                predicted_pts.append(float(pred_soh[idx]))
                measured_pts.append(s_val)
            if predicted_pts:
                report = meter.evaluate(
                    pack_id="battery_electrochem",
                    anchor_name=f"BMS Field SOH Log: {project_name}",
                    anchor_source="Uploaded BMS CSV telemetry vs PyBaMM/Arrhenius trajectory",
                    predicted=predicted_pts,
                    measured=measured_pts,
                    tolerance_pct=8.0,
                    envelope_note="Site BMS field SOH validation against solver degradation trajectory",
                    ledger=ledger,
                )
                return {
                    "mode": "bms_month_soh_vs_pybamm",
                    **report.model_dump(),
                }

    return {
        "mode": "unrecognized_columns",
        "error": f"CSV columns {sorted(cols.keys())} did not match (predicted, measured) or (month, soh_pct).",
    }


def run_quote_underwriting_audit(
    spec: QuoteAuditSpec,
    ledger: ClaimLedger | None = None,
) -> dict[str, Any]:
    """Run full 3-solver physics + Monte Carlo underwriting audit on a real EPC quote + optional BMS CSV."""
    loc = get_location(spec.location_id)
    currency = spec.currency.strip().upper()
    fx_rate = CURRENCY_FX_PER_USD.get(currency, loc.fx_local_per_usd if currency == loc.local_currency else 1.0)
    quoted_usd = round(spec.quoted_total_amount / max(fx_rate, 1e-6), 2)

    microgrid_pack = EnergyMicrogridPack()
    battery_pack = BatteryElectrochemPack()
    econ_pack = VirtualCompanyPack()

    # 1. Real pvlib 30-day dispatch + 72h cloudy blackout test
    mg_res = microgrid_pack.execute(
        {
            "location_id": loc.location_id,
            "pv_kwp": spec.pv_kwp,
            "battery_kwh": spec.battery_kwh,
            "chemistry": spec.chemistry,
            "daily_load_kwh": spec.daily_load_kwh,
            "has_diesel_backup": spec.has_diesel_backup,
            "cloudy_week_stress": True,
            "days": 30,
        },
        ledger=ledger,
        proposed_by="quote-underwriter",
    )

    reliability_pct = mg_res.claims[0].quantity.value
    solar_fraction_pct = mg_res.claims[1].quantity.value
    diesel_L_yr = mg_res.claims[2].quantity.value
    eff_daily_cycles = max(0.35, min(3.5, mg_res.claims[3].quantity.value))
    peak_pv_temp_C = mg_res.claims[4].quantity.value
    grid_kwh_yr = mg_res.claims[5].quantity.value
    annual_load_kwh = float(mg_res.series.get("annual_load_kwh", spec.daily_load_kwh * 365.0))
    peak_load_kw = max(mg_res.series.get("load_kw", [spec.daily_load_kwh / 16.0]))

    # 2. Real PyBaMM + Arrhenius harsh-room battery degradation
    c_rate = max(0.15, min(2.5, peak_load_kw / max(spec.battery_kwh, 1.0)))
    dod_pct = 55.0 if spec.chemistry == "lead_acid_tubular" else 80.0
    batt_res = battery_pack.execute(
        {
            "chemistry": spec.chemistry,
            "ambient_temp_C": spec.inverter_room_temp_C,
            "c_rate": round(c_rate, 3),
            "daily_cycles": round(eff_daily_cycles, 3),
            "dod_pct": dod_pct,
            "pack_capacity_kwh": spec.battery_kwh,
            "horizon_years": spec.horizon_years,
            "cooling_factor": spec.cooling_factor,
        },
        ledger=ledger,
        proposed_by="quote-underwriter",
    )

    physics_eol_months = batt_res.claims[0].quantity.value
    peak_cell_temp_C = batt_res.claims[1].quantity.value
    soh_month_24 = batt_res.claims[2].quantity.value
    arrhenius_accel = batt_res.claims[3].quantity.value
    runaway_margin_C = batt_res.claims[5].quantity.value

    # 3. Real 1,000-trial Monte Carlo Fair CAPEX & 5-year FX/Diesel economics
    econ_res = econ_pack.execute(
        {
            "location_id": loc.location_id,
            "pv_kwp": spec.pv_kwp,
            "battery_kwh": spec.battery_kwh,
            "chemistry": spec.chemistry,
            "battery_eol_months": physics_eol_months,
            "diesel_liters_per_year": diesel_L_yr,
            "grid_kwh_per_year": grid_kwh_yr,
            "annual_load_kwh": annual_load_kwh,
            "horizon_years": spec.horizon_years,
            "quoted_price_usd": quoted_usd,
        },
        ledger=ledger,
        proposed_by="quote-underwriter",
    )

    lcoe_p50 = econ_res.claims[0].quantity.value
    tco_p50_usd = econ_res.claims[1].quantity.value
    fair_capex_usd = econ_res.claims[2].quantity.value
    payback_p50_yr = econ_res.claims[3].quantity.value
    replacements_5yr = int(econ_res.claims[4].quantity.value)
    overcharge_pct = float(econ_res.series["quote_overcharge_pct"])
    overcharge_usd = round(quoted_usd - fair_capex_usd, 2)
    fair_capex_local = round(fair_capex_usd * fx_rate, 0)

    # 4. Installer Claim vs Physics Reality Gap + Red Flags
    claimed_months = round(spec.installer_claimed_life_years * 12.0, 1)
    life_gap_months = round(claimed_months - physics_eol_months, 1)
    inverter_kw_cap = spec.inverter_kva * 0.85

    red_flags: list[dict[str, str]] = []
    if overcharge_pct > 25.0:
        red_flags.append(
            {
                "severity": "CRITICAL",
                "code": "CAPEX_OVERCHARGE",
                "title": f"Quoted price is {overcharge_pct:+.1f}% above fair BOM+EPC benchmark",
                "detail": (
                    f"Quoted {currency} {spec.quoted_total_amount:,.0f} (~${quoted_usd:,.0f}) vs fair engineering "
                    f"benchmark ${fair_capex_usd:,.0f} ({currency} {fair_capex_local:,.0f}). Potential savings: ${overcharge_usd:,.0f}."
                ),
            }
        )
    elif overcharge_pct > 12.0:
        red_flags.append(
            {
                "severity": "WARN",
                "code": "CAPEX_PREMIUM",
                "title": f"Quote carries a {overcharge_pct:+.1f}% EPC pricing premium",
                "detail": f"Request itemized PV, battery, inverter, and logistics breakdown against ${fair_capex_usd:,.0f} benchmark.",
            }
        )

    if life_gap_months > 12.0:
        red_flags.append(
            {
                "severity": "CRITICAL",
                "code": "BATTERY_LIFE_OVERCLAIM",
                "title": f"Installer claims {claimed_months:.0f} mo life, PyBaMM predicts {physics_eol_months:.1f} mo",
                "detail": (
                    f"At {spec.inverter_room_temp_C:.1f}°C room temp ({arrhenius_accel:.2f}x Arrhenius acceleration, "
                    f"{peak_cell_temp_C:.1f}°C peak cell temp), {spec.chemistry} hits 80% SOH {life_gap_months:.1f} months earlier "
                    f"than claimed, triggering {replacements_5yr} unplanned replacement(s)."
                ),
            }
        )
    elif life_gap_months > 3.0:
        red_flags.append(
            {
                "severity": "WARN",
                "code": "BATTERY_LIFE_TIGHT",
                "title": f"Battery life trails installer claim by {life_gap_months:.1f} months",
                "detail": f"Add active room cooling or upgrade chemistry to meet the {claimed_months:.0f}-month warranty target.",
            }
        )

    if reliability_pct < 95.0:
        red_flags.append(
            {
                "severity": "CRITICAL",
                "code": "BLACKOUT_RISK",
                "title": f"Site drops power during 72h cloudy blackout (reliability {reliability_pct:.1f}%)",
                "detail": "Storage or PV array is undersized for multi-day cloud/grid outages without backup fuel.",
            }
        )

    if peak_cell_temp_C > 45.0 or runaway_margin_C < 45.0:
        red_flags.append(
            {
                "severity": "CRITICAL" if runaway_margin_C < 30.0 else "WARN",
                "code": "THERMAL_STRESS",
                "title": f"Elevated battery peak temperature ({peak_cell_temp_C:.1f}°C)",
                "detail": f"Thermal runaway safety margin is {runaway_margin_C:.1f}°C; active ventilation or LFP chemistry strongly advised.",
            }
        )

    if inverter_kw_cap < peak_load_kw * 1.15:
        red_flags.append(
            {
                "severity": "WARN",
                "code": "INVERTER_UNDERSIZED",
                "title": f"Inverter ({spec.inverter_kva:.1f} kVA / {inverter_kw_cap:.1f} kW) tight vs peak load ({peak_load_kw:.1f} kW)",
                "detail": "Less than 15% surge headroom for motor/AC compressor starting currents.",
            }
        )

    if not red_flags:
        red_flags.append(
            {
                "severity": "PASS",
                "code": "ENGINEERING_CLEAN",
                "title": "Quote aligns with physics & fair BOM pricing envelope",
                "detail": "Pricing, 72h blackout survival, and harsh-climate battery longevity are all within bankable thresholds.",
            }
        )

    # 5. Bankability Verdict
    if overcharge_pct > 30.0 or life_gap_months > 24.0 or reliability_pct < 85.0 or runaway_margin_C < 30.0:
        verdict = "REJECT_QUOTE"
    elif life_gap_months > 10.0 or reliability_pct < 96.0 or replacements_5yr >= 2:
        verdict = "REDESIGN_HARDWARE"
    elif overcharge_pct > 15.0:
        verdict = "NEGOTIATE_PRICE"
    else:
        verdict = "BANKABLE_GO"

    # 6. Optional BMS Field Telemetry Calibration
    bms_calibration = _evaluate_bms_telemetry(spec.bms_csv_text, batt_res.series, spec.project_name, ledger)

    # 7. Real Solver-Verified Counter-Specs (NOT guessed!)
    counter_specs: list[dict[str, Any]] = []

    # Counter-spec 1: Negotiated Fair CAPEX on same hardware
    econ_fair = econ_pack.execute(
        {
            "location_id": loc.location_id,
            "pv_kwp": spec.pv_kwp,
            "battery_kwh": spec.battery_kwh,
            "chemistry": spec.chemistry,
            "battery_eol_months": physics_eol_months,
            "diesel_liters_per_year": diesel_L_yr,
            "grid_kwh_per_year": grid_kwh_yr,
            "annual_load_kwh": annual_load_kwh,
            "horizon_years": spec.horizon_years,
            "quoted_price_usd": fair_capex_usd,
        },
        ledger=ledger,
        proposed_by="quote-counter-spec",
    )
    counter_specs.append(
        {
            "label": "Option A · Negotiate Quote to Fair Engineering CAPEX",
            "changes": f"Keep {spec.pv_kwp:.1f} kWp / {spec.battery_kwh:.1f} kWh {spec.chemistry}, negotiate EPC price down to benchmark",
            "capex_usd": round(fair_capex_usd, 0),
            "capex_local": round(fair_capex_usd * fx_rate, 0),
            "eol_months": round(physics_eol_months, 1),
            "reliability_pct": round(reliability_pct, 1),
            "tco_5yr_usd": round(econ_fair.claims[1].quantity.value, 0),
            "lcoe_usd_kwh": round(econ_fair.claims[0].quantity.value, 3),
            "savings_vs_quote_5yr_usd": round(tco_p50_usd - econ_fair.claims[1].quantity.value, 0),
            "run_id": econ_fair.run_id,
        }
    )

    # Counter-spec 2: Upgrade to LFP + Ventilated 28°C Battery Room
    batt_lfp_cool = battery_pack.execute(
        {
            "chemistry": "lfp_cell",
            "ambient_temp_C": min(spec.inverter_room_temp_C, 28.0),
            "c_rate": round(c_rate, 3),
            "daily_cycles": round(eff_daily_cycles, 3),
            "dod_pct": 80.0,
            "pack_capacity_kwh": spec.battery_kwh,
            "horizon_years": spec.horizon_years,
            "cooling_factor": 2.2,
        },
        ledger=ledger,
        proposed_by="quote-counter-spec",
    )
    lfp_eol_m = batt_lfp_cool.claims[0].quantity.value
    econ_lfp_cool = econ_pack.execute(
        {
            "location_id": loc.location_id,
            "pv_kwp": spec.pv_kwp,
            "battery_kwh": spec.battery_kwh,
            "chemistry": "lfp_cell",
            "battery_eol_months": lfp_eol_m,
            "diesel_liters_per_year": diesel_L_yr,
            "grid_kwh_per_year": grid_kwh_yr,
            "annual_load_kwh": annual_load_kwh,
            "horizon_years": spec.horizon_years,
        },
        ledger=ledger,
        proposed_by="quote-counter-spec",
    )
    counter_specs.append(
        {
            "label": "Option B · LFP Chemistry + Ventilated 28°C Battery Room",
            "changes": "Switch to LFP + active louver/split-AC cooling (28°C room) at fair CAPEX",
            "capex_usd": round(econ_lfp_cool.claims[2].quantity.value, 0),
            "capex_local": round(econ_lfp_cool.claims[2].quantity.value * fx_rate, 0),
            "eol_months": round(lfp_eol_m, 1),
            "reliability_pct": round(reliability_pct, 1),
            "tco_5yr_usd": round(econ_lfp_cool.claims[1].quantity.value, 0),
            "lcoe_usd_kwh": round(econ_lfp_cool.claims[0].quantity.value, 3),
            "savings_vs_quote_5yr_usd": round(tco_p50_usd - econ_lfp_cool.claims[1].quantity.value, 0),
            "run_id": econ_lfp_cool.run_id,
        }
    )

    # Counter-spec 3: Zero-Blackout Resilience Spec (+20% PV, +35% LFP Storage, 28°C Room)
    pv_plus = round(spec.pv_kwp * 1.2, 1)
    batt_plus = round(spec.battery_kwh * 1.35, 1)
    mg_plus = microgrid_pack.execute(
        {
            "location_id": loc.location_id,
            "pv_kwp": pv_plus,
            "battery_kwh": batt_plus,
            "chemistry": "lfp_cell",
            "daily_load_kwh": spec.daily_load_kwh,
            "has_diesel_backup": spec.has_diesel_backup,
            "cloudy_week_stress": True,
            "days": 30,
        },
        ledger=ledger,
        proposed_by="quote-counter-spec",
    )
    batt_plus_res = battery_pack.execute(
        {
            "chemistry": "lfp_cell",
            "ambient_temp_C": min(spec.inverter_room_temp_C, 28.0),
            "c_rate": round(max(0.12, peak_load_kw / max(batt_plus, 1.0)), 3),
            "daily_cycles": round(max(0.3, min(3.5, mg_plus.claims[3].quantity.value)), 3),
            "dod_pct": 80.0,
            "pack_capacity_kwh": batt_plus,
            "horizon_years": spec.horizon_years,
            "cooling_factor": 2.2,
        },
        ledger=ledger,
        proposed_by="quote-counter-spec",
    )
    econ_plus = econ_pack.execute(
        {
            "location_id": loc.location_id,
            "pv_kwp": pv_plus,
            "battery_kwh": batt_plus,
            "chemistry": "lfp_cell",
            "battery_eol_months": batt_plus_res.claims[0].quantity.value,
            "diesel_liters_per_year": mg_plus.claims[2].quantity.value,
            "grid_kwh_per_year": mg_plus.claims[5].quantity.value,
            "annual_load_kwh": annual_load_kwh,
            "horizon_years": spec.horizon_years,
        },
        ledger=ledger,
        proposed_by="quote-counter-spec",
    )
    counter_specs.append(
        {
            "label": "Option C · Zero-Blackout Bankable Spec (+20% PV / +35% LFP)",
            "changes": f"{pv_plus} kWp PV + {batt_plus} kWh LFP in cooled room (cuts diesel to {mg_plus.claims[2].quantity.value:.0f} L/yr)",
            "capex_usd": round(econ_plus.claims[2].quantity.value, 0),
            "capex_local": round(econ_plus.claims[2].quantity.value * fx_rate, 0),
            "eol_months": round(batt_plus_res.claims[0].quantity.value, 1),
            "reliability_pct": round(mg_plus.claims[0].quantity.value, 1),
            "tco_5yr_usd": round(econ_plus.claims[1].quantity.value, 0),
            "lcoe_usd_kwh": round(econ_plus.claims[0].quantity.value, 3),
            "savings_vs_quote_5yr_usd": round(tco_p50_usd - econ_plus.claims[1].quantity.value, 0),
            "run_id": econ_plus.run_id,
        }
    )

    best_savings = max(cs["savings_vs_quote_5yr_usd"] for cs in counter_specs)

    payload: dict[str, Any] = {
        "schema_version": "ymir.quote_underwriting.v1",
        "audited_at_utc": datetime.now(UTC).isoformat(),
        "project_name": spec.project_name,
        "epc_vendor": spec.epc_vendor,
        "location": {
            "location_id": loc.location_id,
            "name": loc.name,
            "country": loc.country,
            "climate_tag": loc.climate_tag,
            "grid_uptime_hours": loc.grid_uptime_hours_per_day,
        },
        "input_spec": spec.model_dump(exclude={"bms_csv_text"}),
        "verdict": verdict,
        "financials": {
            "currency": currency,
            "fx_per_usd": fx_rate,
            "quoted_amount_local": round(spec.quoted_total_amount, 2),
            "quoted_usd": quoted_usd,
            "fair_capex_usd": round(fair_capex_usd, 2),
            "fair_capex_local": fair_capex_local,
            "overcharge_usd": overcharge_usd,
            "overcharge_pct": round(overcharge_pct, 1),
            "tco_5yr_p10_usd": econ_res.series["tco_p10"],
            "tco_5yr_p50_usd": round(tco_p50_usd, 0),
            "tco_5yr_p90_usd": econ_res.series["tco_p90"],
            "lcoe_p50_usd_kwh": round(lcoe_p50, 4),
            "payback_p50_years": round(payback_p50_yr, 2),
            "replacements_in_horizon": replacements_5yr,
            "bom_breakdown_usd": econ_res.series["bom_breakdown_usd"],
            "max_5yr_savings_usd": round(best_savings, 0),
        },
        "physics_audit": {
            "installer_claimed_life_months": claimed_months,
            "physics_eol_months": round(physics_eol_months, 1),
            "life_gap_months": life_gap_months,
            "peak_cell_temp_C": round(peak_cell_temp_C, 1),
            "soh_month_24_pct": round(soh_month_24, 1),
            "arrhenius_accel_x": round(arrhenius_accel, 2),
            "thermal_runaway_margin_C": round(runaway_margin_C, 1),
            "reliability_72h_blackout_pct": round(reliability_pct, 2),
            "solar_fraction_pct": round(solar_fraction_pct, 2),
            "diesel_liters_per_year": round(diesel_L_yr, 1),
            "peak_pv_cell_temp_C": round(peak_pv_temp_C, 1),
            "effective_daily_cycles": round(eff_daily_cycles, 3),
            "peak_load_kw": round(peak_load_kw, 2),
            "soh_trajectory_months": batt_res.series["months"],
            "soh_trajectory_pct": batt_res.series["soh_pct"],
        },
        "red_flags": red_flags,
        "counter_specs": counter_specs,
        "bms_calibration": bms_calibration,
        "provenance": {
            "microgrid_run_id": mg_res.run_id,
            "battery_run_id": batt_res.run_id,
            "economics_run_id": econ_res.run_id,
            "claim_ids": [c.claim_id for c in (*mg_res.claims, *batt_res.claims, *econ_res.claims)],
            "solvers": [
                f"{microgrid_pack.solver_name} ({microgrid_pack.solver_version})",
                f"{battery_pack.solver_name} ({battery_pack.solver_version})",
                f"{econ_pack.solver_name} ({econ_pack.solver_version})",
            ],
        },
    }
    digest = sha256_of(payload)
    payload["audit_id"] = f"qa_{digest[:12]}"
    payload["bundle_sha256"] = digest
    return payload

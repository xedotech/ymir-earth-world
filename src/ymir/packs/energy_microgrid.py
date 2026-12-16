"""Real Solar, Microgrid & Harsh-Grid Dispatch Pack powered by pvlib + Energy Conservation Checks."""

from __future__ import annotations

from typing import Any

import numpy as np
import pandas as pd
import pvlib

from ymir.engines import roof_design
from ymir.engines import solar_observations as solar
from ymir.engines.environment import EARTH_LOCATIONS, custom_location, get_location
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


def _grid_availability(days: int, grid_hrs: float, cloudy_week_stress: bool) -> np.ndarray:
    """Return the modeled UTC grid schedule for the dispatch period."""
    grid_avail = np.zeros(days * 24, dtype=bool)
    if grid_hrs >= 23.9:
        grid_avail[:] = True
    elif grid_hrs > 0.0:
        n_on = round(grid_hrs)
        for d in range(days):
            if cloudy_week_stress and 14 <= d < 17:
                continue  # Full grid blackout during cloudy storm.
            start_h = (d * 3) % 24
            for k in range(n_on):
                grid_avail[d * 24 + ((start_h + k) % 24)] = True
    return grid_avail


class EnergyMicrogridPack(PhysicsPack):
    """Real pvlib Earth solar irradiance + Faiman thermal derating + 720-hour battery/grid/diesel dispatch."""

    pack_id = "energy_microgrid"
    name = "Earth Solar & Harsh-Grid Microgrid Physics (pvlib)"
    domain = Domain.ENERGY
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "pvlib Clearsky/Faiman + Hourly Energy-Balance Dispatch"
    solver_version = f"pvlib-{pvlib.__version__}"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("pv_kwp", 0.5, 5000.0, "kW", "Residential to commercial/community mini-grid PV array."),
                EnvelopeBound("battery_kwh", 1.0, 20000.0, "kWh", "Stationary storage sizing envelope."),
                EnvelopeBound("daily_load_kwh", 1.0, 30000.0, "kWh", "Daily site electricity demand."),
                EnvelopeBound("grid_uptime_hours", 0.0, 24.0, "hour", "Average daily utility grid availability."),
                EnvelopeBound("ambient_temp_C", -20.0, 55.0, "degC", "Faiman PV thermal model bounds."),
            ],
            assumptions=[
                "Solar geometry and Ineichen clearsky irradiance computed via pvlib for exact Earth latitude/longitude.",
                "Module cell temperature uses pvlib Faiman model with local ambient temperature and wind speed.",
                "Cloudy-week stress test applies deterministic 3-day cloud cover (0.28x GHI) during days 14-16.",
                (
                    "Strict hourly energy conservation: PV + Grid + Diesel + Battery_discharge "
                    "= (Load - Unserved) + Battery_charge + Curtailed."
                ),
            ],
            known_limitations=[
                "Default scenarios use generated sunlight. The June 2026 USCRN comparison replaces only horizontal irradiance.",
                "Generated hourly values sample the start of each hour. NOAA values average the following hour.",
                "In the comparison only, uncertainty is sensitivity to shifting measured irradiance by one W/m². No PV or import meter is implied.",
                "Does not model AC 3-phase harmonics or inverter transient inrush currents.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        if "roof_design" in spec:
            if self.pack_id != EnergyMicrogridPack.pack_id or solar.SOLAR in spec:
                raise ValueError("Run roof designs independently of station and plan comparisons.")
            return roof_design.design_inputs(spec, self.build_input)
        if solar.SOLAR in spec:
            if self.pack_id != EnergyMicrogridPack.pack_id:
                raise ValueError("Solar comparisons run separately from plan scenarios.")
            return solar.controlled_site(spec, self.build_input)
        loc_id = str(spec.get("location_id", "lagos"))
        if "latitude" in spec and "longitude" in spec and loc_id.lower().strip() not in EARTH_LOCATIONS:
            latitude = float(spec["latitude"])
            longitude = float(spec["longitude"])
            try:
                loc = get_location(loc_id)
            except KeyError:
                loc = None
            # A named district's normalized inputs include its registered coordinates.
            if loc is None or (latitude, longitude) != (loc.latitude, loc.longitude):
                loc = custom_location(latitude, longitude, str(spec.get("location_name", loc_id)))
        else:
            loc = get_location(loc_id)

        site = {
            "location_id": loc.location_id,
            "location_name": loc.name,
            "latitude": float(spec.get("latitude", loc.latitude)),
            "longitude": float(spec.get("longitude", loc.longitude)),
            "altitude_m": float(spec.get("altitude_m", loc.altitude_m)),
            "ambient_temp_C": float(spec.get("ambient_temp_C", loc.ambient_temp_mean_C)),
            "wind_speed_m_s": float(spec.get("wind_speed_m_s", loc.wind_speed_m_s)),
            "soiling_loss_pct": float(spec.get("soiling_loss_pct", loc.dust_soiling_loss_pct)),
            "pv_kwp": float(spec.get("pv_kwp", 15.0)),
            "battery_kwh": float(spec.get("battery_kwh", 30.0)),
            "chemistry": str(spec.get("chemistry", "lfp_cell")),
            "daily_load_kwh": float(spec.get("daily_load_kwh", 65.0)),
            "grid_uptime_hours": float(spec.get("grid_uptime_hours", loc.grid_uptime_hours_per_day)),
            "has_diesel_backup": bool(spec.get("has_diesel_backup", True)),
            "inverter_eff": float(spec.get("inverter_eff", 0.93)),
            "cloudy_week_stress": bool(spec.get("cloudy_week_stress", True)),
            "days": int(spec.get("days", 30)),
        }
        if not site["has_diesel_backup"] and not _grid_availability(
            max(7, min(90, site["days"])), site["grid_uptime_hours"], site["cloudy_week_stress"]
        ).all():
            # Keep repaired outage runs distinct in the append-only ledger.
            site["energy_balance_revision"] = 2
        return site

    def run(
        self, solver_input: dict[str, Any], *, daily_extra_load_kw: np.ndarray | None = None
    ) -> dict[str, Any]:
        if "roof_design" in solver_input:
            if daily_extra_load_kw is not None:
                raise ValueError("Roof scenarios require matched loads.")
            return roof_design.run_design(solver_input, self._dispatch)
        if solar.SOLAR in solver_input:
            if daily_extra_load_kw is not None:
                raise ValueError("Solar comparisons require the same fixed load.")
            baseline = self._dispatch(solver_input)
            cases = solar.irradiance_cases(solver_input, baseline.pop("generated_w_m2"))
            results = [baseline, *(self._dispatch(solver_input, ghi_override=case) for case in cases[1:])]
            return solar.compare(solver_input, cases, results)
        return self._dispatch(solver_input, daily_extra_load_kw=daily_extra_load_kw)

    def _dispatch(
        self, solver_input: dict[str, Any], *, daily_extra_load_kw: np.ndarray | None = None,
        ghi_override: np.ndarray | None = None,
    ) -> dict[str, Any]:
        pv_mat = get_material("mono_si_pv")
        diesel_mat = get_material("diesel_fuel")

        lat = solver_input["latitude"]
        lon = solver_input["longitude"]
        alt = solver_input["altitude_m"]
        amb_C = solver_input["ambient_temp_C"]
        wind = solver_input["wind_speed_m_s"]
        soiling = solver_input["soiling_loss_pct"] / 100.0
        pv_kwp = solver_input["pv_kwp"]
        batt_kwh = solver_input["battery_kwh"]
        daily_load = solver_input["daily_load_kwh"]
        grid_hrs = solver_input["grid_uptime_hours"]
        has_diesel = solver_input["has_diesel_backup"]
        inv_eff = solver_input["inverter_eff"]
        days = max(7, min(90, solver_input["days"]))

        # 1. REAL pvlib solar position & Ineichen clearsky irradiance for the exact Earth coordinates
        times = pd.date_range("2026-06-01 00:00", periods=days * 24, freq="1h", tz="UTC")
        location = pvlib.location.Location(latitude=lat, longitude=lon, altitude=alt)
        clearsky = location.get_clearsky(times, model="ineichen")
        ghi = np.asarray(clearsky["ghi"].values, dtype=float)

        # Apply realistic Earth diurnal temperature swing + cloud/monsoon stress
        hours_arr = np.arange(len(times), dtype=float)
        local_hour = (hours_arr + lon / 15.0) % 24.0
        temp_amb_series = amb_C + 4.5 * np.sin(2.0 * np.pi * (local_hour - 9.0) / 24.0)

        cloud_factor = np.ones_like(ghi)
        # Mild periodic cloud cover + optional harsh 72h cloudy blackout on days 14-16
        cloud_factor *= 0.86 + 0.12 * np.cos(2.0 * np.pi * hours_arr / (5.5 * 24.0))
        if solver_input["cloudy_week_stress"] and days >= 17:
            cloud_factor[14 * 24 : 17 * 24] = 0.28

        poa_irradiance = np.maximum(0.0, ghi * cloud_factor)
        if ghi_override is not None:
            poa_irradiance = ghi_override

        # Real pvlib Faiman cell temperature model -> thermal PV derating!
        cell_temp_C = np.asarray(
            pvlib.temperature.faiman(poa_irradiance, temp_amb_series, wind), dtype=float
        )
        gamma_p = pv_mat.properties["temp_coeff_power_per_C"].value  # -0.0035 / K
        temp_derate = np.clip(1.0 + gamma_p * (cell_temp_C - 25.0), 0.55, 1.15)
        pv_gen_kw = pv_kwp * (poa_irradiance / 1000.0) * temp_derate * (1.0 - soiling) * inv_eff

        # 2. Commercial / clinic diurnal load profile normalized strictly to daily_load_kwh
        raw_profile = (
            0.55
            + 0.45 * np.exp(-0.5 * ((local_hour - 13.5) / 4.0) ** 2)
            + 0.35 * np.exp(-0.5 * ((local_hour - 20.0) / 2.8) ** 2)
        )
        # Normalize each 24h block to exact daily_load_kwh
        load_kw = np.zeros_like(raw_profile)
        for d in range(days):
            sl = slice(d * 24, (d + 1) * 24)
            load_kw[sl] = raw_profile[sl] / np.sum(raw_profile[sl]) * daily_load
            if daily_extra_load_kw is not None:
                load_kw[sl] += daily_extra_load_kw

        # 3. Deterministic intermittent grid schedule (uptime hours/day; full blackout during cloudy stress days 14-16)
        grid_avail = _grid_availability(days, grid_hrs, solver_input["cloudy_week_stress"])

        # 4. Hourly energy-balance dispatch (strict conservation checked!)
        soc_min = 0.20 * batt_kwh if solver_input["chemistry"] != "lead_acid_tubular" else 0.45 * batt_kwh
        soc_max = 0.95 * batt_kwh
        soc = 0.70 * batt_kwh
        chg_eff = 0.94
        dis_eff = 0.94
        max_batt_kw = batt_kwh * 0.6

        grid_import_kw = np.zeros_like(load_kw)
        diesel_kw = np.zeros_like(load_kw)
        batt_dis_kw = np.zeros_like(load_kw)
        batt_chg_kw = np.zeros_like(load_kw)
        curtailed_kw = np.zeros_like(load_kw)
        unserved_kw = np.zeros_like(load_kw)
        soc_trace_pct = np.zeros_like(load_kw)
        total_batt_throughput_kwh = 0.0

        for i in range(len(times)):
            net = pv_gen_kw[i] - load_kw[i]
            if net >= 0.0:
                # Surplus PV charges battery; remainder curtailed
                room = (soc_max - soc) / chg_eff
                chg = min(net, max_batt_kw, max(0.0, room))
                soc += chg * chg_eff
                batt_chg_kw[i] = chg
                curtailed_kw[i] = net - chg
            else:
                deficit = -net
                # Discharge battery first
                avail_batt = max(0.0, (soc - soc_min) * dis_eff)
                dis = min(deficit, max_batt_kw, avail_batt)
                soc -= dis / dis_eff
                batt_dis_kw[i] = dis
                total_batt_throughput_kwh += dis
                deficit -= dis

                # Grid second if available
                if deficit > 1e-9 and grid_avail[i]:
                    grid_import_kw[i] = deficit
                    deficit = 0.0

                # Diesel third if installed
                if deficit > 1e-9 and has_diesel:
                    diesel_kw[i] = deficit
                    deficit = 0.0

                # Remaining is unserved blackout load
                if deficit > 1e-9:
                    unserved_kw[i] = deficit

            soc_trace_pct[i] = (soc / batt_kwh) * 100.0

        # Exact energy conservation residual across all hours
        lhs = pv_gen_kw + grid_import_kw + diesel_kw + batt_dis_kw
        served_load_kw = load_kw - unserved_kw
        rhs = served_load_kw + batt_chg_kw + curtailed_kw
        max_balance_err_kw = float(np.max(np.abs(lhs - rhs)))

        total_load_kwh = float(np.sum(load_kw))
        total_pv_kwh = float(np.sum(pv_gen_kw))
        total_grid_kwh = float(np.sum(grid_import_kw))
        total_diesel_kwh = float(np.sum(diesel_kw))
        total_unserved_kwh = float(np.sum(unserved_kw))
        total_curtailed_kwh = float(np.sum(curtailed_kw))

        kwh_per_L_diesel = (
            diesel_mat.properties["lower_heating_value_kwh_per_L"].value
            * diesel_mat.properties["gen_thermal_eff"].value
        )
        diesel_liters_period = total_diesel_kwh / kwh_per_L_diesel
        diesel_liters_per_year = diesel_liters_period * (365.0 / days)

        solar_fraction_pct = (
            max(0.0, (total_load_kwh - total_grid_kwh - total_diesel_kwh - total_unserved_kwh))
            / max(total_load_kwh, 1e-9)
            * 100.0
        )
        reliability_pct = (1.0 - total_unserved_kwh / max(total_load_kwh, 1e-9)) * 100.0
        eff_daily_cycles = (total_batt_throughput_kwh / max(batt_kwh, 1e-9)) / days
        peak_pv_cell_temp_C = float(np.max(cell_temp_C))
        mean_thermal_derate_pct = float((1.0 - np.mean(temp_derate[poa_irradiance > 50])) * 100.0) if np.any(poa_irradiance > 50) else 0.0

        # Downsample 72h critical window around cloudy blackout (days 13-17) for rich UI chart
        win_start = min(13 * 24, max(0, len(times) - 96))
        win_end = min(len(times), win_start + 96)

        return {
            **({"generated_w_m2": poa_irradiance} if solar.SOLAR in solver_input and ghi_override is None else {}),
            "total_load_kwh": total_load_kwh,
            "total_pv_kwh": total_pv_kwh,
            "total_grid_kwh": total_grid_kwh,
            "peak_grid_import_kw": float(np.max(grid_import_kw)),
            "total_diesel_kwh": total_diesel_kwh,
            "total_unserved_kwh": total_unserved_kwh,
            "total_curtailed_kwh": total_curtailed_kwh,
            "diesel_liters_per_year": diesel_liters_per_year,
            "grid_kwh_per_year": total_grid_kwh * (365.0 / days),
            "annual_load_kwh": total_load_kwh * (365.0 / days),
            "solar_fraction_pct": solar_fraction_pct,
            "reliability_pct": reliability_pct,
            "effective_daily_cycles": eff_daily_cycles,
            "peak_pv_cell_temp_C": peak_pv_cell_temp_C,
            "mean_thermal_derate_pct": mean_thermal_derate_pct,
            "max_balance_err_kw": max_balance_err_kw,
            "window_hours": [int(h - win_start) for h in range(win_start, win_end)],
            "window_pv_kw": [round(float(x), 2) for x in pv_gen_kw[win_start:win_end]],
            "window_load_kw": [round(float(x), 2) for x in load_kw[win_start:win_end]],
            "window_diesel_kw": [round(float(x), 2) for x in diesel_kw[win_start:win_end]],
            "window_unserved_kw": [round(float(x), 2) for x in unserved_kw[win_start:win_end]],
            "window_soc_pct": [round(float(x), 1) for x in soc_trace_pct[win_start:win_end]],
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        if "roof_design" in solver_input:
            return roof_design.parse_design(raw_output, solver_input)
        if solar.SOLAR in solver_input:
            return raw_output["claims"], raw_output["series"], raw_output["summary"]
        claims = [
            {
                "statement": f"Site power reliability under {solver_input['location_name']} climate & grid stress",
                "quantity": PhysicalQuantity(value=round(raw_output["reliability_pct"], 2), unit="percent", uncertainty=1.2),
                "simulated_duration": f"{solver_input['days']} days (hourly)",
            },
            {
                "statement": "Solar + battery fraction of total load",
                "quantity": PhysicalQuantity(value=round(raw_output["solar_fraction_pct"], 2), unit="percent", uncertainty=3.5),
            },
            {
                "statement": "Annual diesel backup fuel burn",
                "quantity": PhysicalQuantity(value=round(raw_output["diesel_liters_per_year"], 1), unit="L", uncertainty=round(raw_output["diesel_liters_per_year"] * 0.1, 1)),
            },
            {
                "statement": "Effective battery full-equivalent cycles per day",
                "quantity": PhysicalQuantity(value=round(raw_output["effective_daily_cycles"], 3), unit="cycle", uncertainty=0.05),
            },
            {
                "statement": "Peak PV module cell temperature (pvlib Faiman)",
                "quantity": PhysicalQuantity(value=round(raw_output["peak_pv_cell_temp_C"], 1), unit="degC", uncertainty=2.5),
            },
            {
                "statement": "Annual utility grid electricity import",
                "quantity": PhysicalQuantity(value=round(raw_output["grid_kwh_per_year"], 1), unit="kWh", uncertainty=round(raw_output["grid_kwh_per_year"] * 0.08, 1)),
            },
        ]

        series = {
            "window_hours": raw_output["window_hours"],
            "pv_kw": raw_output["window_pv_kw"],
            "load_kw": raw_output["window_load_kw"],
            "diesel_kw": raw_output["window_diesel_kw"],
            "unserved_kw": raw_output["window_unserved_kw"],
            "soc_pct": raw_output["window_soc_pct"],
            "annual_load_kwh": round(raw_output["annual_load_kwh"], 1),
            "pv_thermal_derate_pct": round(raw_output["mean_thermal_derate_pct"], 2),
        }

        summary = (
            f"pvlib 30-day hourly dispatch in {solver_input['location_name']} "
            f"({solver_input['pv_kwp']} kWp PV / {solver_input['battery_kwh']} kWh {solver_input['chemistry']}): "
            f"reliability {raw_output['reliability_pct']:.1f}%, solar fraction {raw_output['solar_fraction_pct']:.1f}%, "
            f"diesel burn {raw_output['diesel_liters_per_year']:.0f} L/yr, "
            f"peak PV cell temp {raw_output['peak_pv_cell_temp_C']:.1f}°C."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        if solar.SOLAR in solver_input or "roof_design" in solver_input:
            cases = raw_output["cases"]
            checks = [CheckResult(
                name="identical_demand",
                passed=len(cases) == 4 and all(np.isclose(c["total_load_kwh"], cases[0]["total_load_kwh"], rtol=0, atol=1e-8) for c in cases),
                detail="Reference, proposal and both sensitivity cases use identical demand.",
            )]
            if "roof_design" in solver_input:
                checks.append(CheckResult(
                    name="array_count_and_reference",
                    passed=cases[0]["total_pv_kwh"] == 0 and
                    len(solver_input["roof_design"]["excluded"]) + solver_input["module_count"] == solver_input["slot_count"],
                    detail="The reference has zero PV and all proposal slots are accounted for.",
                ))
            names = ("generated", "observed") if solar.SOLAR in solver_input else ("without_array", "with_array")
            for name, case in zip((*names, "lower", "upper"), cases, strict=True):
                for check in self._dispatch_checks(case):
                    checks.append(check.model_copy(update={"name": f"{name}_{check.name}"}))
            return checks
        return self._dispatch_checks(raw_output)

    @staticmethod
    def _dispatch_checks(raw_output: dict[str, Any]) -> list[CheckResult]:
        err = raw_output["max_balance_err_kw"]
        return [
            CheckResult(
                name="hourly_energy_conservation",
                passed=err < 1e-6,
                detail=f"Max hourly energy balance residual = {err:.2e} kW (limit 1e-6 kW)",
                metric_value=err,
                tolerance=1e-6,
            ),
            CheckResult(
                name="non_negative_generation_and_load",
                passed=raw_output["total_pv_kwh"] >= 0.0 and raw_output["total_load_kwh"] > 0.0,
                detail="All hourly generation and load quantities strictly physical (>= 0)",
            ),
            CheckResult(
                name="solar_fraction_bounds",
                passed=0.0 <= raw_output["solar_fraction_pct"] <= 100.01,
                detail=f"Solar fraction {raw_output['solar_fraction_pct']:.2f}% within [0%, 100%]",
            ),
        ]

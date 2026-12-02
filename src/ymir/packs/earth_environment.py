"""Earth Environment & Atmosphere Pack — ISA 1976 Atmosphere, Psychrometrics & Live Earth Climate Feed."""

from __future__ import annotations

from typing import Any

from ymir.engines.environment import (
    custom_location,
    dew_point_C,
    enrich_location_live,
    get_location,
    isa_atmosphere,
)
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


class EarthEnvironmentPack(PhysicsPack):
    """Exact ISA 1976 atmospheric physics + Magnus-Tetens psychrometrics + live weather/FX ingestion."""

    pack_id = "earth_environment"
    name = "Earth Atmosphere, Psychrometrics & Live Location Telemetry"
    domain = Domain.PHYSICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.CONTINUUM
    solver_name = "ISA-1976 Hydrostatic Atmosphere + Magnus-Tetens + Open-Meteo"
    solver_version = "isa-1976-ymir-v1"
    calibration_status = CalibrationStatus.CALIBRATED
    reality_gap_pct = 0.3

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("latitude", -90.0, 90.0, "deg", "Earth latitude bounds."),
                EnvelopeBound("longitude", -180.0, 180.0, "deg", "Earth longitude bounds."),
                EnvelopeBound("altitude_m", 0.0, 20000.0, "m", "ISA 1976 troposphere + lower stratosphere envelope."),
            ],
            assumptions=[
                "US Standard Atmosphere 1976 dry-air hydrostatic equilibrium from 0 m to 20,000 m.",
                "Magnus-Tetens dew point valid from -40°C to 50°C.",
            ],
            known_limitations=[
                "Live Open-Meteo/FX refresh falls back to cached baseline when offline.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        loc_id = str(spec.get("location_id", "lagos"))
        fetch_live = bool(spec.get("fetch_live", False))
        if loc_id.startswith("custom") or ("latitude" in spec and "location_id" not in spec):
            loc = custom_location(
                float(spec.get("latitude", 6.5244)),
                float(spec.get("longitude", 3.3792)),
                str(spec.get("location_name", "Custom Earth Point")),
            )
        else:
            loc = get_location(loc_id)
        if fetch_live:
            loc = enrich_location_live(loc)

        return {
            "location_id": loc.location_id,
            "location_name": loc.name,
            "country": loc.country,
            "latitude": float(spec.get("latitude", loc.latitude)),
            "longitude": float(spec.get("longitude", loc.longitude)),
            "altitude_m": float(spec.get("altitude_m", loc.altitude_m)),
            "ambient_temp_mean_C": loc.ambient_temp_mean_C,
            "ambient_temp_peak_C": loc.ambient_temp_peak_C,
            "relative_humidity_pct": loc.relative_humidity_pct,
            "wind_speed_m_s": loc.wind_speed_m_s,
            "grid_uptime_hours_per_day": loc.grid_uptime_hours_per_day,
            "diesel_price_usd_per_L": loc.diesel_price_usd_per_L,
            "local_currency": loc.local_currency,
            "fx_local_per_usd": loc.fx_local_per_usd,
            "fetched_live": loc.fetched_live,
            "data_source": loc.data_source,
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        isa = isa_atmosphere(solver_input["altitude_m"])
        dp_C = dew_point_C(solver_input["ambient_temp_mean_C"], solver_input["relative_humidity_pct"])
        # Ideal gas check: P / (rho * R_air * T) == 1.0
        gas_ratio = isa["pressure_Pa"] / (isa["density_kg_m3"] * 287.05287 * isa["temperature_K"])
        return {
            **isa,
            "dew_point_C": dp_C,
            "ideal_gas_ratio": gas_ratio,
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"ISA-1976 atmospheric pressure at {solver_input['location_name']} ({solver_input['altitude_m']:.0f} m)",
                "quantity": PhysicalQuantity(value=raw_output["pressure_Pa"], unit="Pa", uncertainty=150.0),
            },
            {
                "statement": "ISA-1976 air density at site elevation",
                "quantity": PhysicalQuantity(value=raw_output["density_kg_m3"], unit="kg/m**3", uncertainty=0.01),
            },
            {
                "statement": "Psychrometric dew-point temperature (Magnus-Tetens)",
                "quantity": PhysicalQuantity(value=raw_output["dew_point_C"], unit="degC", uncertainty=0.4),
            },
            {
                "statement": "Local speed of sound at site elevation",
                "quantity": PhysicalQuantity(value=raw_output["speed_of_sound_m_s"], unit="m/s", uncertainty=0.5),
            },
        ]
        series = {
            "location": solver_input,
            "isa": raw_output,
        }
        summary = (
            f"Earth telemetry for {solver_input['location_name']} ({solver_input['latitude']:.2f}°, "
            f"{solver_input['longitude']:.2f}°, {solver_input['altitude_m']:.0f} m): "
            f"P = {raw_output['pressure_Pa']/1000:.2f} kPa, rho = {raw_output['density_kg_m3']:.3f} kg/m³, "
            f"dew point = {raw_output['dew_point_C']:.1f}°C ({solver_input['data_source']})."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        err = abs(raw_output["ideal_gas_ratio"] - 1.0)
        return [
            CheckResult(
                name="ideal_gas_equation_of_state",
                passed=err < 1e-4,
                detail=f"|P/(rho*R*T) - 1| = {err:.2e}",
                metric_value=err,
                tolerance=1e-4,
            ),
            CheckResult(
                name="dew_point_thermodynamic_bound",
                passed=raw_output["dew_point_C"] <= solver_input["ambient_temp_mean_C"] + 0.1,
                detail=f"Dew point {raw_output['dew_point_C']}°C <= ambient {solver_input['ambient_temp_mean_C']}°C",
            ),
        ]

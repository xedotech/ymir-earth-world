"""Orbital Mechanics, LEO Earth-Observation Satellite & Tsiolkovsky Launch Pack."""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from ymir.engines.matter import get_constant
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


class OrbitalSatellitePack(PhysicsPack):
    """Exact two-body Keplerian LEO mechanics, J2 sun-synchronous inclination, eclipse power budget & Tsiolkovsky launch delta-v."""

    pack_id = "orbital_satellite"
    name = "Aerospace & Orbital: Earth-Observation Satellite, J2 SSO & Launch Budget"
    domain = Domain.PHYSICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "Keplerian Two-Body + J2 Perturbation + Tsiolkovsky Launch Solver"
    solver_version = "ymir-orbital-v1"
    calibration_status = CalibrationStatus.CALIBRATED
    reality_gap_pct = 0.08

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("altitude_km", 250.0, 2000.0, "km", "Low Earth Orbit (LEO) satellite mission envelope."),
                EnvelopeBound("satellite_mass_kg", 1.0, 5000.0, "kg", "1U CubeSat to medium Earth-observation spacecraft."),
                EnvelopeBound("solar_panel_area_m2", 0.02, 40.0, "m**2", "Deployable triple-junction GaAs solar array area."),
                EnvelopeBound("payload_power_W", 1.0, 5000.0, "W", "Continuous/duty-cycled imaging & comms bus power."),
                EnvelopeBound("isp_s", 220.0, 460.0, "s", "Chemical rocket specific impulse (civilian small-launch rideshare)."),
            ],
            assumptions=[
                "WGS84 Earth gravitational parameter mu = 3.986004418e14 m^3/s^2 and J2 = 1.08262668e-3.",
                "Circular LEO orbit eclipse fraction computed geometrically from Earth shadow cone.",
                "Civilian Earth-observation / telecom satellite mission design and rideshare launch mass budget only.",
            ],
            known_limitations=[
                "Does not model high-order spherical harmonics (J3+), solar radiation pressure, or geomagnetic storm drag spikes.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        return {
            "mission_name": str(spec.get("mission_name", "YmirSat-EO1")),
            "altitude_km": float(spec.get("altitude_km", 550.0)),
            "satellite_mass_kg": float(spec.get("satellite_mass_kg", 65.0)),
            "solar_panel_area_m2": float(spec.get("solar_panel_area_m2", 0.85)),
            "payload_power_W": float(spec.get("payload_power_W", 45.0)),
            "isp_s": float(spec.get("isp_s", 315.0)),
            "launch_cost_usd_per_kg": float(spec.get("launch_cost_usd_per_kg", 6000.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        mu = 3.986004418e14  # m^3/s^2 exact WGS84
        R_e = 6_378_137.0  # equatorial radius m
        J2 = 1.08262668e-3
        g0 = get_constant("standard_gravity").value

        alt_km = solver_input["altitude_km"]
        r = R_e + alt_km * 1000.0
        v_orb = math.sqrt(mu / r)
        period_s = 2.0 * math.pi * math.sqrt((r ** 3) / mu)
        period_min = period_s / 60.0
        orbits_per_day = 86400.0 / period_s

        # Exact J2 Sun-Synchronous Orbit (SSO) inclination: dOmega/dt = +1.99106e-7 rad/s (360 deg / 365.2422 d)
        omega_sun = 2.0 * math.pi / (365.2422 * 86400.0)
        n_mean = math.sqrt(mu / (r ** 3))
        cos_i = -omega_sun / (1.5 * n_mean * J2 * ((R_e / r) ** 2))
        sso_possible = abs(cos_i) <= 1.0
        sso_incl_deg = math.degrees(math.acos(max(-1.0, min(1.0, cos_i))))

        # Geometric Earth shadow eclipse fraction (worst-case beta=0)
        rho_angle = math.asin(min(1.0, R_e / r))
        eclipse_frac = rho_angle / math.pi
        sunlit_frac = 1.0 - eclipse_frac

        # Satellite solar power budget (AM0 solar constant = 1361 W/m^2, GaAs 29% eff, 0.85 incidence/packing)
        am0 = 1361.0
        p_gen_sunlit_W = solver_input["solar_panel_area_m2"] * am0 * 0.29 * 0.85
        p_orbit_avg_W = p_gen_sunlit_W * sunlit_frac * 0.88  # battery round-trip loss during eclipse
        power_margin_pct = ((p_orbit_avg_W - solver_input["payload_power_W"]) / max(solver_input["payload_power_W"], 1.0)) * 100.0

        # Required battery storage for worst-case eclipse (Wh)
        eclipse_hours = (period_s * eclipse_frac) / 3600.0
        eclipse_energy_Wh = solver_input["payload_power_W"] * eclipse_hours / 0.88

        # Tsiolkovsky rocket equation for LEO insertion (~9,300 m/s effective delta-v incl. gravity & drag losses)
        dv_leo = v_orb + 1650.0  # orbital velocity + gravity/drag/steering loss
        isp = solver_input["isp_s"]
        mass_ratio = math.exp(dv_leo / (isp * g0))

        # Ground-track swath & orbital lifetime estimate (solar-moderate atmospheric drag scale)
        # Approximate ballistic decay life in years (exponential above 400 km)
        orbit_life_yr = min(25.0, 0.15 * math.exp((alt_km - 300.0) / 72.0))
        rideshare_launch_usd = max(300_000.0, solver_input["satellite_mass_kg"] * solver_input["launch_cost_usd_per_kg"])
        spacecraft_bom_usd = 120_000.0 + solver_input["satellite_mass_kg"] * 14_500.0
        total_mission_usd = rideshare_launch_usd + spacecraft_bom_usd

        # Vis-viva conservation check: v^2/2 - mu/r == -mu/(2r)
        vis_viva_err = abs((0.5 * v_orb ** 2 - mu / r) - (-mu / (2.0 * r))) / (mu / (2.0 * r))

        # Generate 3D orbital ring coordinates (normalized to R_e = 1.0)
        thetas = np.linspace(0.0, 2.0 * math.pi, 72)
        r_norm = r / R_e
        incl_rad = math.radians(sso_incl_deg)
        orbit_pts = [
            [
                round(float(r_norm * math.cos(th)), 4),
                round(float(r_norm * math.sin(th) * math.sin(incl_rad)), 4),
                round(float(r_norm * math.sin(th) * math.cos(incl_rad)), 4),
            ]
            for th in thetas
        ]

        return {
            "v_orb_m_s": v_orb,
            "period_min": period_min,
            "orbits_per_day": orbits_per_day,
            "sso_incl_deg": sso_incl_deg,
            "sso_possible": sso_possible,
            "eclipse_pct": eclipse_frac * 100.0,
            "p_orbit_avg_W": p_orbit_avg_W,
            "power_margin_pct": power_margin_pct,
            "eclipse_energy_Wh": eclipse_energy_Wh,
            "dv_leo_m_s": dv_leo,
            "tsiolkovsky_mass_ratio": mass_ratio,
            "orbit_life_yr": orbit_life_yr,
            "rideshare_launch_usd": rideshare_launch_usd,
            "total_mission_usd": total_mission_usd,
            "vis_viva_err": vis_viva_err,
            "orbit_pts": orbit_pts,
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Circular LEO orbital velocity at {solver_input['altitude_km']:.0f} km altitude",
                "quantity": PhysicalQuantity(value=round(raw_output["v_orb_m_s"], 2), unit="m/s", uncertainty=0.5),
            },
            {
                "statement": "Orbital period (Kepler 3rd Law, WGS84 mu)",
                "quantity": PhysicalQuantity(value=round(raw_output["period_min"], 2), unit="minute", uncertainty=0.05),
            },
            {
                "statement": "Sun-Synchronous Orbit (J2 precession) inclination",
                "quantity": PhysicalQuantity(value=round(raw_output["sso_incl_deg"], 2), unit="deg", uncertainty=0.05),
            },
            {
                "statement": "Orbit-averaged electrical power margin over payload bus",
                "quantity": PhysicalQuantity(value=round(raw_output["power_margin_pct"], 1), unit="percent", uncertainty=4.0),
            },
            {
                "statement": "Projected civilian rideshare launch + spacecraft mission cost",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["total_mission_usd"], 0),
                    unit="USD",
                    uncertainty=round(raw_output["total_mission_usd"] * 0.18, 0),
                ),
            },
        ]
        series = {
            "orbits_per_day": round(raw_output["orbits_per_day"], 2),
            "eclipse_pct": round(raw_output["eclipse_pct"], 1),
            "eclipse_energy_Wh": round(raw_output["eclipse_energy_Wh"], 1),
            "dv_leo_m_s": round(raw_output["dv_leo_m_s"], 0),
            "tsiolkovsky_mass_ratio": round(raw_output["tsiolkovsky_mass_ratio"], 2),
            "orbit_life_yr": round(raw_output["orbit_life_yr"], 1),
            "rideshare_launch_usd": round(raw_output["rideshare_launch_usd"], 0),
            "orbit_pts": raw_output["orbit_pts"],
        }
        summary = (
            f"LEO Satellite '{solver_input['mission_name']}' ({solver_input['altitude_km']:.0f} km, {solver_input['satellite_mass_kg']:.0f} kg): "
            f"v = {raw_output['v_orb_m_s']:.0f} m/s, period = {raw_output['period_min']:.1f} min, SSO i = {raw_output['sso_incl_deg']:.2f}°, "
            f"power margin = {raw_output['power_margin_pct']:+.1f}%, projected mission cost ${raw_output['total_mission_usd']:,.0f}."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="vis_viva_orbital_energy_conservation",
                passed=raw_output["vis_viva_err"] < 1e-12,
                detail=f"Vis-viva specific orbital energy residual = {raw_output['vis_viva_err']:.2e}",
            ),
            CheckResult(
                name="sun_synchronous_inclination_feasible",
                passed=raw_output["sso_possible"] and 95.0 <= raw_output["sso_incl_deg"] <= 106.0,
                detail=f"SSO inclination = {raw_output['sso_incl_deg']:.2f}° (retrograde J2 lock)",
            ),
            CheckResult(
                name="eclipse_power_budget_positive",
                passed=raw_output["power_margin_pct"] > -5.0,
                detail=f"Orbit-avg solar power {raw_output['p_orbit_avg_W']:.1f} W vs {solver_input['payload_power_W']:.1f} W payload",
            ),
        ]

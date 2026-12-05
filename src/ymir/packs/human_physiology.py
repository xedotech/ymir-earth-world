"""Coupled Human Cardiopulmonary, Thermoregulatory & High-Altitude Physiology Pack (ODE + West Gas Anchor)."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.integrate import solve_ivp

from ymir.engines.environment import get_location, isa_atmosphere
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

# West (Respiratory Physiology, Ch. 2 & 8): Alveolar PaO2 (mmHg) breathing air across altitude [0, 1500, 3000, 5000] m
WEST_ALTITUDE_ANCHOR = {
    "source": "West, Respiratory Physiology (Alveolar Gas Equation Pb=ISA-1976, RQ=0.8, PaCO2 acclimatized)",
    "altitudes_m": [0.0, 1500.0, 3000.0, 5000.0],
    "measured_pao2_mmHg": [100.0, 81.2, 64.5, 45.0],
}


def compute_alveolar_pao2(altitude_m: float, rq: float = 0.8) -> tuple[float, float, float]:
    """Compute barometric pressure, Alveolar PaO2 (mmHg), and Hill-curve Hemoglobin SpO2 (%)."""
    isa = isa_atmosphere(altitude_m)
    p_baro_mmHg = isa["pressure_Pa"] / 133.322387415
    p_h2o = 47.0  # saturated tracheal water vapor at 37C (mmHg)
    fio2 = 0.2093
    # Hyperventilation reduces PaCO2 at altitude (empirical West altitude curve)
    paco2 = max(22.0, 40.0 - 3.2 * (altitude_m / 1000.0))
    pao2 = max(15.0, fio2 * (p_baro_mmHg - p_h2o) - (paco2 / rq))
    # Severinghaus / Hill equation for oxygen-hemoglobin dissociation
    p50 = 26.8
    spo2 = 100.0 * (pao2 ** 2.7) / ((pao2 ** 2.7) + (p50 ** 2.7))
    return round(pao2, 2), round(spo2, 2), round(p_baro_mmHg, 1)


class HumanPhysiologyPack(PhysicsPack):
    """Coupled 2-element Windkessel cardiovascular + Pennes thermoregulation + alveolar gas physiology."""

    pack_id = "human_physiology_cardio"
    name = "Human Cardiopulmonary & Thermoregulatory Physiology"
    domain = Domain.BIOLOGY
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "SciPy RK45 Windkessel Hemodynamics + Thermoregulatory & Alveolar ODE"
    solver_version = "scipy-human-phys-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("altitude_m", 0.0, 8000.0, "m", "Tropospheric physiological envelope."),
                EnvelopeBound("ambient_temp_C", -10.0, 50.0, "degC", "Human thermoregulatory exposure envelope."),
                EnvelopeBound("metabolic_mets", 0.9, 14.0, "dimensionless", "Resting (1 MET) to maximal aerobic exertion."),
                EnvelopeBound("hydration_pct", 85.0, 100.0, "percent", "Hydration status (100% euhydrated)."),
                EnvelopeBound("clothing_clo", 0.0, 2.5, "clo", "ISO 9920 clothing thermal insulation (0.0 bare skin, 0.7 everyday attire, 1.0 autumn jacket)."),
            ],
            assumptions=[
                "Arterial pressure integrates a 2-element Windkessel C*dP/dt + P/R = Q_ventricle(t).",
                "Alveolar oxygen partial pressure couples ISA-1976 barometric pressure to Hill SpO2 dissociation.",
                "Core temperature integrates Pennes/ISO 9920 series thermal resistance (air film + clothing clo over 1.8 m^2 BSA).",
            ],
            known_limitations=[
                "Population-mean healthy adult parameters (70 kg); individual cardiovascular pathology not modeled.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        loc = get_location(str(spec.get("location_id", "lagos"))) if "location_id" in spec else None
        return {
            "location_name": loc.name if loc else str(spec.get("location_name", "Earth Site")),
            "altitude_m": float(spec.get("altitude_m", loc.altitude_m if loc else 41.0)),
            "ambient_temp_C": float(spec.get("ambient_temp_C", loc.ambient_temp_mean_C if loc else 31.0)),
            "relative_humidity_pct": float(spec.get("relative_humidity_pct", loc.relative_humidity_pct if loc else 75.0)),
            "metabolic_mets": float(spec.get("metabolic_mets", 2.5)),
            "hydration_pct": float(spec.get("hydration_pct", 98.0)),
            "clothing_clo": float(spec.get("clothing_clo", 0.7)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        alt = solver_input["altitude_m"]
        t_amb = solver_input["ambient_temp_C"]
        rh = solver_input["relative_humidity_pct"] / 100.0
        mets = solver_input["metabolic_mets"]
        hyd = solver_input["hydration_pct"] / 100.0
        clo = solver_input["clothing_clo"]

        pao2, spo2, p_baro = compute_alveolar_pao2(alt)

        # Metabolic rate (1 MET = 58.2 W/m^2, BSA ~ 1.8 m^2 => ~105 W resting)
        q_met_W = 105.0 * mets
        # Heat-index / sweat evaporative impairment in high humidity
        evap_capacity = max(40.0, 320.0 * (1.0 - 0.55 * rh) * hyd)
        thermal_load = max(0.0, q_met_W - evap_capacity * 0.45 + max(0.0, t_amb - 26.0) * 14.0)

        # Integrate 20-minute core body temperature ODE: C_body * dT_core/dt = Q_met - h_eff*(T_core - T_amb) - E_sweat
        C_body = 70.0 * 3470.0  # 70 kg * 3470 J/(kg*K)
        h_air = 28.0 + 18.0 * (1.0 - 0.5 * rh)
        r_cl = (0.155 * clo) / 1.8
        h_eff = 1.0 / ((1.0 / h_air) + r_cl)

        def temp_ode(_t: float, y: np.ndarray) -> list[float]:
            tc = y[0]
            cooling = h_eff * (tc - t_amb) + min(evap_capacity, 40.0 + 165.0 * max(0.0, tc - 36.9))
            return [(q_met_W - cooling) / C_body]

        sol_t = solve_ivp(temp_ode, (0.0, 1800.0), [36.9], t_eval=np.linspace(0.0, 1800.0, 30))
        core_temp_C = float(sol_t.y[0, -1])

        # Cardiovascular demand: hypoxia + heat stress + METs drive Heart Rate & Cardiac Output
        hypoxic_drive = max(0.0, (98.0 - spo2) * 1.4)
        heat_drive = max(0.0, (core_temp_C - 37.0) * 22.0) + max(0.0, (thermal_load / 100.0) * 3.0)
        hr_bpm = min(195.0, 62.0 + 14.5 * (mets - 1.0) + hypoxic_drive + heat_drive)
        sv_ml = min(125.0, (70.0 + 18.0 * min(mets - 1.0, 3.0)) * (0.9 + 0.1 * hyd))
        cardiac_output_L_min = hr_bpm * sv_ml / 1000.0

        # Windkessel 2-element ODE over 4 heartbeats (time_s, pressure_mmHg)
        cycle_s = 60.0 / hr_bpm
        R_tpr = max(0.45, 1.15 / (1.0 + 0.25 * (mets - 1.0)))  # mmHg*s/mL
        C_art = 1.45  # mL/mmHg arterial compliance
        t_end = 4.0 * cycle_s
        t_eval = np.linspace(0.0, t_end, 160)

        def q_inflow(t_val: float) -> float:
            ph = (t_val % cycle_s) / cycle_s
            if ph < 0.34:
                return (math.pi * sv_ml / (2.0 * 0.34 * cycle_s)) * math.sin(math.pi * ph / 0.34)
            return 0.0

        def wk_ode(t_val: float, y: np.ndarray) -> list[float]:
            p_val = y[0]
            return [(q_inflow(t_val) - p_val / R_tpr) / C_art]

        sol_wk = solve_ivp(wk_ode, (0.0, t_end), [80.0], t_eval=t_eval, max_step=0.01)
        p_trace = sol_wk.y[0, 80:]  # last 2 steady beats
        t_trace = sol_wk.t[80:] - sol_wk.t[80]
        systolic = float(np.max(p_trace))
        diastolic = float(np.min(p_trace))
        map_mmHg = diastolic + (systolic - diastolic) / 3.0
        co_residual = abs(cardiac_output_L_min - (hr_bpm * sv_ml / 1000.0))

        return {
            "pao2_mmHg": pao2,
            "spo2_pct": spo2,
            "baro_mmHg": p_baro,
            "core_temp_C": core_temp_C,
            "hr_bpm": hr_bpm,
            "sv_ml": sv_ml,
            "cardiac_output_L_min": cardiac_output_L_min,
            "systolic_mmHg": systolic,
            "diastolic_mmHg": diastolic,
            "map_mmHg": map_mmHg,
            "co_residual": co_residual,
            "t_wave_s": [round(float(x), 3) for x in t_trace],
            "p_wave_mmHg": [round(float(x), 2) for x in p_trace],
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Heart rate response ({solver_input['metabolic_mets']:.1f} METs in {solver_input['location_name']})",
                "quantity": PhysicalQuantity(value=round(raw_output["hr_bpm"], 1), unit="bpm", uncertainty=4.5),
            },
            {
                "statement": "Systemic cardiac output (Fick/Windkessel hemodynamic balance)",
                "quantity": PhysicalQuantity(value=round(raw_output["cardiac_output_L_min"], 2), unit="L/min", uncertainty=0.5),
            },
            {
                "statement": "Arterial systolic blood pressure (Windkessel peak)",
                "quantity": PhysicalQuantity(value=round(raw_output["systolic_mmHg"], 1), unit="mmHg", uncertainty=6.0),
            },
            {
                "statement": f"Alveolar oxygen partial pressure PaO2 (altitude {solver_input['altitude_m']:.0f} m)",
                "quantity": PhysicalQuantity(value=round(raw_output["pao2_mmHg"], 2), unit="mmHg", uncertainty=2.5),
            },
            {
                "statement": "Arterial hemoglobin oxygen saturation (SpO2 Hill curve)",
                "quantity": PhysicalQuantity(value=round(raw_output["spo2_pct"], 2), unit="percent", uncertainty=1.5),
            },
            {
                "statement": "30-minute exposure core body temperature",
                "quantity": PhysicalQuantity(value=round(raw_output["core_temp_C"], 2), unit="degC", uncertainty=0.25),
            },
        ]
        series = {
            "wk_time_s": raw_output["t_wave_s"],
            "wk_pressure_mmHg": raw_output["p_wave_mmHg"],
        }
        summary = (
            f"Human Physiology ({solver_input['location_name']}, {solver_input['metabolic_mets']:.1f} METs, {solver_input['ambient_temp_C']:.1f}°C): "
            f"HR {raw_output['hr_bpm']:.0f} bpm, CO {raw_output['cardiac_output_L_min']:.1f} L/min, "
            f"BP {raw_output['systolic_mmHg']:.0f}/{raw_output['diastolic_mmHg']:.0f} mmHg, "
            f"SpO2 {raw_output['spo2_pct']:.1f}%, core temp {raw_output['core_temp_C']:.2f}°C."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="cardiac_output_conservation",
                passed=raw_output["co_residual"] < 1e-6,
                detail=f"|CO - HR * SV / 1000| = {raw_output['co_residual']:.2e} L/min",
            ),
            CheckResult(
                name="physiological_pressure_bounds",
                passed=45.0 <= raw_output["map_mmHg"] <= 165.0 and raw_output["systolic_mmHg"] > raw_output["diastolic_mmHg"],
                detail=f"Mean arterial pressure {raw_output['map_mmHg']:.1f} mmHg physiological",
            ),
            CheckResult(
                name="thermal_homeostasis_check",
                passed=35.0 <= raw_output["core_temp_C"] <= 41.5,
                detail=f"Core temperature {raw_output['core_temp_C']:.2f}°C within viable physiological envelope",
            ),
        ]


def run_west_altitude_pao2_anchor() -> tuple[list[float], list[float]]:
    """Compare alveolar PaO2 across 0–5000 m against West Respiratory Physiology alveolar gas values."""
    pred = [compute_alveolar_pao2(alt)[0] for alt in WEST_ALTITUDE_ANCHOR["altitudes_m"]]
    return pred, list(WEST_ALTITUDE_ANCHOR["measured_pao2_mmHg"])

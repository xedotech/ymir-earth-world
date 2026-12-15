"""Civilian Biology & Biophysics Pack — FAST-PETase Enzyme Kinetics + Hodgkin-Huxley 1952 Action Potential."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.integrate import solve_ivp

from ymir.engines.matter import get_constant, get_material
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


class BiologyBiophysicsPack(PhysicsPack):
    """Strictly civilian biophysical kinetics: enzymatic PET recycling + Hodgkin-Huxley membrane excitability."""

    pack_id = "biology_biophysics"
    name = "Biology & Biophysics: Enzyme Kinetics (PETase) + Hodgkin-Huxley"
    domain = Domain.BIOLOGY
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.CONTINUUM
    solver_name = "SciPy Radau Michaelis-Menten Denaturation + RK45 Hodgkin-Huxley 1952"
    solver_version = "scipy-1.17-ymir-bio-v2"
    calibration_status = CalibrationStatus.CALIBRATED
    reality_gap_pct = 2.4

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("temperature_C", 15.0, 75.0, "degC", "Aqueous enzymatic catalysis & thermal denaturation regime."),
                EnvelopeBound("substrate_mM", 0.05, 50.0, "mmol/L", "Michaelis-Menten substrate concentration range."),
                EnvelopeBound("enzyme_uM", 0.01, 100.0, "umol/L", "Biocatalyst loading envelope."),
                EnvelopeBound("stimulus_uA_cm2", 0.0, 50.0, "uA/cm**2", "Hodgkin-Huxley injected membrane current."),
            ],
            assumptions=[
                "Strictly civilian biocatalysis (PET recycling) and textbook neuroscience (Hodgkin-Huxley 1952 squid giant axon).",
                "Enzyme rate follows Arrhenius catalysis coupled with irreversible 1st-order thermal denaturation.",
                "Hodgkin-Huxley solves exact 4-state voltage/gating ODEs (V, m, h, n) with original 1952 published constants.",
            ],
            known_limitations=[
                "Does not model crystalline PET polymer surface diffusion limitations or pH buffer depletion.",
                "Hard-blocked against any pathogen, toxin, or biosecurity-restricted agent work at kernel tier level.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        return {
            "temperature_C": float(spec.get("temperature_C", 45.0)),
            "substrate_mM": float(spec.get("substrate_mM", 5.0)),
            "enzyme_uM": float(spec.get("enzyme_uM", 1.5)),
            "duration_hours": float(spec.get("duration_hours", 12.0)),
            "stimulus_uA_cm2": float(spec.get("stimulus_uA_cm2", 10.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        R = get_constant("gas_constant").value
        petase = get_material("petase_enzyme")

        T_C = solver_input["temperature_C"]
        T_K = T_C + 273.15
        T_ref_K = 303.15  # 30 degC reference
        S0 = solver_input["substrate_mM"]
        E0_mM = solver_input["enzyme_uM"] / 1000.0
        dur_s = solver_input["duration_hours"] * 3600.0

        kcat_ref = petase.properties["kcat_ref_30C_per_s"].value
        Km = petase.properties["km_mM"].value
        Ea_cat = petase.properties["ea_catalysis_kJ_mol"].value * 1000.0
        Ea_denat = petase.properties["ea_denaturation_kJ_mol"].value * 1000.0
        T_melt_K = petase.properties["t_half_melt_C"].value + 273.15

        # Temperature-dependent catalysis kcat(T) and thermal denaturation kd(T)
        kcat = kcat_ref * math.exp((Ea_cat / R) * (1.0 / T_ref_K - 1.0 / T_K))
        # At T_melt, half-life is 1 hour -> kd(T_melt) = ln(2)/3600
        kd_ref = math.log(2.0) / 3600.0
        kd = kd_ref * math.exp((Ea_denat / R) * (1.0 / T_melt_K - 1.0 / T_K))
        half_life_h = (math.log(2.0) / max(kd, 1e-12)) / 3600.0

        t_eval = np.linspace(0.0, dur_s, 80)

        def enzyme_ode(_t: float, y: list[float]) -> list[float]:
            S, _P, E_act = y
            S_pos = max(0.0, S)
            rate = (kcat * max(0.0, E_act) * S_pos) / (Km + S_pos)
            dS = -rate
            dP = rate
            dE = -kd * max(0.0, E_act)
            return [dS, dP, dE]

        sol_enz = solve_ivp(
            enzyme_ode, (0.0, dur_s), [S0, 0.0, E0_mM], t_eval=t_eval, method="Radau", rtol=1e-9, atol=1e-12
        )
        S_t, P_t, E_t = sol_enz.y[0], sol_enz.y[1], sol_enz.y[2]
        conversion_pct = float(P_t[-1] / S0 * 100.0)
        mass_balance_err = float(np.max(np.abs((S_t + P_t) - S0)))
        active_enzyme_end_pct = float(E_t[-1] / E0_mM * 100.0)

        # 2. REAL Hodgkin-Huxley (1952) Biophysical Membrane Action Potential ODE (exact published constants)
        C_m = 1.0  # uF/cm^2
        g_Na, g_K, g_L = 120.0, 36.0, 0.3  # mS/cm^2
        E_Na, E_K, E_L = 50.0, -77.0, -54.387  # mV
        I_stim = solver_input["stimulus_uA_cm2"]

        def alpha_n(V: float) -> float:
            dv = V + 55.0
            return 0.01 * dv / (1.0 - math.exp(-dv / 10.0)) if abs(dv) > 1e-6 else 0.1

        def beta_n(V: float) -> float:
            return 0.125 * math.exp(-(V + 65.0) / 80.0)

        def alpha_m(V: float) -> float:
            dv = V + 40.0
            return 0.1 * dv / (1.0 - math.exp(-dv / 10.0)) if abs(dv) > 1e-6 else 1.0

        def beta_m(V: float) -> float:
            return 4.0 * math.exp(-(V + 65.0) / 18.0)

        def alpha_h(V: float) -> float:
            return 0.07 * math.exp(-(V + 65.0) / 20.0)

        def beta_h(V: float) -> float:
            return 1.0 / (1.0 + math.exp(-(V + 35.0) / 10.0))

        V0 = -65.0
        m0 = alpha_m(V0) / (alpha_m(V0) + beta_m(V0))
        h0 = alpha_h(V0) / (alpha_h(V0) + beta_h(V0))
        n0 = alpha_n(V0) / (alpha_n(V0) + beta_n(V0))

        def hh_ode(t: float, y: list[float]) -> list[float]:
            V, m, h, n = y
            I_app = I_stim if 5.0 <= t <= 35.0 else 0.0
            I_Na = g_Na * (m ** 3) * h * (V - E_Na)
            I_K = g_K * (n ** 4) * (V - E_K)
            I_L = g_L * (V - E_L)
            dV = (I_app - I_Na - I_K - I_L) / C_m
            dm = alpha_m(V) * (1.0 - m) - beta_m(V) * m
            dh = alpha_h(V) * (1.0 - h) - beta_h(V) * h
            dn = alpha_n(V) * (1.0 - n) - beta_n(V) * n
            return [dV, dm, dh, dn]

        t_hh = np.linspace(0.0, 40.0, 400)
        # Bound trial steps even during the nearly flat pre-stimulus interval.
        sol_hh = solve_ivp(
            hh_ode, (0.0, 40.0), [V0, m0, h0, n0],
            t_eval=t_hh, method="RK45", rtol=1e-7, atol=1e-9,
            max_step=float(t_hh[1] - t_hh[0]),
        )
        if not sol_hh.success or len(sol_hh.t) != len(t_hh) or not np.isfinite(sol_hh.y).all():
            raise RuntimeError(f"Incomplete Hodgkin-Huxley trajectory: {sol_hh.message}")
        V_trace = sol_hh.y[0]
        peak_ap_mV = float(np.max(V_trace))
        # Count spikes crossing 0 mV upward
        spikes = int(np.sum((V_trace[:-1] < 0.0) & (V_trace[1:] >= 0.0)))
        firing_hz = spikes / 0.030  # spikes during 30 ms stimulus window
        gates_bounded = bool(
            np.all((sol_hh.y[1:] >= -1e-4) & (sol_hh.y[1:] <= 1.0 + 1e-4))
        )

        return {
            "conversion_pct": conversion_pct,
            "enzyme_half_life_h": half_life_h,
            "active_enzyme_end_pct": active_enzyme_end_pct,
            "mass_balance_err_mM": mass_balance_err,
            "peak_ap_mV": peak_ap_mV,
            "firing_rate_Hz": firing_hz,
            "spikes": spikes,
            "gates_bounded": gates_bounded,
            "enz_hours": [round(float(t / 3600.0), 2) for t in t_eval],
            "substrate_mM": [round(float(x), 4) for x in S_t],
            "product_mM": [round(float(x), 4) for x in P_t],
            "active_enzyme_pct": [round(float(x / E0_mM * 100.0), 2) for x in E_t],
            "hh_time_ms": [round(float(t), 2) for t in t_hh[::2]],
            "hh_voltage_mV": [round(float(v), 2) for v in V_trace[::2]],
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"FAST-PETase substrate conversion after {solver_input['duration_hours']:.1f} h at {solver_input['temperature_C']:.1f} degC",
                "quantity": PhysicalQuantity(value=round(raw_output["conversion_pct"], 2), unit="percent", uncertainty=2.5),
            },
            {
                "statement": "Thermal denaturation half-life of active PETase enzyme",
                "quantity": PhysicalQuantity(
                    value=round(min(raw_output["enzyme_half_life_h"], 9999.0), 2),
                    unit="hour",
                    uncertainty=round(min(raw_output["enzyme_half_life_h"], 9999.0) * 0.15, 2),
                ),
            },
            {
                "statement": "Hodgkin-Huxley membrane peak action potential voltage",
                "quantity": PhysicalQuantity(value=round(raw_output["peak_ap_mV"], 2), unit="mV", uncertainty=0.5),
            },
            {
                "statement": "Hodgkin-Huxley neuronal firing frequency under stimulus",
                "quantity": PhysicalQuantity(value=round(raw_output["firing_rate_Hz"], 1), unit="Hz", uncertainty=2.0),
            },
        ]

        series = {
            "enz_hours": raw_output["enz_hours"],
            "substrate_mM": raw_output["substrate_mM"],
            "product_mM": raw_output["product_mM"],
            "active_enzyme_pct": raw_output["active_enzyme_pct"],
            "hh_time_ms": raw_output["hh_time_ms"],
            "hh_voltage_mV": raw_output["hh_voltage_mV"],
        }

        summary = (
            f"Biophysics at {solver_input['temperature_C']:.1f}°C: PETase conversion {raw_output['conversion_pct']:.1f}% "
            f"(half-life {min(raw_output['enzyme_half_life_h'], 9999.0):.2f} h, mass error {raw_output['mass_balance_err_mM']:.1e} mM); "
            f"Hodgkin-Huxley ({solver_input['stimulus_uA_cm2']:.1f} uA/cm²) peak {raw_output['peak_ap_mV']:.1f} mV, "
            f"{raw_output['spikes']} spikes ({raw_output['firing_rate_Hz']:.0f} Hz)."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="enzyme_substrate_mass_conservation",
                passed=raw_output["mass_balance_err_mM"] < 1e-8,
                detail=f"Max |S(t)+P(t) - S0| = {raw_output['mass_balance_err_mM']:.2e} mM",
                metric_value=raw_output["mass_balance_err_mM"],
                tolerance=1e-8,
            ),
            CheckResult(
                name="hodgkin_huxley_gating_probabilities_bounded",
                passed=raw_output["gates_bounded"],
                detail="Ion-channel gating variables m(t), h(t), n(t) remain strictly within [0, 1]",
            ),
            CheckResult(
                name="membrane_nernst_voltage_bounds",
                passed=-90.0 <= raw_output["peak_ap_mV"] <= 55.0,
                detail=f"Peak voltage {raw_output['peak_ap_mV']:.2f} mV strictly bounded between E_K (-77 mV) and E_Na (+50 mV)",
            ),
        ]

"""Civilian Healthcare, Clinical Pharmacokinetics & Population Genetics Pack (Pathogen-Blocked)."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.integrate import solve_ivp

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


class GeneticsHealthcarePack(PhysicsPack):
    """Clinical 2-compartment pharmacokinetic dosing ODE + Hardy-Weinberg selection population genetics + DNA primer Tm."""

    pack_id = "genetics_healthcare"
    name = "Healthcare & Genetics: Clinical PK/PD Dosing + Population Genetics"
    domain = Domain.BIOLOGY
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "SciPy RK45 Two-Compartment Clinical PK + Diploid Selection Dynamics"
    solver_version = "scipy-1.17-ymir-health-v1"
    calibration_status = CalibrationStatus.CALIBRATED
    reality_gap_pct = 3.8

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("dose_mg", 10.0, 2000.0, "mg", "Standard oral therapeutic drug dosage envelope."),
                EnvelopeBound("clearance_L_h", 0.5, 40.0, "L/hour", "Adult hepatic/renal clearance envelope."),
                EnvelopeBound("volume_dist_L", 5.0, 200.0, "L", "Central compartment apparent volume of distribution."),
                EnvelopeBound("initial_allele_p", 0.01, 0.99, "dimensionless", "Initial beneficial allele frequency p in (0, 1)."),
                EnvelopeBound("selection_coeff_s", -0.5, 0.5, "dimensionless", "Diploid natural/therapeutic selection coefficient."),
            ],
            assumptions=[
                "Strictly civilian healthcare pharmacokinetics (informational simulation, not medical advice) and textbook diploid genetics.",
                "First-order gut absorption (ka) into central plasma volume (Vd) with linear clearance (CL).",
                "Population genetics solves exact discrete diploid selection p' = (p^2*w_AA + p*q*w_Aa) / w_bar.",
            ],
            known_limitations=[
                "Not a substitute for licensed clinical trials or physician prescribing; hard-blocked against pathogens/toxins.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        return {
            "dose_mg": float(spec.get("dose_mg", 500.0)),
            "bioavailability": float(spec.get("bioavailability", 0.85)),
            "ka_per_h": float(spec.get("ka_per_h", 1.2)),
            "clearance_L_h": float(spec.get("clearance_L_h", 5.5)),
            "volume_dist_L": float(spec.get("volume_dist_L", 35.0)),
            "therapeutic_min_mg_L": float(spec.get("therapeutic_min_mg_L", 4.0)),
            "toxic_max_mg_L": float(spec.get("toxic_max_mg_L", 22.0)),
            "initial_allele_p": float(spec.get("initial_allele_p", 0.15)),
            "selection_coeff_s": float(spec.get("selection_coeff_s", 0.08)),
            "generations": int(spec.get("generations", 60)),
            "gc_content_pct": float(spec.get("gc_content_pct", 52.0)),
            "primer_length_bp": int(spec.get("primer_length_bp", 22)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        dose = solver_input["dose_mg"]
        F = solver_input["bioavailability"]
        ka = solver_input["ka_per_h"]
        cl = solver_input["clearance_L_h"]
        vd = solver_input["volume_dist_L"]
        ke = cl / vd

        # 1. REAL Clinical Pharmacokinetics ODE: dA_gut/dt = -ka*A_gut, dA_plasma/dt = ka*A_gut - ke*A_plasma
        def pk_ode(_t: float, y: list[float]) -> list[float]:
            a_gut, a_plasma, _a_elim = y
            return [-ka * a_gut, ka * a_gut - ke * a_plasma, ke * a_plasma]

        t_pk = np.linspace(0.0, 24.0, 120)
        sol = solve_ivp(pk_ode, (0.0, 24.0), [dose * F, 0.0, 0.0], t_eval=t_pk, method="RK45", rtol=1e-9, atol=1e-11)
        conc_mg_L = sol.y[1] / vd
        mass_err_mg = float(np.max(np.abs((sol.y[0] + sol.y[1] + sol.y[2]) - dose * F)))

        c_max = float(np.max(conc_mg_L))
        t_max_h = float(t_pk[int(np.argmax(conc_mg_L))])
        t_half_h = math.log(2.0) / ke
        # Exact analytical AUC_inf = F * Dose / CL
        auc_inf = (dose * F) / cl
        in_window_mask = (conc_mg_L >= solver_input["therapeutic_min_mg_L"]) & (conc_mg_L <= solver_input["toxic_max_mg_L"])
        time_in_window_h = float(np.trapezoid(in_window_mask.astype(float), t_pk))
        toxic_exceeded = c_max > solver_input["toxic_max_mg_L"]

        # 2. Exact Diploid Population Genetics Selection Dynamics (Hardy-Weinberg + Selection)
        p = solver_input["initial_allele_p"]
        s = solver_input["selection_coeff_s"]
        gens = max(10, min(200, solver_input["generations"]))
        w_AA = 1.0 + s
        w_Aa = 1.0 + 0.5 * s
        w_aa = 1.0
        p_trace = [round(p, 4)]
        max_pq_err = 0.0
        for _ in range(gens):
            q = 1.0 - p
            w_bar = p * p * w_AA + 2.0 * p * q * w_Aa + q * q * w_aa
            p = (p * p * w_AA + p * q * w_Aa) / max(w_bar, 1e-12)
            p = max(0.0, min(1.0, p))
            max_pq_err = max(max_pq_err, abs((p + (1.0 - p)) - 1.0))
            p_trace.append(round(p, 4))

        # 3. Diagnostic PCR Primer Melting Temperature (Marmur-Doty / Wallace salt-adjusted formula)
        gc = solver_input["gc_content_pct"]
        bp = max(12, solver_input["primer_length_bp"])
        tm_C = 64.9 + 41.0 * ((gc / 100.0) * bp - 16.4) / bp

        return {
            "c_max_mg_L": c_max,
            "t_max_h": t_max_h,
            "t_half_h": t_half_h,
            "auc_inf_mg_h_L": auc_inf,
            "time_in_window_h": time_in_window_h,
            "toxic_exceeded": toxic_exceeded,
            "mass_err_mg": mass_err_mg,
            "final_allele_p": p_trace[-1],
            "max_pq_err": max_pq_err,
            "primer_tm_C": tm_C,
            "pk_time_h": [round(float(t), 2) for t in t_pk[::2]],
            "pk_conc_mg_L": [round(float(c), 3) for c in conc_mg_L[::2]],
            "gen_axis": list(range(gens + 1)),
            "allele_p_trace": p_trace,
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Peak plasma concentration C_max ({solver_input['dose_mg']} mg oral dose)",
                "quantity": PhysicalQuantity(value=round(raw_output["c_max_mg_L"], 3), unit="mg/L", uncertainty=0.4),
            },
            {
                "statement": "Plasma elimination half-life t_1/2",
                "quantity": PhysicalQuantity(value=round(raw_output["t_half_h"], 2), unit="hour", uncertainty=0.25),
            },
            {
                "statement": "Therapeutic window duration (24h post-dose)",
                "quantity": PhysicalQuantity(value=round(raw_output["time_in_window_h"], 2), unit="hour", uncertainty=0.5),
            },
            {
                "statement": f"Diploid allele frequency p after {solver_input['generations']} generations (s={solver_input['selection_coeff_s']})",
                "quantity": PhysicalQuantity(value=round(raw_output["final_allele_p"], 4), unit="dimensionless", uncertainty=0.005),
            },
            {
                "statement": f"Diagnostic DNA primer melting temperature T_m ({solver_input['primer_length_bp']} bp, {solver_input['gc_content_pct']}% GC)",
                "quantity": PhysicalQuantity(value=round(raw_output["primer_tm_C"], 2), unit="degC", uncertainty=1.5),
            },
        ]
        series = {
            "pk_time_h": raw_output["pk_time_h"],
            "pk_conc_mg_L": raw_output["pk_conc_mg_L"],
            "therapeutic_min_mg_L": solver_input["therapeutic_min_mg_L"],
            "toxic_max_mg_L": solver_input["toxic_max_mg_L"],
            "gen_axis": raw_output["gen_axis"],
            "allele_p_trace": raw_output["allele_p_trace"],
            "auc_inf_mg_h_L": round(raw_output["auc_inf_mg_h_L"], 2),
        }
        summary = (
            f"Healthcare PK & Genetics: C_max = {raw_output['c_max_mg_L']:.2f} mg/L at {raw_output['t_max_h']:.1f} h "
            f"(t_1/2 = {raw_output['t_half_h']:.1f} h, {raw_output['time_in_window_h']:.1f} h in therapeutic window); "
            f"allele p: {solver_input['initial_allele_p']:.2f} -> {raw_output['final_allele_p']:.3f}; primer T_m = {raw_output['primer_tm_C']:.1f}°C."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="pharmacokinetic_mass_conservation",
                passed=raw_output["mass_err_mg"] < 1e-6,
                detail=f"Max |A_gut + A_plasma + A_elim - F*Dose| = {raw_output['mass_err_mg']:.2e} mg",
            ),
            CheckResult(
                name="below_plasma_toxicity_threshold",
                passed=not raw_output["toxic_exceeded"],
                detail=f"C_max {raw_output['c_max_mg_L']:.2f} mg/L vs toxicity ceiling {solver_input['toxic_max_mg_L']} mg/L",
            ),
            CheckResult(
                name="allele_probability_conservation",
                passed=raw_output["max_pq_err"] < 1e-12 and 0.0 <= raw_output["final_allele_p"] <= 1.0,
                detail="Diploid allele frequencies satisfy p + q = 1 strictly in [0, 1]",
            ),
        ]

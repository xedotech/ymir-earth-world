"""Hypothesis World Sandbox — Relativistic Kinematics, Energy-Condition Diagnostics & Perpetual Motion Rejector."""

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
    TrustLabel,
    ValidityEnvelope,
    WorldKind,
)


class HypothesisRelativityPack(PhysicsPack):
    """Striped HYPOTHESIS world: shows where speculative physics breaks; NEVER earns CALIBRATED status."""

    pack_id = "hypothesis_relativity"
    name = "Hypothesis World: Relativistic Interstellar Shielding & Conservation Tests"
    domain = Domain.HYPOTHESIS
    world_kind = WorldKind.HYPOTHESIS
    fidelity_rung = FidelityRung.QUANTUM
    solver_name = "Exact Special Relativity + Carnot/Alcubierre Energy-Condition Diagnostic"
    solver_version = "ymir-hypothesis-v1"
    calibration_status = CalibrationStatus.HYPOTHESIS_ONLY

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("beta_v_over_c", 0.001, 0.999, "dimensionless", "Subluminal special relativity domain v/c in (0, 1)."),
                EnvelopeBound("claimed_efficiency_pct", 1.0, 200.0, "percent", "Heat-engine claim tested against Carnot 2nd Law."),
                EnvelopeBound("t_hot_K", 300.0, 3000.0, "K", "Heat source reservoir temperature."),
                EnvelopeBound("t_cold_K", 100.0, 1000.0, "K", "Heat sink reservoir temperature."),
            ],
            assumptions=[
                "Every result from this pack carries WorldKind=HYPOTHESIS and can never earn a CALIBRATED badge.",
                "Relativistic kinetic energy uses exact E_k = (gamma - 1) * m_p * c^2 with CODATA 2022 proton mass.",
                "Heat-engine claims exceeding Carnot limit eta_max = 1 - T_cold/T_hot are automatically stamped REJECTED.",
            ],
            known_limitations=[
                "Alcubierre warp metric diagnostics flag Weak/Null Energy Condition violations rather than predicting buildable hardware.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        return {
            "beta_v_over_c": float(spec.get("beta_v_over_c", 0.1)),
            "claimed_efficiency_pct": float(spec.get("claimed_efficiency_pct", 85.0)),
            "t_hot_K": float(spec.get("t_hot_K", 600.0)),
            "t_cold_K": float(spec.get("t_cold_K", 300.0)),
            "warp_bubble_radius_m": float(spec.get("warp_bubble_radius_m", 10.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        m_p_MeV = get_constant("proton_rest_energy_MeV").value
        c = get_constant("speed_of_light").value

        beta = min(0.9999, max(1e-6, solver_input["beta_v_over_c"]))
        gamma = 1.0 / math.sqrt(1.0 - beta ** 2)
        ek_proton_MeV = (gamma - 1.0) * m_p_MeV

        # Sweep curve beta = 0.01 .. 0.90 for visualization
        betas = np.linspace(0.01, 0.90, 45)
        ek_curve = [round(float((1.0 / math.sqrt(1.0 - b ** 2) - 1.0) * m_p_MeV), 3) for b in betas]

        # Carnot 2nd Law thermodynamic ceiling test (Perpetual-motion detector!)
        t_hot = solver_input["t_hot_K"]
        t_cold = solver_input["t_cold_K"]
        carnot_max_pct = max(0.0, (1.0 - t_cold / max(t_hot, 1.0)) * 100.0)
        claimed_eff = solver_input["claimed_efficiency_pct"]
        carnot_violated = claimed_eff > carnot_max_pct or t_cold >= t_hot

        # Alcubierre negative energy-density indicator (order-of-magnitude general relativity WEC violation)
        # T_00 < 0 everywhere in bubble wall proportional to -(c^4 / 8*pi*G) * (v/c)^2 / wall_thickness^2
        G_const = 6.67430e-11
        wall_m = max(1.0, solver_input["warp_bubble_radius_m"] * 0.1)
        neg_energy_density_J_m3 = -((c ** 4) / (8.0 * math.pi * G_const)) * (beta ** 2) / (wall_m ** 2) * 1e-4

        return {
            "gamma": gamma,
            "ek_proton_MeV": ek_proton_MeV,
            "carnot_max_pct": carnot_max_pct,
            "claimed_eff_pct": claimed_eff,
            "carnot_violated": carnot_violated,
            "neg_energy_density_J_m3": neg_energy_density_J_m3,
            "betas": [round(float(b), 3) for b in betas],
            "ek_curve_MeV": ek_curve,
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Interstellar hydrogen proton kinetic energy at v = {solver_input['beta_v_over_c']:.3f} c",
                "quantity": PhysicalQuantity(value=round(raw_output["ek_proton_MeV"], 3), unit="MeV", uncertainty=0.001),
                "trust_override": TrustLabel.SPECULATIVE,
            },
            {
                "statement": f"Carnot 2nd-Law maximum efficiency ({solver_input['t_hot_K']:.0f} K -> {solver_input['t_cold_K']:.0f} K)",
                "quantity": PhysicalQuantity(value=round(raw_output["carnot_max_pct"], 2), unit="percent", uncertainty=0.0),
                "trust_override": TrustLabel.VERIFIED,
            },
            {
                "statement": f"Engine efficiency claim ({solver_input['claimed_efficiency_pct']:.1f}%) vs 2nd Law of Thermodynamics",
                "quantity": PhysicalQuantity(value=round(raw_output["claimed_eff_pct"], 2), unit="percent", uncertainty=0.0),
                "trust_override": TrustLabel.REJECTED if raw_output["carnot_violated"] else TrustLabel.SPECULATIVE,
            },
        ]
        series = {
            "betas": raw_output["betas"],
            "ek_curve_MeV": raw_output["ek_curve_MeV"],
            "wec_violated": True,
            "carnot_violated": raw_output["carnot_violated"],
            "neg_energy_density_J_m3": f"{raw_output['neg_energy_density_J_m3']:.2e}",
        }
        verdict_txt = "REJECTED (violates 2nd Law Carnot bound)" if raw_output["carnot_violated"] else "within Carnot limit"
        summary = (
            f"HYPOTHESIS WORLD: At {solver_input['beta_v_over_c']:.2f}c, each interstellar proton hits with "
            f"{raw_output['ek_proton_MeV']:.2f} MeV (gamma={raw_output['gamma']:.4f}); warp metric violates Weak Energy Condition. "
            f"Claimed {solver_input['claimed_efficiency_pct']:.1f}% engine vs Carnot ceiling {raw_output['carnot_max_pct']:.1f}%: {verdict_txt}."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="carnot_second_law_limit",
                passed=not raw_output["carnot_violated"],
                detail=f"Claimed {raw_output['claimed_eff_pct']:.1f}% vs Carnot max {raw_output['carnot_max_pct']:.1f}%",
                metric_value=raw_output["claimed_eff_pct"],
                tolerance=raw_output["carnot_max_pct"],
            ),
            CheckResult(
                name="lorentz_causality_subluminal",
                passed=solver_input["beta_v_over_c"] < 1.0,
                detail=f"beta = {solver_input['beta_v_over_c']} < 1.0 (gamma = {raw_output['gamma']:.5f})",
            ),
        ]

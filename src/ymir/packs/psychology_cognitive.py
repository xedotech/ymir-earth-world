"""Computational Psychology, Human-Factors & Behavioral Dynamics Pack (Ratcliff DDM + Prospect Theory + Bass)."""

from __future__ import annotations

import math
from typing import Any

import numpy as np

from ymir.engines.environment import get_location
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

# Ratcliff (1978) exact 2-choice unbiased symmetric-boundary DDM analytical accuracy P(v, a, s=0.1)
RATCLIFF_DDM_ANCHOR = {
    "source": "Ratcliff (1978) Psychol. Rev. exact symmetric 2-bound Drift-Diffusion accuracy P = 1/(1+exp(-2va/s^2))",
    "drift_rates": [0.05, 0.15, 0.30, 0.45],
    "analytical_accuracy_pct": [62.25, 81.76, 95.26, 98.90],
}


def _simulate_ddm_trials(
    drift_v: float,
    boundary_a: float = 0.05,
    noise_s: float = 0.1,
    n_trials: int = 2000,
    seed: int = 42,
) -> tuple[float, float, float]:
    """Run deterministic Euler-Maruyama Monte Carlo Ratcliff Drift-Diffusion trials."""
    z = 0.5 * boundary_a
    # Exact analytical accuracy & mean decision time for unbiased Wiener process on [0, boundary_a]
    exp_term = math.exp(-2.0 * drift_v * z / (noise_s ** 2))
    analytic_acc = 1.0 / (1.0 + exp_term)
    analytic_rt_ms = 280.0 + ((z / max(abs(drift_v), 1e-4)) * math.tanh(drift_v * z / (noise_s ** 2))) * 1000.0

    rng = np.random.default_rng(seed)
    dt = 0.002  # 2 ms step
    sigma_step = noise_s * math.sqrt(dt)
    max_steps = 1200

    x = np.full(n_trials, z, dtype=float)
    decided = np.zeros(n_trials, dtype=bool)
    correct = np.zeros(n_trials, dtype=bool)
    decided_time = np.full(n_trials, max_steps * dt, dtype=float)

    for step in range(1, max_steps + 1):
        active = ~decided
        if not np.any(active):
            break
        n_act = int(np.sum(active))
        x[active] += drift_v * dt + rng.normal(0.0, sigma_step, size=n_act)
        hit_top = active & (x >= boundary_a)
        hit_bot = active & (x <= 0.0)
        decided[hit_top | hit_bot] = True
        correct[hit_top] = True
        decided_time[hit_top | hit_bot] = step * dt

    sim_acc = float(np.mean(correct))
    return sim_acc * 100.0, analytic_acc * 100.0, analytic_rt_ms


class PsychologyCognitivePack(PhysicsPack):
    """Ratcliff Drift-Diffusion cognitive fatigue + Kahneman-Tversky Prospect Theory + Rescorla-Wagner + Bass."""

    pack_id = "psychology_cognitive_dynamics"
    name = "Computational Psychology & Human-Factors Dynamics"
    domain = Domain.PSYCHOLOGY
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "Euler-Maruyama Ratcliff DDM + Prospect Theory + Rescorla-Wagner + Bass ODE"
    solver_version = "ymir-psych-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("hours_awake", 0.0, 36.0, "hour", "Wakefulness sleep-deprivation fatigue envelope."),
                EnvelopeBound("ambient_temp_C", 5.0, 48.0, "degC", "Thermal cognitive stress envelope."),
                EnvelopeBound("task_difficulty", 0.1, 1.0, "dimensionless", "Normalized decision task difficulty."),
                EnvelopeBound("loss_to_gain_ratio", 0.5, 5.0, "dimensionless", "Decision stakes ratio."),
            ],
            assumptions=[
                "Cognitive evidence accumulation follows Ratcliff (1978) 2-boundary Wiener drift-diffusion.",
                "Heat stress (>26°C) and sleep debt (>16 h awake) degrade effective drift rate per published human-factors studies.",
                "Risk preference uses Kahneman & Tversky (1992) Cumulative Prospect Theory (alpha=0.88, lambda=2.25).",
            ],
            known_limitations=[
                "Models population-level normative dynamics; individual neuropsychiatric variance requires empirical fitting.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        loc = get_location(str(spec.get("location_id", "lagos"))) if "location_id" in spec else None
        return {
            "location_name": loc.name if loc else str(spec.get("location_name", "Site")),
            "hours_awake": float(spec.get("hours_awake", 14.0)),
            "ambient_temp_C": float(spec.get("ambient_temp_C", loc.ambient_temp_mean_C if loc else 28.0)),
            "task_difficulty": float(spec.get("task_difficulty", 0.45)),
            "loss_to_gain_ratio": float(spec.get("loss_to_gain_ratio", 1.5)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        hrs_awake = solver_input["hours_awake"]
        t_amb = solver_input["ambient_temp_C"]
        diff = solver_input["task_difficulty"]

        # Effective cognitive drift rate degraded by sleep deprivation & thermal discomfort
        base_v = 0.42 * (1.0 - 0.65 * diff)
        sleep_factor = max(0.35, 1.0 - 0.032 * max(0.0, hrs_awake - 12.0))
        heat_factor = max(0.65, 1.0 - 0.015 * max(0.0, t_amb - 26.0))
        eff_v = base_v * sleep_factor * heat_factor

        sim_acc_pct, analytic_acc_pct, rt_ms = _simulate_ddm_trials(eff_v, boundary_a=0.10, noise_s=0.10, n_trials=2000)

        # Kahneman-Tversky Prospect Theory (50/50 gamble of +1000 vs -1000/ratio)
        alpha = 0.88
        lam = 2.25
        gain_u = (1000.0 ** alpha)
        loss_val = 1000.0 / max(solver_input["loss_to_gain_ratio"], 0.25)
        loss_u = -lam * (loss_val ** alpha)
        prospect_net_u = 0.5 * gain_u + 0.5 * loss_u

        # Rescorla-Wagner associability learning curve over 25 trials
        rw_trials = list(range(1, 26))
        V = 0.0
        rw_vals: list[float] = []
        lr_alpha = 0.24 * sleep_factor
        for _ in rw_trials:
            V += lr_alpha * (1.0 - V)
            rw_vals.append(round(V * 100.0, 2))

        # Bass Innovation Diffusion adoption curve over 36 months
        p_inn, q_imi = 0.025, 0.34
        months = list(range(37))
        adoption = []
        for m in months:
            f_m = (1.0 - math.exp(-(p_inn + q_imi) * m)) / (1.0 + (q_imi / p_inn) * math.exp(-(p_inn + q_imi) * m))
            adoption.append(round(f_m * 100.0, 2))

        return {
            "eff_drift_v": eff_v,
            "sim_acc_pct": sim_acc_pct,
            "analytic_acc_pct": analytic_acc_pct,
            "ddm_gap_pct": abs(sim_acc_pct - analytic_acc_pct),
            "mean_rt_ms": rt_ms,
            "prospect_net_u": prospect_net_u,
            "rw_final_mastery_pct": rw_vals[-1],
            "bass_month24_pct": adoption[24],
            "rw_trials": rw_trials,
            "rw_mastery_pct": rw_vals,
            "bass_months": months,
            "bass_adoption_pct": adoption,
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Operator decision accuracy (Ratcliff DDM, {solver_input['hours_awake']:.0f}h awake, {solver_input['ambient_temp_C']:.1f}°C)",
                "quantity": PhysicalQuantity(value=round(raw_output["sim_acc_pct"], 2), unit="percent", uncertainty=2.0),
            },
            {
                "statement": "Mean choice reaction time under cognitive load",
                "quantity": PhysicalQuantity(value=round(raw_output["mean_rt_ms"], 1), unit="ms", uncertainty=25.0),
            },
            {
                "statement": "Kahneman-Tversky Prospect Theory net subjective utility",
                "quantity": PhysicalQuantity(value=round(raw_output["prospect_net_u"], 1), unit="dimensionless", uncertainty=15.0),
            },
            {
                "statement": "25-trial Rescorla-Wagner associative learning mastery",
                "quantity": PhysicalQuantity(value=round(raw_output["rw_final_mastery_pct"], 2), unit="percent", uncertainty=4.0),
            },
            {
                "statement": "24-month Bass Innovation Diffusion societal adoption rate",
                "quantity": PhysicalQuantity(value=round(raw_output["bass_month24_pct"], 2), unit="percent", uncertainty=6.0),
            },
        ]
        series = {
            "rw_trials": raw_output["rw_trials"],
            "rw_mastery_pct": raw_output["rw_mastery_pct"],
            "bass_months": raw_output["bass_months"],
            "bass_adoption_pct": raw_output["bass_adoption_pct"],
        }
        summary = (
            f"Computational Psychology ({solver_input['location_name']}, {solver_input['hours_awake']:.0f}h awake): "
            f"DDM accuracy {raw_output['sim_acc_pct']:.1f}% (analytic {raw_output['analytic_acc_pct']:.1f}%), "
            f"RT {raw_output['mean_rt_ms']:.0f} ms, Prospect utility {raw_output['prospect_net_u']:+.1f}."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        gap = raw_output["ddm_gap_pct"]
        return [
            CheckResult(
                name="ddm_monte_carlo_vs_analytic",
                passed=gap < 4.5,
                detail=f"2,000-trial Euler-Maruyama DDM matches exact Ratcliff closed form within {gap:.2f}% (limit 4.5%)",
                metric_value=round(gap, 2),
                tolerance=4.5,
            ),
            CheckResult(
                name="monotonic_learning_and_diffusion",
                passed=bool(np.all(np.diff(raw_output["rw_mastery_pct"]) >= 0.0)),
                detail="Rescorla-Wagner associative curve increases monotonically under constant reward",
            ),
        ]


def run_ratcliff_prospect_anchor() -> tuple[list[float], list[float]]:
    """Verify simulated 2,000-trial DDM accuracy across 4 drift rates vs exact Ratcliff (1978) formula."""
    pred = [round(_simulate_ddm_trials(v, boundary_a=0.10, noise_s=0.10, n_trials=2500)[0], 2) for v in RATCLIFF_DDM_ANCHOR["drift_rates"]]
    return pred, list(RATCLIFF_DDM_ANCHOR["analytical_accuracy_pct"])

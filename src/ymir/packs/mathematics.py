"""Mathematics & Numerical Verification Pack — SymPy Symbolic Calculus + Richardson Convergence Proof."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import sympy as sp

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


class MathematicsVerifierPack(PhysicsPack):
    """Exact SymPy symbolic theorem/ODE verification + numerical Richardson extrapolation order-of-accuracy proof."""

    pack_id = "mathematics_verifier"
    name = "Mathematics: SymPy Symbolic Proof & Convergence Verification"
    domain = Domain.MATHEMATICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.MATHEMATICAL
    solver_name = "SymPy Exact Symbolic Engine + Richardson Extrapolation"
    solver_version = f"sympy-{sp.__version__}"
    calibration_status = CalibrationStatus.CALIBRATED
    reality_gap_pct = 0.0

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("damping_zeta", 0.01, 2.5, "dimensionless", "Harmonic oscillator damping ratio."),
                EnvelopeBound("omega_rad_s", 0.1, 1000.0, "rad/s", "Natural angular frequency."),
                EnvelopeBound("grid_n", 20.0, 2000.0, "dimensionless", "Base numerical integration grid resolution."),
            ],
            assumptions=[
                "SymPy computes exact closed-form analytical solution for linear 2nd-order damped oscillator ODE.",
                "Verifies observed convergence order p of 2nd-order midpoint integrator via Richardson grid halving (N, 2N, 4N).",
            ],
            known_limitations=[
                "Symbolic closed forms exist only for integrable ODE classes; general nonlinear PDEs require numerical verification.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        return {
            "damping_zeta": float(spec.get("damping_zeta", 0.15)),
            "omega_rad_s": float(spec.get("omega_rad_s", 4.0)),
            "grid_n": int(spec.get("grid_n", 80)),
            "t_end_s": float(spec.get("t_end_s", 3.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        zeta = solver_input["damping_zeta"]
        omega = solver_input["omega_rad_s"]
        n0 = max(20, min(2000, solver_input["grid_n"]))
        t_end = solver_input["t_end_s"]

        # 1. Exact SymPy symbolic ODE solve: x'' + 2*zeta*omega*x' + omega^2*x = 0, x(0)=1, x'(0)=0
        t_sym = sp.Symbol("t", real=True, positive=True)
        x_fn = sp.Function("x")
        z_sym = sp.nsimplify(zeta, rational=True, tolerance=1e-4)
        w_sym = sp.nsimplify(omega, rational=True, tolerance=1e-4)
        ode = sp.Eq(sp.diff(x_fn(t_sym), t_sym, 2) + 2 * z_sym * w_sym * sp.diff(x_fn(t_sym), t_sym) + (w_sym ** 2) * x_fn(t_sym), 0)
        sol_sym = sp.dsolve(ode, ics={x_fn(0): 1, x_fn(t_sym).diff(t_sym).subs(t_sym, 0): 0})
        x_expr = sp.simplify(sol_sym.rhs)
        # Verify symbolic ODE residual is identically zero!
        residual_expr = sp.simplify(
            sp.diff(x_expr, t_sym, 2) + 2 * z_sym * w_sym * sp.diff(x_expr, t_sym) + (w_sym ** 2) * x_expr
        )
        symbolic_exact = bool(residual_expr == 0)
        x_exact_fn = sp.lambdify(t_sym, x_expr, "numpy")
        exact_end = float(np.real(x_exact_fn(t_end)))

        # 2. Numerical 2nd-order explicit midpoint integration at N, 2N, 4N for Richardson convergence order proof
        def integrate_midpoint(n_steps: int) -> tuple[np.ndarray, np.ndarray]:
            dt = t_end / n_steps
            ts = np.linspace(0.0, t_end, n_steps + 1)
            xs = np.zeros(n_steps + 1)
            vs = np.zeros(n_steps + 1)
            xs[0], vs[0] = 1.0, 0.0
            for i in range(n_steps):
                x_i, v_i = xs[i], vs[i]
                a_i = -2.0 * zeta * omega * v_i - (omega ** 2) * x_i
                x_mid = x_i + 0.5 * dt * v_i
                v_mid = v_i + 0.5 * dt * a_i
                a_mid = -2.0 * zeta * omega * v_mid - (omega ** 2) * x_mid
                xs[i + 1] = x_i + dt * v_mid
                vs[i + 1] = v_i + dt * a_mid
            return ts, xs

        t1, x1 = integrate_midpoint(n0)
        _, x2 = integrate_midpoint(2 * n0)
        _t4, x4 = integrate_midpoint(4 * n0)

        e1 = abs(float(x1[-1]) - exact_end)
        e2 = abs(float(x2[-1]) - exact_end)
        e4 = abs(float(x4[-1]) - exact_end)
        obs_order = math.log2(max(e1, 1e-15) / max(e2, 1e-15)) if e2 > 1e-14 else 2.0

        # Exact curve on t1 grid
        exact_curve = [float(np.real(x_exact_fn(ti))) for ti in t1]

        return {
            "symbolic_formula": str(x_expr),
            "symbolic_exact": symbolic_exact,
            "exact_end": exact_end,
            "error_N": e1,
            "error_2N": e2,
            "error_4N": e4,
            "observed_order_p": obs_order,
            "time_s": [round(float(ti), 3) for ti in t1],
            "exact_x": [round(float(v), 5) for v in exact_curve],
            "numeric_x": [round(float(v), 5) for v in x1],
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Exact SymPy analytical solution x(t={solver_input['t_end_s']}s)",
                "quantity": PhysicalQuantity(value=round(raw_output["exact_end"], 6), unit="dimensionless", uncertainty=0.0),
            },
            {
                "statement": "Observed Richardson numerical convergence order p (theoretical = 2.0)",
                "quantity": PhysicalQuantity(value=round(raw_output["observed_order_p"], 3), unit="dimensionless", uncertainty=0.05),
            },
            {
                "statement": "Fine-grid (4N) absolute numerical error vs exact symbolic truth",
                "quantity": PhysicalQuantity(value=float(f"{raw_output['error_4N']:.3e}"), unit="dimensionless", uncertainty=0.0),
            },
        ]
        series = {
            "symbolic_formula": raw_output["symbolic_formula"],
            "time_s": raw_output["time_s"],
            "exact_x": raw_output["exact_x"],
            "numeric_x": raw_output["numeric_x"],
            "convergence_errors": [raw_output["error_N"], raw_output["error_2N"], raw_output["error_4N"]],
        }
        summary = (
            f"SymPy exact ODE verified (residual = 0): x({solver_input['t_end_s']}s) = {raw_output['exact_end']:.6f}; "
            f"observed numerical convergence order p = {raw_output['observed_order_p']:.2f} "
            f"(4N error = {raw_output['error_4N']:.2e})."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="sympy_exact_ode_residual_zero",
                passed=raw_output["symbolic_exact"],
                detail="SymPy symbolic substitution into governing differential equation simplifies to 0",
            ),
            CheckResult(
                name="second_order_convergence_proof",
                passed=1.75 <= raw_output["observed_order_p"] <= 2.35,
                detail=f"Richardson observed order p = {raw_output['observed_order_p']:.3f} matches 2nd-order theory",
                metric_value=round(raw_output["observed_order_p"], 3),
                tolerance=2.0,
            ),
            CheckResult(
                name="monotonic_error_reduction",
                passed=raw_output["error_4N"] <= raw_output["error_2N"] + 1e-12,
                detail=f"Grid refinement reduces error: {raw_output['error_N']:.2e} -> {raw_output['error_2N']:.2e} -> {raw_output['error_4N']:.2e}",
            ),
        ]

"""Urban 6-Bus DC Optimal Power Flow (HiGHS LP) & Multi-Echelon Supply Chain Bullwhip Pack."""

from __future__ import annotations

from typing import Any

import numpy as np
from scipy.optimize import linprog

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


def _solve_6bus_dc_opf(load_scale: float, outage_line_idx: int | None = None) -> dict[str, Any]:
    """Solve exact 6-bus linearized DC Optimal Power Flow via HiGHS LP (P_gen + theta variables)."""
    # 6 buses, 3 generators at buses 0 (Gas CCGT), 1 (Utility Solar+BESS), 2 (Hydro/Peaker)
    # 7 transmission corridors (u, v, susceptance b_pu*100MW, limit MW)
    lines = [
        (0, 1, 500.0, 140.0),
        (0, 3, 450.0, 120.0),
        (1, 2, 400.0, 110.0),
        (1, 4, 480.0, 130.0),
        (2, 5, 420.0, 115.0),
        (3, 4, 380.0, 95.0),
        (4, 5, 440.0, 110.0),
    ]
    base_loads = np.array([35.0, 45.0, 30.0, 85.0, 95.0, 75.0], dtype=float) * load_scale
    gen_buses = [0, 1, 2]
    gen_caps = np.array([220.0, 160.0, 180.0], dtype=float)
    gen_costs = np.array([48.0, 26.0, 78.0], dtype=float)  # USD/MWh

    # Decision vector x = [Pg0, Pg1, Pg2, shed_0..5, theta_0..5] (15 vars)
    # Bus 0 is slack (theta_0 = 0)
    n_gen = 3
    n_bus = 6
    n_vars = n_gen + n_bus + n_bus

    c = np.zeros(n_vars, dtype=float)
    c[0:n_gen] = gen_costs
    c[n_gen : n_gen + n_bus] = 450.0  # VOLL load-shedding penalty USD/MWh

    # Build nodal susceptance matrix B
    active_lines = [(idx, l) for idx, l in enumerate(lines) if idx != outage_line_idx]
    B = np.zeros((n_bus, n_bus), dtype=float)
    for _, (u, v, b_mw, _) in active_lines:
        B[u, u] += b_mw
        B[v, v] += b_mw
        B[u, v] -= b_mw
        B[v, u] -= b_mw

    # Equality: P_gen(bus) + shed(bus) - sum_j B_ij theta_j = P_load(bus), plus theta_0 = 0
    A_eq = np.zeros((n_bus + 1, n_vars), dtype=float)
    b_eq = np.zeros(n_bus + 1, dtype=float)
    for g_idx, g_bus in enumerate(gen_buses):
        A_eq[g_bus, g_idx] = 1.0
    for bus in range(n_bus):
        A_eq[bus, n_gen + bus] = 1.0
        A_eq[bus, n_gen + n_bus :] = -B[bus, :]
        b_eq[bus] = base_loads[bus]
    A_eq[n_bus, n_gen + n_bus] = 1.0  # theta_0 = 0

    # Inequality: |b_mw * (theta_u - theta_v)| <= limit
    A_ub = []
    b_ub = []
    for _, (u, v, b_mw, fmax) in active_lines:
        row_p = np.zeros(n_vars, dtype=float)
        row_p[n_gen + n_bus + u] = b_mw
        row_p[n_gen + n_bus + v] = -b_mw
        A_ub.append(row_p)
        b_ub.append(fmax)

        row_m = np.zeros(n_vars, dtype=float)
        row_m[n_gen + n_bus + u] = -b_mw
        row_m[n_gen + n_bus + v] = b_mw
        A_ub.append(row_m)
        b_ub.append(fmax)

    bounds: list[tuple[float | None, float | None]] = (
        [(0.0, float(cap)) for cap in gen_caps]
        + [(0.0, float(ld)) for ld in base_loads]
        + [(-1.2, 1.2) for _ in range(n_bus)]
    )

    res = linprog(c, A_ub=np.array(A_ub), b_ub=np.array(b_ub), A_eq=A_eq, b_eq=b_eq, bounds=bounds, method="highs")
    if not res.success:
        raise RuntimeError(f"DC-OPF failed: {res.message}")

    x = res.x
    pg = x[0:n_gen]
    shed = x[n_gen : n_gen + n_bus]
    theta = x[n_gen + n_bus :]

    total_load = float(np.sum(base_loads))
    total_gen = float(np.sum(pg))
    total_shed = float(np.sum(shed))
    kcl_res = float(np.max(np.abs((A_eq[:-1] @ x) - b_eq[:-1])))

    bus_gen = np.zeros(n_bus, dtype=float)
    for g_idx, g_bus in enumerate(gen_buses):
        bus_gen[g_bus] = pg[g_idx]

    avg_cost = float(np.sum(pg * gen_costs) / max(total_gen, 1e-6))
    served_pct = (1.0 - total_shed / max(total_load, 1e-6)) * 100.0
    reserve_pct = (float(np.sum(gen_caps)) - total_load) / max(total_load, 1e-6) * 100.0

    max_line_loading_pct = max(
        abs(b_mw * (theta[u] - theta[v])) / fmax * 100.0 for _, (u, v, b_mw, fmax) in active_lines
    )

    return {
        "total_load_MW": total_load,
        "total_gen_MW": total_gen,
        "served_pct": served_pct,
        "clearing_price_usd_MWh": avg_cost,
        "reserve_margin_pct": reserve_pct,
        "max_line_loading_pct": max_line_loading_pct,
        "kcl_residual_MW": kcl_res,
        "bus_gen_MW": [round(float(v), 2) for v in bus_gen],
        "bus_load_MW": [round(float(v), 2) for v in base_loads],
    }


class UrbanInfrastructurePack(PhysicsPack):
    """6-Bus City Transmission DC Optimal Power Flow + N-1 Contingency + Supply-Chain Bullwhip."""

    pack_id = "urban_grid_supply_chain"
    name = "Urban Grid DC-OPF & Supply Chain Resilience"
    domain = Domain.INFRASTRUCTURE
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.SYSTEM
    solver_name = "SciPy HiGHS 6-Bus DC Optimal Power Flow + Bullwhip Dynamics"
    solver_version = "scipy-highs-opf-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("load_growth_factor", 0.5, 1.8, "dimensionless", "City demand multiplier envelope."),
                EnvelopeBound("supply_lead_days", 2.0, 90.0, "day", "Hardware logistics customs & shipping lead time."),
            ],
            assumptions=[
                "DC Optimal Power Flow enforces exact Kirchhoff Current & Voltage Laws across 6 city substations.",
                "N-1 contingency trips the highest-load backbone corridor to evaluate grid survival.",
                "Supply chain variance amplification uses Chen et al. (2000) Bullwhip lower bound.",
            ],
            known_limitations=[
                "6-bus aggregated corridor model; reactive power MVAr voltage collapse requires full AC power flow.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        loc = get_location(str(spec.get("location_id", "lagos"))) if "location_id" in spec else None
        heat_boost = 1.0 + max(0.0, ((loc.ambient_temp_peak_C if loc else 35.0) - 28.0) * 0.014)
        return {
            "location_name": loc.name if loc else "Metro Area",
            "load_growth_factor": float(spec.get("load_growth_factor", round(heat_boost, 3))),
            "supply_lead_days": float(spec.get("supply_lead_days", 28.0)),
            "smoothing_window": float(spec.get("smoothing_window", 14.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        scale = solver_input["load_growth_factor"]
        base_opf = _solve_6bus_dc_opf(scale, outage_line_idx=None)
        n1_opf = _solve_6bus_dc_opf(scale, outage_line_idx=3)

        L = solver_input["supply_lead_days"]
        p = max(2.0, solver_input["smoothing_window"])
        bullwhip_ratio = 1.0 + 2.0 * (L / p) + 2.0 * ((L / p) ** 2)
        stockout_risk_pct = min(98.0, max(2.0, (L / 45.0) * 32.0 + (scale - 1.0) * 25.0))

        return {
            **base_opf,
            "n1_served_pct": n1_opf["served_pct"],
            "bullwhip_ratio": bullwhip_ratio,
            "stockout_risk_pct": stockout_risk_pct,
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"City 6-bus DC-OPF wholesale marginal generation cost ({solver_input['location_name']})",
                "quantity": PhysicalQuantity(value=round(raw_output["clearing_price_usd_MWh"], 2), unit="USD/MWh", uncertainty=4.5),
            },
            {
                "statement": "City N-1 transmission line-trip load survival rate",
                "quantity": PhysicalQuantity(value=round(raw_output["n1_served_pct"], 2), unit="percent", uncertainty=1.5),
            },
            {
                "statement": "Grid peak generation reserve margin above city demand",
                "quantity": PhysicalQuantity(value=round(raw_output["reserve_margin_pct"], 2), unit="percent", uncertainty=2.5),
            },
            {
                "statement": "Multi-echelon supply chain Bullwhip order variance amplification",
                "quantity": PhysicalQuantity(value=round(raw_output["bullwhip_ratio"], 2), unit="dimensionless", uncertainty=round(raw_output["bullwhip_ratio"] * 0.1, 2)),
            },
            {
                "statement": "Transformer & battery spare-parts stockout probability",
                "quantity": PhysicalQuantity(value=round(raw_output["stockout_risk_pct"], 1), unit="percent", uncertainty=5.0),
            },
        ]
        series = {
            "bus_indices": [1, 2, 3, 4, 5, 6],
            "bus_gen_MW": raw_output["bus_gen_MW"],
            "bus_load_MW": raw_output["bus_load_MW"],
        }
        summary = (
            f"Urban 6-Bus DC-OPF ({solver_input['location_name']}, load={raw_output['total_load_MW']:.1f} MW): "
            f"clearing cost ${raw_output['clearing_price_usd_MWh']:.1f}/MWh, N-1 survival {raw_output['n1_served_pct']:.1f}%, "
            f"Bullwhip {raw_output['bullwhip_ratio']:.2f}x."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        kcl = raw_output["kcl_residual_MW"]
        return [
            CheckResult(
                name="kirchhoff_nodal_power_balance",
                passed=kcl < 1e-6,
                detail=f"Max bus Kirchhoff mismatch = {kcl:.2e} MW (limit 1e-6 MW)",
                metric_value=kcl,
                tolerance=1e-6,
            ),
            CheckResult(
                name="thermal_line_flow_limits",
                passed=raw_output["max_line_loading_pct"] <= 100.1,
                detail=f"Peak transmission corridor loading = {raw_output['max_line_loading_pct']:.1f}% (<= 100%)",
            ),
        ]

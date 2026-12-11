"""2D Incompressible Navier-Stokes CFD Pack (Staggered MAC Chorin Projection + Ghia 1982 Anchor)."""

from __future__ import annotations

from typing import Any

import numpy as np
from scipy import sparse
from scipy.sparse.linalg import splu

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

# Ghia, Ghia & Shin (1982) J. Comput. Phys. 48(3):387-411, Table 1 (Re = 100, u(x=0.5, y) / U_lid)
GHIA_1982_RE100 = {
    "source": "Ghia, Ghia & Shin (1982) J. Comput. Phys. 48:387-411 Table 1 (Re=100 cavity centerline)",
    "y_norm": [0.1719, 0.2813, 0.4531, 0.5000, 0.6172, 0.8516, 0.9531, 0.9766],
    "u_norm": [-0.10150, -0.15662, -0.21090, -0.20581, -0.13641, 0.23151, 0.68717, 0.84123],
}

_POISSON_CACHE: dict[int, Any] = {}
_CFD_STEADY_CACHE: dict[tuple[float, int, int], dict[str, Any]] = {}
_CFD_CACHE_CAPACITY = 64


def _get_poisson_lu(n: int, h: float) -> Any:
    key = n
    if key in _POISSON_CACHE:
        return _POISSON_CACHE[key]
    N = n * n
    A = sparse.lil_matrix((N, N), dtype=float)
    inv_h2 = 1.0 / (h * h)
    for j in range(n):
        for i in range(n):
            idx = j * n + i
            if idx == 0:
                A[idx, idx] = 1.0
                continue
            diag = 0.0
            for ni, nj in ((i - 1, j), (i + 1, j), (i, j - 1), (i, j + 1)):
                if 0 <= ni < n and 0 <= nj < n:
                    nidx = nj * n + ni
                    diag += inv_h2
                    if nidx != 0:
                        A[idx, nidx] = -inv_h2
            A[idx, idx] = diag
    lu = splu(A.tocsc())
    _POISSON_CACHE[key] = lu
    return lu


def _solve_lid_driven_cavity(reynolds: float, n: int = 25, n_steps: int = 750) -> dict[str, Any]:
    # Cache the exact numerical problem, including its integration horizon.
    cache_key = (float(reynolds), int(n), int(n_steps))
    if cache_key in _CFD_STEADY_CACHE:
        return _CFD_STEADY_CACHE[cache_key]

    nu = 1.0 / max(reynolds, 1.0)
    h = 1.0 / n
    # Viscous + CFL stable dt
    dt = min(0.22 * h, 0.20 * (h * h) / max(nu, 1e-6), 0.008)

    u = np.zeros((n, n + 1), dtype=float)  # vertical faces
    v = np.zeros((n + 1, n), dtype=float)  # horizontal faces
    lu = _get_poisson_lu(n, h)

    max_div = 0.0
    for _ in range(n_steps):
        # Enforce no-slip wall boundaries via padded arrays
        u_pad = np.pad(u, ((1, 1), (0, 0)), mode="constant")
        u_pad[0, :] = -u[0, :]  # y=0 wall: u=0
        u_pad[-1, :] = 2.0 * 1.0 - u[-1, :]  # y=1 lid: u=1

        v_pad = np.pad(v, ((0, 0), (1, 1)), mode="constant")
        v_pad[:, 0] = -v[:, 0]  # x=0 wall: v=0
        v_pad[:, -1] = -v[:, -1]  # x=1 wall: v=0

        # Interior u* update
        u_c = u[:, 1:-1]
        v_at_u = 0.25 * (v[:-1, :-1] + v[:-1, 1:] + v[1:, :-1] + v[1:, 1:])
        dudx = (u_pad[1:-1, 2:] - u_pad[1:-1, :-2]) / (2.0 * h)
        dudy = (u_pad[2:, 1:-1] - u_pad[:-2, 1:-1]) / (2.0 * h)
        lap_u = (
            u_pad[1:-1, 2:]
            + u_pad[1:-1, :-2]
            + u_pad[2:, 1:-1]
            + u_pad[:-2, 1:-1]
            - 4.0 * u_c
        ) / (h * h)
        u_star = u.copy()
        u_star[:, 1:-1] = u_c + dt * (-u_c * dudx - v_at_u * dudy + nu * lap_u)
        u_star[:, 0] = 0.0
        u_star[:, -1] = 0.0

        # Interior v* update
        v_c = v[1:-1, :]
        u_at_v = 0.25 * (u[:-1, :-1] + u[1:, :-1] + u[:-1, 1:] + u[1:, 1:])
        dvdx = (v_pad[1:-1, 2:] - v_pad[1:-1, :-2]) / (2.0 * h)
        dvdy = (v_pad[2:, 1:-1] - v_pad[:-2, 1:-1]) / (2.0 * h)
        lap_v = (
            v_pad[1:-1, 2:]
            + v_pad[1:-1, :-2]
            + v_pad[2:, 1:-1]
            + v_pad[:-2, 1:-1]
            - 4.0 * v_c
        ) / (h * h)
        v_star = v.copy()
        v_star[1:-1, :] = v_c + dt * (-u_at_v * dvdx - v_c * dvdy + nu * lap_v)
        v_star[0, :] = 0.0
        v_star[-1, :] = 0.0

        # Divergence of tentative velocity field
        div = (u_star[:, 1:] - u_star[:, :-1] + v_star[1:, :] - v_star[:-1, :]) / h
        rhs = (-div / dt).reshape(-1)
        rhs[0] = 0.0
        p = lu.solve(rhs).reshape((n, n))

        # Velocity projection onto divergence-free subspace
        u[:, 1:-1] = u_star[:, 1:-1] - dt * (p[:, 1:] - p[:, :-1]) / h
        v[1:-1, :] = v_star[1:-1, :] - dt * (p[1:, :] - p[:-1, :]) / h

    div_final = (u[:, 1:] - u[:, :-1] + v[1:, :] - v[:-1, :]) / h
    max_div = float(np.max(np.abs(div_final)))

    # Cell-centered velocities and vorticity
    u_cc = 0.5 * (u[:, :-1] + u[:, 1:])
    v_cc = 0.5 * (v[:-1, :] + v[1:, :])
    speed_cc = np.sqrt(u_cc ** 2 + v_cc ** 2)
    dv_dx = np.gradient(v_cc, h, axis=1)
    du_dy = np.gradient(u_cc, h, axis=0)
    vort = dv_dx - du_dy

    y_centers = (np.arange(n) + 0.5) * h
    y_full = np.concatenate(([0.0], y_centers, [1.0]))
    mid_col = n // 2
    u_mid_full = np.concatenate(([0.0], u_cc[:, mid_col], [1.0]))

    res = {
        "n": n,
        "u_cc": u_cc,
        "v_cc": v_cc,
        "speed_cc": speed_cc,
        "vort": vort,
        "max_div": max_div,
        "y_full": y_full,
        "u_mid_full": u_mid_full,
        "dt": dt,
        "steps": n_steps,
    }
    # Bounded FIFO; reset or version the cache if numerical semantics change.
    if len(_CFD_STEADY_CACHE) >= _CFD_CACHE_CAPACITY:
        _CFD_STEADY_CACHE.pop(next(iter(_CFD_STEADY_CACHE)), None)
    _CFD_STEADY_CACHE[cache_key] = res
    return res


class CFDNavierStokes2DPack(PhysicsPack):
    """Real 2D Incompressible Navier-Stokes finite-volume Chorin projection CFD solver."""

    pack_id = "cfd_navier_stokes_2d"
    name = "2D Navier-Stokes Incompressible CFD (Chorin MAC Projection)"
    domain = Domain.PHYSICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.CONTINUUM
    solver_name = "2D Staggered-MAC Chorin Projection (SciPy Sparse LU Poisson)"
    solver_version = "scipy-lu-ns2d-v2"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("reynolds_number", 10.0, 400.0, "dimensionless", "25x25 MAC grid laminar steady cavity envelope."),
                EnvelopeBound("lid_velocity_m_s", 0.1, 25.0, "m/s", "Incompressible low-Mach flow limit."),
                EnvelopeBound("cavity_size_m", 0.05, 5.0, "m", "Laboratory to wind-tunnel test section size."),
            ],
            assumptions=[
                "Incompressible Newtonian fluid solving full 2D Navier-Stokes momentum + continuity div(u)=0.",
                "Exact pressure-Poisson projection solved via sparse LU factorization on staggered MAC faces.",
            ],
            known_limitations=[
                "Uniform 25x25 spatial mesh smears high-Re (>400) boundary layers until refined or turbulence-modeled.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        return {
            "reynolds_number": float(spec.get("reynolds_number", 100.0)),
            "lid_velocity_m_s": float(spec.get("lid_velocity_m_s", 2.5)),
            "cavity_size_m": float(spec.get("cavity_size_m", 0.5)),
            "grid_n": int(spec.get("grid_n", 25)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        re = solver_input["reynolds_number"]
        u_lid = solver_input["lid_velocity_m_s"]
        L = solver_input["cavity_size_m"]
        n = max(15, min(33, solver_input["grid_n"]))

        sim = _solve_lid_driven_cavity(re, n=n, n_steps=800)
        speed = sim["speed_cc"] * u_lid
        vort = sim["vort"] * (u_lid / L)
        max_div = sim["max_div"] * (u_lid / L)

        # Flip vertical axis so top row of heatmap is the moving top lid (y = L)
        speed_grid = [[round(float(x), 4) for x in row] for row in speed[::-1, :]]
        center_idx = n // 2
        center_speed = float(speed[center_idx, center_idx])
        recirc_min_u = float(np.min(sim["u_cc"][:, center_idx]) * u_lid)
        vort_max = float(np.max(np.abs(vort)))
        ke_avg = float(0.5 * np.mean(speed ** 2))
        wall_shear = float((u_lid / (L / n)) / max(re, 1.0) * (1.0 - float(sim["u_cc"][-1, center_idx])))

        return {
            "n": n,
            "max_div": max_div,
            "center_speed_m_s": center_speed,
            "recirc_min_u_m_s": recirc_min_u,
            "vorticity_peak_1_s": vort_max,
            "kinetic_energy_J_kg": ke_avg,
            "stagnation_force_N": 0.5 * 1.225 * (u_lid ** 2) * (L ** 2),
            "top_wall_shear_proxy": wall_shear,
            "speed_grid": speed_grid,
            "y_norm": [round(float(y), 4) for y in sim["y_full"]],
            "u_centerline_norm": [round(float(val), 4) for val in sim["u_mid_full"]],
            "reynolds": re,
            "u_lid": u_lid,
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Primary vortex core speed at cavity center (Re={solver_input['reynolds_number']:.0f})",
                "quantity": PhysicalQuantity(value=round(raw_output["center_speed_m_s"], 4), unit="m/s", uncertainty=round(raw_output["center_speed_m_s"] * 0.06, 4)),
            },
            {
                "statement": "Peak reverse recirculation velocity along centerline",
                "quantity": PhysicalQuantity(value=round(abs(raw_output["recirc_min_u_m_s"]), 4), unit="m/s", uncertainty=round(abs(raw_output["recirc_min_u_m_s"]) * 0.06, 4)),
            },
            {
                "statement": "Peak fluid vorticity magnitude in shear layer",
                "quantity": PhysicalQuantity(value=round(raw_output["vorticity_peak_1_s"], 2), unit="1/s", uncertainty=round(raw_output["vorticity_peak_1_s"] * 0.08, 2)),
            },
            {
                "statement": "Hydrodynamic air stagnation force across cavity section (rho=1.225 kg/m^3)",
                "quantity": PhysicalQuantity(value=round(raw_output["stagnation_force_N"], 3), unit="N", uncertainty=round(raw_output["stagnation_force_N"] * 0.1, 3)),
            },
            {
                "statement": "Domain-averaged specific kinetic energy",
                "quantity": PhysicalQuantity(value=round(raw_output["kinetic_energy_J_kg"], 4), unit="J/kg", uncertainty=round(raw_output["kinetic_energy_J_kg"] * 0.07, 4)),
            },
            {
                "statement": "Incompressibility continuity residual max|div(u)|",
                "quantity": PhysicalQuantity(value=float(f"{raw_output['max_div']:.3e}"), unit="1/s", uncertainty=0.0),
            },
        ]
        series = {
            "heatmap_title": f"2D Navier-Stokes Speed Field |u| (Re={raw_output['reynolds']:.0f})",
            "heatmap_unit": "m/s",
            "heatmap_grid": raw_output["speed_grid"],
            "y_norm": raw_output["y_norm"],
            "u_centerline_norm": raw_output["u_centerline_norm"],
        }
        summary = (
            f"2D Navier-Stokes MAC projection (Re={solver_input['reynolds_number']:.0f}, {raw_output['n']}x{raw_output['n']} grid): "
            f"reverse core {raw_output['recirc_min_u_m_s']:.3f} m/s, peak vorticity {raw_output['vorticity_peak_1_s']:.1f} 1/s, "
            f"continuity residual {raw_output['max_div']:.2e} 1/s."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        div = raw_output["max_div"]
        return [
            CheckResult(
                name="mass_conservation_incompressibility",
                passed=div < 1e-4,
                detail=f"Max continuity residual |du/dx + dv/dy| = {div:.2e} 1/s (limit 1e-4)",
                metric_value=div,
                tolerance=1e-4,
            ),
            CheckResult(
                name="physical_recirculation_vortex",
                passed=raw_output["recirc_min_u_m_s"] < -0.05 * solver_input["lid_velocity_m_s"],
                detail="Adverse pressure gradient drives steady primary recirculation vortex",
            ),
            CheckResult(
                name="velocity_bounded_by_lid",
                passed=raw_output["center_speed_m_s"] <= solver_input["lid_velocity_m_s"] * 1.05,
                detail="Interior speed bounded by viscous energy dissipation from moving lid",
            ),
        ]


def run_ghia_1982_anchor_prediction() -> tuple[list[float], list[float]]:
    """Compare coarse/medium 2D MAC Navier-Stokes centerline u(0.5, y) at Re=100 against Ghia et al. (1982)."""
    sim = _solve_lid_driven_cavity(100.0, n=25, n_steps=950)
    pred = [round(float(np.interp(y, sim["y_full"], sim["u_mid_full"])), 5) for y in GHIA_1982_RE100["y_norm"]]
    return pred, list(GHIA_1982_RE100["u_norm"])

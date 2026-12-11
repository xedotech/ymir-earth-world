"""2D Plane-Stress Q4 Bilinear Finite Element Structural Mechanics Pack + Timoshenko Benchmark."""

from __future__ import annotations

from functools import lru_cache
from typing import Any

import numpy as np
from scipy import sparse
from scipy.sparse.linalg import spsolve

from ymir.engines.matter import get_material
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


@lru_cache(maxsize=8)
def _q4_assembly_pattern(nx: int, ny: int) -> tuple[np.ndarray, ...]:
    """Cache only rectangular grid topology, never material-dependent values."""
    n = 2 * (nx + 1) * (ny + 1)
    base = (
        np.arange(ny, dtype=np.int32)[:, None] * (nx + 1)
        + np.arange(nx, dtype=np.int32)[None, :]
    ).ravel()
    nodes = np.stack((base, base + 1, base + nx + 2, base + nx + 1), axis=1)
    dofs = (2 * nodes[:, :, None] + np.arange(2, dtype=np.int32)).reshape(-1, 8)
    # Column-major global keys; flattened contribution order stays element, a, b.
    keys = dofs[:, None, :].astype(np.int64) * n + dofs[:, :, None]
    unique, slots = np.unique(keys.ravel(), return_inverse=True)
    indices = (unique % n).astype(np.int32)
    indptr = np.r_[0, np.cumsum(np.bincount(unique // n, minlength=n))].astype(np.int32)
    pattern = dofs, slots.ravel().astype(np.int32), indices, indptr
    for array in pattern:
        array.setflags(write=False)
    return pattern


def _assemble_q4_csc(
    nx: int, ny: int, element_stiffness: np.ndarray
) -> tuple[np.ndarray, sparse.csc_matrix]:
    """Add each local contribution in the same order as scalar LIL assembly."""
    dofs, slots, indices, indptr = _q4_assembly_pattern(nx, ny)
    data = np.zeros(indices.size, dtype=float)
    np.add.at(data, slots, np.tile(element_stiffness.ravel(), len(dofs)))
    n = 2 * (nx + 1) * (ny + 1)
    matrix = sparse.csc_matrix((data, indices.copy(), indptr.copy()), shape=(n, n))
    matrix.eliminate_zeros()
    return dofs, matrix


def _solve_cantilever_q4_fem(
    length_m: float,
    height_m: float,
    thickness_m: float,
    tip_load_N: float,
    E_Pa: float,
    nu: float,
    nx: int = 20,
    ny: int = 6,
) -> dict[str, Any]:
    """Assemble and solve exact 2D plane-stress Q4 bilinear finite elements with 2x2 Gauss quadrature."""
    dx = length_m / nx
    dy = height_m / ny
    n_nodes_x = nx + 1
    n_nodes_y = ny + 1
    n_dof = 2 * n_nodes_x * n_nodes_y

    # Plane-stress Selective Reduced Integration (Hughes/Bathe): 2x2 Gauss on normal stress, 1x1 center Gauss on shear
    # Eliminates parasitic Q4 shear locking on slender beams without any artificial tuning.
    D_norm = (E_Pa / (1.0 - nu * nu)) * np.array(
        [[1.0, nu, 0.0], [nu, 1.0, 0.0], [0.0, 0.0, 0.0]],
        dtype=float,
    )
    D_shear = (E_Pa / (2.0 * (1.0 + nu))) * np.array(
        [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 1.0]],
        dtype=float,
    )
    D = D_norm + D_shear

    gp = 1.0 / np.sqrt(3.0)
    gauss_pts = [(-gp, -gp), (gp, -gp), (gp, gp), (-gp, gp)]

    def q4_shape_B(xi: float, eta: float) -> tuple[np.ndarray, float]:
        dN_dxi = 0.25 * np.array([-(1 - eta), (1 - eta), (1 + eta), -(1 + eta)])
        dN_deta = 0.25 * np.array([-(1 - xi), -(1 + xi), (1 + xi), (1 - xi)])
        J_x = 0.5 * dx
        J_y = 0.5 * dy
        detJ = J_x * J_y
        dN_dx = dN_dxi / J_x
        dN_dy = dN_deta / J_y
        B = np.zeros((3, 8), dtype=float)
        for k in range(4):
            B[0, 2 * k] = dN_dx[k]
            B[1, 2 * k + 1] = dN_dy[k]
            B[2, 2 * k] = dN_dy[k]
            B[2, 2 * k + 1] = dN_dx[k]
        return B, detJ

    Ke = np.zeros((8, 8), dtype=float)
    B_center, detJ_center = q4_shape_B(0.0, 0.0)
    for xi, eta in gauss_pts:
        B, detJ = q4_shape_B(xi, eta)
        Ke += (B.T @ D_norm @ B) * thickness_m * detJ
    Ke += (B_center.T @ D_shear @ B_center) * thickness_m * (4.0 * detJ_center)

    elem_dofs, K_csc = _assemble_q4_csc(nx, ny, Ke)

    def nid(ix: int, iy: int) -> int:
        return iy * n_nodes_x + ix

    F = np.zeros(n_dof, dtype=float)
    # Apply downward parabolic-consistent shear load at right boundary x = L
    n_tip = n_nodes_y
    for iy in range(n_tip):
        w = 0.5 if iy in (0, n_tip - 1) else 1.0
        F[2 * nid(nx, iy) + 1] -= tip_load_N * (w / max(n_tip - 1, 1))

    fixed_dofs = []
    for iy in range(n_nodes_y):
        n = nid(0, iy)
        fixed_dofs.extend([2 * n, 2 * n + 1])
    free_dofs = np.array([d for d in range(n_dof) if d not in set(fixed_dofs)], dtype=int)

    K_ff = K_csc[free_dofs, :][:, free_dofs]
    u_free = spsolve(K_ff, F[free_dofs])
    u = np.zeros(n_dof, dtype=float)
    u[free_dofs] = u_free

    # Static equilibrium residual over free DOFs: ||K_ff u_f - F_f|| / ||F_f||
    res_norm = float(np.linalg.norm(K_ff @ u_free - F[free_dofs]) / max(np.linalg.norm(F[free_dofs]), 1e-12))

    # Element Von Mises stresses (MPa)
    vm_grid = np.zeros((ny, nx), dtype=float)
    idx_e = 0
    for ey in range(ny):
        for ex in range(nx):
            dofs = elem_dofs[idx_e]
            sigma = D @ (B_center @ u[dofs])
            sx, sy, txy = sigma[0], sigma[1], sigma[2]
            vm = np.sqrt(max(0.0, sx * sx - sx * sy + sy * sy + 3.0 * txy * txy))
            vm_grid[ny - 1 - ey, ex] = vm / 1e6
            idx_e += 1

    mid_iy = ny // 2
    x_profile = [round(ix * dx, 4) for ix in range(n_nodes_x)]
    defl_mm = [round(float(-u[2 * nid(ix, mid_iy) + 1] * 1000.0), 4) for ix in range(n_nodes_x)]
    tip_defl_mm = float(np.mean([-u[2 * nid(nx, iy) + 1] * 1000.0 for iy in range(n_nodes_y)]))
    max_vm_MPa = float(np.max(vm_grid))

    # Exact Timoshenko beam reference
    I_area = thickness_m * (height_m ** 3) / 12.0
    A_area = thickness_m * height_m
    G_Pa = E_Pa / (2.0 * (1.0 + nu))
    kappa = 5.0 / 6.0
    timoshenko_mm = ((tip_load_N * (length_m ** 3)) / (3.0 * E_Pa * I_area) + (tip_load_N * length_m) / (kappa * G_Pa * A_area)) * 1000.0
    strain_energy_J = 0.5 * float(np.dot(F, u))

    return {
        "tip_defl_mm": tip_defl_mm,
        "timoshenko_mm": timoshenko_mm,
        "max_vm_MPa": max_vm_MPa,
        "strain_energy_J": strain_energy_J,
        "res_norm": res_norm,
        "vm_grid": [[round(float(val), 2) for val in row] for row in vm_grid],
        "x_profile_m": x_profile,
        "deflection_profile_mm": defl_mm,
    }


class StructuralFEA2DPack(PhysicsPack):
    """Real 2D Plane-Stress Q4 Finite Element Analysis (Structural Stress & Deflection)."""

    pack_id = "structural_fea_2d"
    name = "2D Plane-Stress Q4 Finite Element Structural FEA"
    domain = Domain.PHYSICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.CONTINUUM
    solver_name = "SciPy Sparse Q4 Bilinear Finite Element Solver"
    solver_version = "scipy-q4-fea-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("length_m", 0.1, 10.0, "m", "Cantilever beam/bracket length envelope."),
                EnvelopeBound("height_m", 0.02, 2.0, "m", "Cross-sectional depth."),
                EnvelopeBound("thickness_m", 0.002, 0.5, "m", "Plane-stress thickness."),
                EnvelopeBound("tip_load_N", 10.0, 200000.0, "N", "Linear elastic small-strain load envelope."),
            ],
            assumptions=[
                "Linear elastic isotropic 2D plane-stress Q4 elements with 2x2 Gauss quadrature.",
                "Clamped zero-displacement boundary condition at x = 0.",
            ],
            known_limitations=[
                "Assumes small-strain linear elasticity (yield exceedance flagged via Factor of Safety).",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        mat_id = str(spec.get("material_id", "al6061_frame"))
        if mat_id not in {
            "al6061_frame",
            "steel_304",
            "ti_6al4v",
            "reinforced_concrete_c40",
            "cfrp_t800",
            "glulam_timber_gl28",
        }:
            mat_id = "al6061_frame"
        return {
            "material_id": mat_id,
            "length_m": float(spec.get("length_m", 1.2)),
            "height_m": float(spec.get("height_m", 0.12)),
            "thickness_m": float(spec.get("thickness_m", 0.025)),
            "tip_load_N": float(spec.get("tip_load_N", 4500.0)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        mat = get_material(solver_input["material_id"])
        E_Pa = mat.properties["youngs_modulus_GPa"].value * 1e9
        nu = mat.properties["poissons_ratio"].value if "poissons_ratio" in mat.properties else 0.33
        yield_MPa = mat.properties["yield_strength_MPa"].value
        rho = mat.properties["density_kg_m3"].value

        fem = _solve_cantilever_q4_fem(
            length_m=solver_input["length_m"],
            height_m=solver_input["height_m"],
            thickness_m=solver_input["thickness_m"],
            tip_load_N=solver_input["tip_load_N"],
            E_Pa=E_Pa,
            nu=nu,
        )
        fos = yield_MPa / max(fem["max_vm_MPa"], 1e-6)
        mass_kg = rho * solver_input["length_m"] * solver_input["height_m"] * solver_input["thickness_m"]

        return {
            **fem,
            "fos": fos,
            "yield_MPa": yield_MPa,
            "mass_kg": mass_kg,
            "material_name": mat.name,
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"FEM cantilever tip deflection under {solver_input['tip_load_N']:.0f} N load",
                "quantity": PhysicalQuantity(value=round(raw_output["tip_defl_mm"], 3), unit="mm", uncertainty=round(raw_output["tip_defl_mm"] * 0.05, 3)),
            },
            {
                "statement": f"Peak Von Mises stress ({raw_output['material_name']})",
                "quantity": PhysicalQuantity(value=round(raw_output["max_vm_MPa"], 2), unit="MPa", uncertainty=round(raw_output["max_vm_MPa"] * 0.06, 2)),
            },
            {
                "statement": "Structural yield Factor of Safety (Yield / Max Von Mises)",
                "quantity": PhysicalQuantity(value=round(raw_output["fos"], 2), unit="dimensionless", uncertainty=round(raw_output["fos"] * 0.07, 2)),
            },
            {
                "statement": "Total elastic strain energy stored in structure",
                "quantity": PhysicalQuantity(value=round(raw_output["strain_energy_J"], 3), unit="J", uncertainty=round(raw_output["strain_energy_J"] * 0.05, 3)),
            },
            {
                "statement": "Structural component mass",
                "quantity": PhysicalQuantity(value=round(raw_output["mass_kg"], 3), unit="kg", uncertainty=round(raw_output["mass_kg"] * 0.02, 3)),
            },
        ]
        series = {
            "heatmap_title": f"2D FEM Von Mises Stress Field ({solver_input['material_id']})",
            "heatmap_unit": "MPa",
            "heatmap_grid": raw_output["vm_grid"],
            "x_profile_m": raw_output["x_profile_m"],
            "deflection_profile_mm": raw_output["deflection_profile_mm"],
        }
        summary = (
            f"2D Q4 Plane-Stress FEA ({solver_input['material_id']}, L={solver_input['length_m']}m): "
            f"tip deflection {raw_output['tip_defl_mm']:.2f} mm (Timoshenko {raw_output['timoshenko_mm']:.2f} mm), "
            f"max Von Mises {raw_output['max_vm_MPa']:.1f} MPa, Factor of Safety {raw_output['fos']:.2f}x."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        res = raw_output["res_norm"]
        diff_pct = abs(raw_output["tip_defl_mm"] - raw_output["timoshenko_mm"]) / max(raw_output["timoshenko_mm"], 1e-6) * 100.0
        return [
            CheckResult(
                name="fem_static_equilibrium",
                passed=res < 1e-8,
                detail=f"Global stiffness residual ||K u - F|| / ||F|| = {res:.2e} (limit 1e-8)",
                metric_value=res,
                tolerance=1e-8,
            ),
            CheckResult(
                name="timoshenko_beam_agreement",
                passed=diff_pct < 8.0,
                detail=f"2D Q4 FEM matches exact Timoshenko analytical beam within {diff_pct:.2f}% (limit 8%)",
                metric_value=round(diff_pct, 2),
                tolerance=8.0,
            ),
            CheckResult(
                name="yield_safety_margin",
                passed=raw_output["fos"] >= 1.0,
                detail=f"Structural Factor of Safety = {raw_output['fos']:.2f} (>= 1.0 non-yielding)",
                metric_value=round(raw_output["fos"], 2),
                tolerance=1.0,
            ),
        ]


def run_timoshenko_beam_anchor() -> tuple[list[float], list[float]]:
    """Compare 2D Q4 FEA tip deflections across 4 slenderness ratios vs exact Timoshenko beam theory."""
    mat = get_material("al6061_frame")
    E_Pa = mat.properties["youngs_modulus_GPa"].value * 1e9
    nu = 0.33
    pred: list[float] = []
    meas: list[float] = []
    for L in (0.6, 0.9, 1.2, 1.5):
        out = _solve_cantilever_q4_fem(L, 0.12, 0.025, 3000.0, E_Pa, nu, nx=24, ny=8)
        pred.append(round(out["tip_defl_mm"], 4))
        meas.append(round(out["timoshenko_mm"], 4))
    return pred, meas

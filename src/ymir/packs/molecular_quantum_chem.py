"""Ab-Initio Molecular Quantum Chemistry Pack — Exact Gaussian STO-3G Restricted Hartree-Fock (RHF-SCF)."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.linalg import eigh
from scipy.special import erf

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

# Hehre, Stewart & Pople (1969) STO-3G exponents & contraction coefficients (zeta = 1.0)
_STO3G_EXPS = np.array([0.109818, 0.405771, 2.22766], dtype=float)
_STO3G_COEFS = np.array([0.444635, 0.535328, 0.154329], dtype=float)
HARTREE_TO_EV = 27.211386245988

# Szabo & Ostlund "Modern Quantum Chemistry" Table 3.10 / Ch 3.5 exact benchmark values
SZABO_OSTLUND_ANCHOR = {
    "source": "Szabo & Ostlund, Modern Quantum Chemistry (STO-3G RHF exact benchmarks for H2 & HeH+)",
    "systems": [
        {"molecule": "H2", "bond_length_bohr": 1.40},
        {"molecule": "HeH+", "bond_length_bohr": 1.4632},
    ],
    "exact_energies_Ha": [-1.1167, -2.8606],
}


def _boys0(t: float) -> float:
    if t < 1e-8:
        return 1.0 - t / 3.0 + (t * t) / 10.0
    return 0.5 * math.sqrt(math.pi / t) * float(erf(math.sqrt(t)))


def _solve_diatomic_sto3g_rhf(molecule: str, bond_length_bohr: float) -> dict[str, Any]:
    configs: dict[str, tuple[float, float, float, float, float]] = {
        # Z_A, Z_B, zeta_A, zeta_B, n_elec
        "H2": (1.0, 1.0, 1.24, 1.24, 2.0),
        "HeH+": (2.0, 1.0, 2.0925, 1.24, 2.0),
        "LiH_model": (3.0, 1.0, 2.69, 1.20, 2.0),  # valence 2-electron effective core benchmark
    }
    ZA, ZB, zetaA, zetaB, n_elec = configs.get(molecule, configs["H2"])

    RA = np.array([0.0, 0.0, 0.0], dtype=float)
    RB = np.array([bond_length_bohr, 0.0, 0.0], dtype=float)
    coords = [RA, RB]
    zetas = [zetaA, zetaB]
    Zs = [ZA, ZB]

    alphas = [_STO3G_EXPS * (z ** 2) for z in zetas]
    # Normalization constant for each primitive Gaussian s-orbital: (2*a/pi)**(3/4)
    norms = [((2.0 * a / math.pi) ** 0.75) for a in alphas]
    coefs = [_STO3G_COEFS * n for n in norms]

    S = np.zeros((2, 2), dtype=float)
    T = np.zeros((2, 2), dtype=float)
    V = np.zeros((2, 2), dtype=float)
    eri = np.zeros((2, 2, 2, 2), dtype=float)

    for i in range(2):
        for j in range(2):
            R_AB2 = float(np.sum((coords[i] - coords[j]) ** 2))
            for pi in range(3):
                for pj in range(3):
                    a = alphas[i][pi]
                    b = alphas[j][pj]
                    p = a + b
                    mu = a * b / p
                    c_ij = coefs[i][pi] * coefs[j][pj]
                    s_prim = ((math.pi / p) ** 1.5) * math.exp(-mu * R_AB2)
                    t_prim = mu * (3.0 - 2.0 * mu * R_AB2) * s_prim
                    S[i, j] += c_ij * s_prim
                    T[i, j] += c_ij * t_prim

                    RP = (a * coords[i] + b * coords[j]) / p
                    v_prim = 0.0
                    for k_nuc in range(2):
                        R_PC2 = float(np.sum((RP - coords[k_nuc]) ** 2))
                        v_prim += -Zs[k_nuc] * (2.0 * math.pi / p) * math.exp(-mu * R_AB2) * _boys0(p * R_PC2)
                    V[i, j] += c_ij * v_prim

    for i in range(2):
        for j in range(2):
            R_AB2 = float(np.sum((coords[i] - coords[j]) ** 2))
            for k in range(2):
                for l_idx in range(2):
                    R_CD2 = float(np.sum((coords[k] - coords[l_idx]) ** 2))
                    val = 0.0
                    for pi in range(3):
                        a = alphas[i][pi]
                        for pj in range(3):
                            b = alphas[j][pj]
                            p = a + b
                            mu_ab = a * b / p
                            RP = (a * coords[i] + b * coords[j]) / p
                            c_ab = coefs[i][pi] * coefs[j][pj]
                            for pk in range(3):
                                c_g = alphas[k][pk]
                                for pl in range(3):
                                    d = alphas[l_idx][pl]
                                    q = c_g + d
                                    mu_cd = c_g * d / q
                                    RQ = (c_g * coords[k] + d * coords[l_idx]) / q
                                    R_PQ2 = float(np.sum((RP - RQ) ** 2))
                                    pref = 2.0 * (math.pi ** 2.5) / (p * q * math.sqrt(p + q))
                                    val += (
                                        c_ab
                                        * coefs[k][pk]
                                        * coefs[l_idx][pl]
                                        * pref
                                        * math.exp(-mu_ab * R_AB2 - mu_cd * R_CD2)
                                        * _boys0((p * q / (p + q)) * R_PQ2)
                                    )
                    eri[i, j, k, l_idx] = val

    H_core = T + V
    # Symmetric orthogonalization S^(-1/2)
    s_vals, s_vecs = eigh(S)
    X = s_vecs @ np.diag(1.0 / np.sqrt(np.maximum(s_vals, 1e-12))) @ s_vecs.T

    P = np.zeros((2, 2), dtype=float)
    E_elec = 0.0
    eps = np.zeros(2, dtype=float)
    C = np.eye(2)
    scf_iters = 0
    for it in range(1, 60):
        G = np.zeros((2, 2), dtype=float)
        for u in range(2):
            for v in range(2):
                for lam in range(2):
                    for sig in range(2):
                        G[u, v] += P[lam, sig] * (eri[u, v, sig, lam] - 0.5 * eri[u, lam, sig, v])
        F = H_core + G
        F_prime = X.T @ F @ X
        eps, C_prime = eigh(F_prime)
        C = X @ C_prime
        C_occ = C[:, :1]
        P_new = 2.0 * (C_occ @ C_occ.T)
        E_new = 0.5 * float(np.sum(P_new * (H_core + F)))
        scf_iters = it
        if it > 1 and abs(E_new - E_elec) < 1e-10 and np.max(np.abs(P_new - P)) < 1e-9:
            P = P_new
            E_elec = E_new
            break
        P = P_new
        E_elec = E_new

    E_nuc = (ZA * ZB) / max(bond_length_bohr, 1e-6)
    E_tot = E_elec + E_nuc
    elec_count = float(np.trace(P @ S))
    homo_lumo_eV = float((eps[1] - eps[0]) * HARTREE_TO_EV)
    mulliken_q = Zs - np.diag(P @ S)

    # Compute 2D electron density rho(x, y) slice around molecule for visualization
    nx_g, ny_g = 24, 18
    x_min, x_max = -1.6, bond_length_bohr + 1.6
    y_max = 1.8
    xs = np.linspace(x_min, x_max, nx_g)
    ys = np.linspace(-y_max, y_max, ny_g)
    density_grid = np.zeros((ny_g, nx_g), dtype=float)
    for iy, yv in enumerate(ys):
        for ix, xv in enumerate(xs):
            pt = np.array([xv, yv, 0.0])
            phi = np.zeros(2, dtype=float)
            for a_idx in range(2):
                r2 = float(np.sum((pt - coords[a_idx]) ** 2))
                phi[a_idx] = float(np.sum(coefs[a_idx] * np.exp(-alphas[a_idx] * r2)))
            psi0 = C[0, 0] * phi[0] + C[1, 0] * phi[1]
            density_grid[ny_g - 1 - iy, ix] = 2.0 * (psi0 ** 2)

    return {
        "E_tot_Ha": E_tot,
        "E_elec_Ha": E_elec,
        "E_nuc_Ha": E_nuc,
        "homo_eV": float(eps[0] * HARTREE_TO_EV),
        "lumo_eV": float(eps[1] * HARTREE_TO_EV),
        "homo_lumo_gap_eV": homo_lumo_eV,
        "electron_trace_err": abs(elec_count - n_elec),
        "mulliken_q_A": float(mulliken_q[0]),
        "mulliken_q_B": float(mulliken_q[1]),
        "scf_iters": scf_iters,
        "density_grid": [[round(float(d), 4) for d in row] for row in density_grid],
    }


class MolecularQuantumChemPack(PhysicsPack):
    """Real Ab-Initio Gaussian STO-3G Restricted Hartree-Fock Quantum Chemistry Solver."""

    pack_id = "molecular_quantum_chem"
    name = "Ab-Initio Molecular Quantum Chemistry (STO-3G RHF-SCF)"
    domain = Domain.CHEMISTRY
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.QUANTUM
    solver_name = "Ab-Initio Gaussian STO-3G Roothaan-Hall SCF Solver"
    solver_version = "ymir-hf-sto3g-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("bond_length_bohr", 0.6, 4.5, "bohr", "Closed-shell RHF validity before dissociation multireference."),
            ],
            assumptions=[
                "Minimal contracted Gaussian STO-3G basis solving analytical 1e/2e Coulomb and exchange integrals.",
                "Restricted Hartree-Fock self-consistent field converged to |dE| < 1e-10 Hartree.",
            ],
            known_limitations=[
                "Minimal basis & single-determinant RHF neglect dynamic electron correlation (~1-2% binding shift vs CCSD(T)).",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        mol = str(spec.get("molecule", "H2"))
        if mol not in {"H2", "HeH+", "LiH_model"}:
            mol = "H2"
        default_r = 1.40 if mol == "H2" else (1.4632 if mol == "HeH+" else 2.2)
        return {
            "molecule": mol,
            "bond_length_bohr": float(spec.get("bond_length_bohr", default_r)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        mol = solver_input["molecule"]
        r_bohr = solver_input["bond_length_bohr"]
        res = _solve_diatomic_sto3g_rhf(mol, r_bohr)

        # Potential Energy Surface scan around equilibrium bond length
        r_scan = np.linspace(0.7, 3.6, 15)
        pes_energies = [round(_solve_diatomic_sto3g_rhf(mol, float(r))["E_tot_Ha"], 5) for r in r_scan]
        min_idx = int(np.argmin(pes_energies))
        eq_r_bohr = float(r_scan[min_idx])
        dissoc_eV = max(0.0, (pes_energies[-1] - res["E_tot_Ha"]) * HARTREE_TO_EV)

        return {
            **res,
            "r_scan_bohr": [round(float(x), 3) for x in r_scan],
            "pes_Ha": pes_energies,
            "eq_bond_bohr": eq_r_bohr,
            "binding_eV": dissoc_eV,
        }

    def parse(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Ab-initio RHF ground-state total energy ({solver_input['molecule']} at R={solver_input['bond_length_bohr']:.2f} bohr)",
                "quantity": PhysicalQuantity(value=round(raw_output["E_tot_Ha"], 5), unit="hartree", uncertainty=0.02),
            },
            {
                "statement": "Molecular HOMO-LUMO electronic orbital energy gap",
                "quantity": PhysicalQuantity(value=round(raw_output["homo_lumo_gap_eV"], 3), unit="eV", uncertainty=0.6),
            },
            {
                "statement": "Approximate SCF dissociation binding energy vs stretched asymptote",
                "quantity": PhysicalQuantity(value=round(raw_output["binding_eV"], 3), unit="eV", uncertainty=0.35),
            },
            {
                "statement": "Equilibrium minimum-energy bond distance on STO-3G PES",
                "quantity": PhysicalQuantity(value=round(raw_output["eq_bond_bohr"], 3), unit="bohr", uncertainty=0.1),
            },
            {
                "statement": "Electron count normalization trace residual |Tr(PS) - N_e|",
                "quantity": PhysicalQuantity(value=float(f"{raw_output['electron_trace_err']:.2e}"), unit="dimensionless", uncertainty=0.0),
            },
        ]
        series = {
            "heatmap_title": f"Electron Density Slice |ψ_HOMO(x,y)|² ({solver_input['molecule']})",
            "heatmap_unit": "e/a0³",
            "heatmap_grid": raw_output["density_grid"],
            "r_scan_bohr": raw_output["r_scan_bohr"],
            "pes_Ha": raw_output["pes_Ha"],
        }
        summary = (
            f"Ab-Initio STO-3G RHF ({solver_input['molecule']} R={solver_input['bond_length_bohr']:.2f} bohr, {raw_output['scf_iters']} SCF iters): "
            f"E_tot={raw_output['E_tot_Ha']:.5f} Ha, HOMO-LUMO={raw_output['homo_lumo_gap_eV']:.2f} eV, "
            f"Mulliken charges ({raw_output['mulliken_q_A']:+.2f}, {raw_output['mulliken_q_B']:+.2f})."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        tr_err = raw_output["electron_trace_err"]
        return [
            CheckResult(
                name="electron_density_conservation",
                passed=tr_err < 1e-8,
                detail=f"|Tr(P S) - N_electrons| = {tr_err:.2e} (limit 1e-8)",
                metric_value=tr_err,
                tolerance=1e-8,
            ),
            CheckResult(
                name="positive_homo_lumo_gap",
                passed=raw_output["homo_lumo_gap_eV"] > 1.0,
                detail=f"Closed-shell orbital gap = {raw_output['homo_lumo_gap_eV']:.2f} eV (> 1.0 eV)",
            ),
            CheckResult(
                name="scf_variational_convergence",
                passed=raw_output["scf_iters"] < 55 and raw_output["E_tot_Ha"] < 0.0,
                detail=f"Roothaan-Hall SCF converged in {raw_output['scf_iters']} iterations",
            ),
        ]


def run_szabo_ostlund_hf_anchor() -> tuple[list[float], list[float]]:
    """Verify exact STO-3G RHF total energies for H2 & HeH+ against Szabo & Ostlund Table 3.10."""
    pred = [
        round(_solve_diatomic_sto3g_rhf("H2", 1.40)["E_tot_Ha"], 4),
        round(_solve_diatomic_sto3g_rhf("HeH+", 1.4632)["E_tot_Ha"], 4),
    ]
    return pred, list(SZABO_OSTLUND_ANCHOR["exact_energies_Ha"])

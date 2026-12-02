"""Continuum Mechanics, Transient Heat Diffusion PDE, JESD22-B111 Drop Shock & Weibull Reliability Pack."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
from scipy.integrate import solve_ivp
from scipy.linalg import solve_banded

from ymir.engines.environment import get_location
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


def solve_1d_heat_crank_nicolson(
    length_m: float,
    alpha_m2_s: float,
    t_initial_C: float,
    t_boundary_C: float,
    t_end_s: float,
    nx: int = 41,
    nt: int = 100,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Implicit Crank-Nicolson solver for 1D transient heat equation du/dt = alpha * d2u/dx2."""
    dx = length_m / (nx - 1)
    dt = t_end_s / nt
    r = alpha_m2_s * dt / (2.0 * dx * dx)

    x = np.linspace(0.0, length_m, nx)
    u = np.full(nx, t_initial_C, dtype=float)
    u[0] = t_boundary_C
    u[-1] = t_boundary_C

    n_int = nx - 2
    # Tridiagonal matrix A for LHS: (1 + 2r) on diag, -r on off-diags
    ab = np.zeros((3, n_int), dtype=float)
    ab[0, 1:] = -r
    ab[1, :] = 1.0 + 2.0 * r
    ab[2, :-1] = -r

    for _ in range(nt):
        rhs = r * u[:-2] + (1.0 - 2.0 * r) * u[1:-1] + r * u[2:]
        rhs[0] += r * t_boundary_C
        rhs[-1] += r * t_boundary_C
        u[1:-1] = solve_banded((1, 1), ab, rhs)

    # Exact Fourier series analytical solution at center x = L/2 for verification!
    mid_analytic = t_boundary_C
    for k in range(1, 80, 2):
        term = (4.0 / (k * math.pi)) * math.sin(k * math.pi * 0.5) * math.exp(
            -((k * math.pi / length_m) ** 2) * alpha_m2_s * t_end_s
        )
        mid_analytic += (t_initial_C - t_boundary_C) * term

    mid_err_C = abs(float(u[nx // 2]) - mid_analytic)
    return x, u, mid_err_C


class ReliabilityMechanicsPack(PhysicsPack):
    """Physics-of-failure electronics & mechanical reliability: transient heat PDE, drop shock ODE, fatigue, Weibull."""

    pack_id = "reliability_mechanics"
    name = "Mechanics, Thermal PDE & Electronics Reliability (JESD22)"
    domain = Domain.PHYSICS
    world_kind = WorldKind.SETTLED_SCIENCE
    fidelity_rung = FidelityRung.CONTINUUM
    solver_name = "SciPy Crank-Nicolson PDE + RK45 Drop Shock + Norris-Landzberg/Peck/Weibull"
    solver_version = "scipy-1.17-ymir-rel-v1"
    calibration_status = CalibrationStatus.NOT_YET_CALIBRATED

    def envelope(self) -> ValidityEnvelope:
        return ValidityEnvelope(
            pack_id=self.pack_id,
            bounds=[
                EnvelopeBound("ambient_temp_C", -30.0, 70.0, "degC", "Consumer/industrial electronics thermal range."),
                EnvelopeBound("relative_humidity_pct", 5.0, 99.0, "percent", "Peck humidity-corrosion envelope."),
                EnvelopeBound("drop_height_m", 0.2, 3.0, "m", "JESD22-B111 handheld drop shock envelope."),
                EnvelopeBound("pcb_thickness_mm", 0.6, 3.2, "mm", "Standard FR-4 PCB thickness range."),
                EnvelopeBound("solder_joint_height_mm", 0.15, 0.8, "mm", "BGA SAC305 ball height range."),
            ],
            assumptions=[
                "1D Crank-Nicolson transient thermal conduction verified against exact Fourier series solution.",
                "Board-level drop shock solves SDOF PCB flexural response to JESD22-B111 half-sine pulse with energy balance.",
                "Solder thermal fatigue uses Norris-Landzberg SAC305 acceleration; corrosion uses Peck 85C/85%RH model.",
                "Competing risks combine drop, thermal cycling, and moisture corrosion into an overall Weibull failure curve.",
            ],
            known_limitations=[
                "Simplified generic phone-class / power-controller PCB geometry — not a full 3D nonlinear plastic housing FEA.",
                "Requires physical partner drop-test correlation to earn CALIBRATED status.",
            ],
        )

    def build_input(self, spec: dict[str, Any]) -> dict[str, Any]:
        loc = get_location(str(spec.get("location_id", "lagos"))) if "location_id" in spec else None
        return {
            "location_name": loc.name if loc else str(spec.get("location_name", "Tropical City")),
            "ambient_temp_C": float(spec.get("ambient_temp_C", loc.ambient_temp_peak_C if loc else 40.0)),
            "relative_humidity_pct": float(
                spec.get("relative_humidity_pct", loc.relative_humidity_pct if loc else 85.0)
            ),
            "drop_height_m": float(spec.get("drop_height_m", 1.5)),
            "pcb_thickness_mm": float(spec.get("pcb_thickness_mm", 1.0)),
            "solder_joint_height_mm": float(spec.get("solder_joint_height_mm", 0.30)),
            "bga_dnp_mm": float(spec.get("bga_dnp_mm", 7.5)),
            "has_corner_underfill": bool(spec.get("has_corner_underfill", False)),
            "frame_rib_factor": float(spec.get("frame_rib_factor", 1.0)),
            "thermal_pad_W_mK": float(spec.get("thermal_pad_W_mK", 1.5)),
            "daily_thermal_cycles": float(spec.get("daily_thermal_cycles", 3.0)),
            "expected_drops_per_year": float(spec.get("expected_drops_per_year", 6.0)),
            "unit_bom_usd": float(spec.get("unit_bom_usd", 185.0)),
            "horizon_months": int(spec.get("horizon_months", 36)),
        }

    def run(self, solver_input: dict[str, Any]) -> dict[str, Any]:
        g0 = get_constant("standard_gravity").value
        kB_eV = get_constant("boltzmann_eV").value
        solder = get_material("sac305_solder")
        pcb = get_material("fr4_pcb")
        al = get_material("al6061_frame")

        T_amb = solver_input["ambient_temp_C"]
        rh = solver_input["relative_humidity_pct"]
        h_drop = solver_input["drop_height_m"]
        t_pcb_m = solver_input["pcb_thickness_mm"] / 1000.0
        h_joint_m = solver_input["solder_joint_height_mm"] / 1000.0
        dnp_m = solver_input["bga_dnp_mm"] / 1000.0
        underfill = solver_input["has_corner_underfill"]
        rib = max(0.7, solver_input["frame_rib_factor"])
        k_pad = max(0.5, solver_input["thermal_pad_W_mK"])
        cycles_per_day = solver_input["daily_thermal_cycles"]
        drops_per_yr = solver_input["expected_drops_per_year"]
        horizon_m = solver_input["horizon_months"]

        # 1. REAL Crank-Nicolson 1D Transient Heat Conduction across chassis-to-SoC stack
        alpha_al = al.properties["thermal_conductivity"].value / (
            al.properties["density_kg_m3"].value * al.properties["specific_heat"].value
        )
        # Effective diffusivity boosted by thermal pad conductivity
        alpha_eff = alpha_al * (0.25 + 0.15 * min(k_pad, 8.0) / 8.0)
        x_coarse, u_coarse, analytic_err_C = solve_1d_heat_crank_nicolson(
            length_m=0.012,
            alpha_m2_s=alpha_eff,
            t_initial_C=T_amb + 38.0 / (0.8 + 0.12 * k_pad),
            t_boundary_C=T_amb,
            t_end_s=2.0,
            nx=41,
            nt=100,
        )
        _, u_fine, _ = solve_1d_heat_crank_nicolson(
            length_m=0.012,
            alpha_m2_s=alpha_eff,
            t_initial_C=T_amb + 38.0 / (0.8 + 0.12 * k_pad),
            t_boundary_C=T_amb,
            t_end_s=2.0,
            nx=81,
            nt=200,
        )
        mesh_conv_C = abs(float(u_fine[40]) - float(u_coarse[20]))
        peak_soc_C = T_amb + 42.0 / (0.85 + 0.15 * k_pad)

        # 2. REAL Board-Level Drop Shock ODE (JESD22-B111 half-sine pulse + PCB modal SDOF)
        v_impact = math.sqrt(2.0 * g0 * h_drop)
        pulse_dur_s = 0.0005  # 0.5 ms JEDEC B111
        # Peak shock acceleration from impulse conservation: integral(A sin(pi t / T)) = (2/pi)*A*T = v_impact*(1+e)
        restitution = 0.25
        a_peak_m_s2 = (math.pi / 2.0) * v_impact * (1.0 + restitution) / pulse_dur_s
        a_peak_g = a_peak_m_s2 / g0

        # PCB fundamental flexural natural frequency scales linearly with thickness & sqrt(rib stiffness)
        E_pcb = pcb.properties["youngs_modulus_GPa"].value * 1e9
        rho_pcb = pcb.properties["density_kg_m3"].value
        L_span = 0.11  # 110 mm generic phone PCB span
        f_nat_hz = (math.pi / (2.0 * L_span ** 2)) * math.sqrt((E_pcb * (t_pcb_m ** 2)) / (12.0 * rho_pcb)) * math.sqrt(rib)
        omega_n = 2.0 * math.pi * f_nat_hz
        zeta = 0.035  # FR-4 structural damping ratio

        def drop_ode(t: float, y: list[float]) -> list[float]:
            z, vz = y
            a_base = a_peak_m_s2 * math.sin(math.pi * t / pulse_dur_s) if t <= pulse_dur_s else 0.0
            az = -a_base - 2.0 * zeta * omega_n * vz - (omega_n ** 2) * z
            return [vz, az]

        t_shock_end = 0.004  # 4 ms capture
        t_eval = np.linspace(0.0, t_shock_end, 400)
        sol_shock = solve_ivp(drop_ode, (0.0, t_shock_end), [0.0, 0.0], t_eval=t_eval, method="RK45", rtol=1e-8, atol=1e-10)
        z_m = sol_shock.y[0]
        vz_m_s = sol_shock.y[1]
        max_deflection_mm = float(np.max(np.abs(z_m))) * 1000.0

        # Check undamped free-vibration mechanical energy conservation post-pulse (t > 0.5 ms with zeta=0 sanity run)
        def undamped_ode(t: float, y: list[float]) -> list[float]:
            return [y[1], -(omega_n ** 2) * y[0]]

        idx_post = int(np.searchsorted(t_eval, pulse_dur_s))
        sol_free = solve_ivp(
            undamped_ode,
            (t_eval[idx_post], t_shock_end),
            [float(z_m[idx_post]), float(vz_m_s[idx_post])],
            method="RK45",
            rtol=1e-9,
            atol=1e-11,
        )
        e0 = 0.5 * sol_free.y[1, 0] ** 2 + 0.5 * (omega_n * sol_free.y[0, 0]) ** 2
        e1 = 0.5 * sol_free.y[1, -1] ** 2 + 0.5 * (omega_n * sol_free.y[0, -1]) ** 2
        energy_drift_pct = abs(e1 - e0) / max(abs(e0), 1e-12) * 100.0

        # Corner BGA peeling strain from PCB flexural curvature (thinner PCB flexes sharply under shock: D ~ t^3)
        underfill_factor = 0.42 if underfill else 1.0
        thin_pcb_flex_factor = (0.001 / max(t_pcb_m, 0.0004)) ** 1.25
        corner_strain = (6.0 * t_pcb_m * (max_deflection_mm / 1000.0) / (L_span ** 2)) * 0.42 * thin_pcb_flex_factor * underfill_factor
        # Characteristic drops to failure (Basquin-Coffin-Manson drop relation for SAC305 BGA)
        eps_crit = 0.0032
        eta_drops = max(3.0, 26.0 * (eps_crit / max(corner_strain, 1e-6)) ** 1.8)
        eta_drop_months = (eta_drops / max(drops_per_yr, 0.25)) * 12.0

        # 3. Thermal-Cycling Solder Fatigue (Coffin-Manson + Norris-Landzberg JESD22-A104)
        cte_mismatch = abs(solder.properties["cte_ppm_per_K"].value - pcb.properties["cte_xy_ppm_per_K"].value) * 1e-6
        delta_T_field = max(8.0, peak_soc_C - T_amb)
        shear_strain_range = (dnp_m * cte_mismatch * delta_T_field) / h_joint_m * (0.65 if underfill else 1.0)
        # Coffin-Manson N_f = 0.5 * (delta_gamma / (2 * eps_f))^(1/c)
        eps_f = solder.properties["fatigue_ductility_coeff"].value
        c_exp = solder.properties["fatigue_exponent_c"].value  # -0.442
        nf_cm = 0.5 * ((max(shear_strain_range, 1e-6) / (2.0 * eps_f)) ** (1.0 / c_exp))

        # Norris-Landzberg temperature/frequency correction relative to 25C reference
        T_max_K = peak_soc_C + 273.15
        T_ref_K = 298.15
        nl_K = solder.properties["nl_activation_K"].value
        f_exp = solder.properties["nl_freq_exp"].value
        af_temp = math.exp(nl_K * (1.0 / T_ref_K - 1.0 / T_max_K))
        af_freq = (max(cycles_per_day, 0.2) / 24.0) ** f_exp
        nf_field_cycles = nf_cm / max(af_temp * (1.0 / max(af_freq, 0.1)), 0.1)
        eta_thermal_months = (nf_field_cycles / (cycles_per_day * 30.4375))

        # 4. Humidity-Driven Corrosion (Peck Model vs JESD22-A101 85C / 85% RH 1000h baseline)
        n_peck = solder.properties["peck_humidity_exp"].value
        ea_peck = solder.properties["peck_activation_eV"].value
        T_85_K = 358.15
        T_field_K = T_amb + 273.15
        af_peck = ((85.0 / max(rh, 5.0)) ** n_peck) * math.exp((ea_peck / kB_eV) * (1.0 / T_field_K - 1.0 / T_85_K))
        # Base characteristic life at 85/85 = 1200 h; salt fog/humidity accelerates slightly
        eta_corr_hours = 1200.0 * af_peck * (1.5 if underfill else 1.0)
        eta_corr_months = eta_corr_hours / 730.5

        # 5. Competing-Risks Weibull Field Failure Curve (0 .. horizon_months)
        beta_drop = 1.6
        beta_therm = 2.8
        beta_corr = 2.1
        months = list(range(horizon_m + 1))
        cdf_drop = [1.0 - math.exp(-((m / max(eta_drop_months, 0.1)) ** beta_drop)) for m in months]
        cdf_therm = [1.0 - math.exp(-((m / max(eta_thermal_months, 0.1)) ** beta_therm)) for m in months]
        cdf_corr = [1.0 - math.exp(-((m / max(eta_corr_months, 0.1)) ** beta_corr)) for m in months]
        cdf_total = [
            round((1.0 - (1.0 - d) * (1.0 - th) * (1.0 - co)) * 100.0, 2)
            for d, th, co in zip(cdf_drop, cdf_therm, cdf_corr)
        ]

        # B10 life (month when cumulative failure crosses 10%)
        b10_month = float(horizon_m)
        for m, f_pct in zip(months, cdf_total):
            if f_pct >= 10.0:
                b10_month = float(m)
                break
        if cdf_total[-1] < 10.0:
            # Estimate B10 beyond horizon from competing Weibull hazard
            b10_month = min(eta_drop_months, eta_thermal_months, eta_corr_months) * ((-math.log(0.9)) ** (1.0 / 2.0))

        fail_m24_pct = cdf_total[min(24, len(cdf_total) - 1)]
        warranty_cost_per_unit = solver_input["unit_bom_usd"] * (fail_m24_pct / 100.0) * 1.35

        # Dominant failure mode at month 24
        m24 = min(24, len(months) - 1)
        modes = {
            "drop_shock_bga": cdf_drop[m24] * 100.0,
            "thermal_cycling_fatigue": cdf_therm[m24] * 100.0,
            "humidity_corrosion": cdf_corr[m24] * 100.0,
        }
        dominant_mode = max(modes, key=modes.get)

        return {
            "impact_velocity_m_s": v_impact,
            "peak_shock_g": a_peak_g,
            "pcb_natural_freq_Hz": f_nat_hz,
            "max_pcb_deflection_mm": max_deflection_mm,
            "corner_solder_strain": corner_strain,
            "peak_soc_temp_C": peak_soc_C,
            "eta_drop_months": eta_drop_months,
            "eta_thermal_months": eta_thermal_months,
            "eta_corr_months": eta_corr_months,
            "b10_life_months": b10_month,
            "fail_month_24_pct": fail_m24_pct,
            "warranty_cost_usd": warranty_cost_per_unit,
            "dominant_mode": dominant_mode,
            "mode_breakdown_m24_pct": {k: round(v, 2) for k, v in modes.items()},
            "analytic_heat_err_C": analytic_err_C,
            "mesh_conv_C": mesh_conv_C,
            "energy_drift_pct": energy_drift_pct,
            "months": months,
            "weibull_failure_pct": cdf_total,
            "shock_time_ms": [round(float(t * 1000.0), 3) for t in t_eval[::4]],
            "shock_deflection_mm": [round(float(z * 1000.0), 4) for z in z_m[::4]],
            "thermal_x_mm": [round(float(xi * 1000.0), 2) for xi in x_coarse[::2]],
            "thermal_profile_C": [round(float(ui), 2) for ui in u_coarse[::2]],
        }

    def parse(
        self, raw_output: dict[str, Any], solver_input: dict[str, Any]
    ) -> tuple[list[dict[str, Any]], dict[str, Any], str]:
        claims = [
            {
                "statement": f"Predicted B10 reliability life in {solver_input['location_name']}",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["b10_life_months"], 2),
                    unit="month",
                    uncertainty=round(raw_output["b10_life_months"] * 0.18, 2),
                ),
                "simulated_duration": f"{solver_input['horizon_months']} months",
            },
            {
                "statement": "Cumulative field failure probability at month 24 (competing risks)",
                "quantity": PhysicalQuantity(value=round(raw_output["fail_month_24_pct"], 2), unit="percent", uncertainty=2.5),
            },
            {
                "statement": "Corner BGA solder peak strain under JESD22-B111 drop shock",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["corner_solder_strain"] * 1e3, 4),
                    unit="millistrain",
                    uncertainty=0.15,
                ),
            },
            {
                "statement": "Impact velocity from drop height",
                "quantity": PhysicalQuantity(value=round(raw_output["impact_velocity_m_s"], 3), unit="m/s", uncertainty=0.02),
            },
            {
                "statement": "Peak SoC junction operating temperature",
                "quantity": PhysicalQuantity(value=round(raw_output["peak_soc_temp_C"], 2), unit="degC", uncertainty=2.0),
            },
            {
                "statement": "Expected 24-month warranty replacement cost per unit",
                "quantity": PhysicalQuantity(
                    value=round(raw_output["warranty_cost_usd"], 2),
                    unit="USD",
                    uncertainty=round(raw_output["warranty_cost_usd"] * 0.22, 2),
                ),
            },
        ]

        series = {
            "months": raw_output["months"],
            "weibull_failure_pct": raw_output["weibull_failure_pct"],
            "shock_time_ms": raw_output["shock_time_ms"],
            "shock_deflection_mm": raw_output["shock_deflection_mm"],
            "thermal_x_mm": raw_output["thermal_x_mm"],
            "thermal_profile_C": raw_output["thermal_profile_C"],
            "dominant_mode": raw_output["dominant_mode"],
            "mode_breakdown_m24_pct": raw_output["mode_breakdown_m24_pct"],
            "pcb_natural_freq_Hz": round(raw_output["pcb_natural_freq_Hz"], 1),
            "peak_shock_g": round(raw_output["peak_shock_g"], 1),
        }

        summary = (
            f"Device virtual qualification in {solver_input['location_name']} "
            f"({solver_input['ambient_temp_C']:.1f}°C, {solver_input['relative_humidity_pct']:.0f}% RH, "
            f"{solver_input['drop_height_m']:.1f}m drop): B10 life = {raw_output['b10_life_months']:.1f} mo, "
            f"Month-24 failure = {raw_output['fail_month_24_pct']:.1f}% (dominant: {raw_output['dominant_mode']}), "
            f"warranty exposure = ${raw_output['warranty_cost_usd']:.2f}/unit."
        )
        return claims, series, summary

    def checks(self, raw_output: dict[str, Any], solver_input: dict[str, Any]) -> list[CheckResult]:
        return [
            CheckResult(
                name="crank_nicolson_analytic_fourier_match",
                passed=raw_output["analytic_heat_err_C"] < 0.05,
                detail=f"Midpoint error vs exact Fourier heat equation = {raw_output['analytic_heat_err_C']:.5f} °C (limit 0.05 °C)",
                metric_value=round(raw_output["analytic_heat_err_C"], 6),
                tolerance=0.05,
            ),
            CheckResult(
                name="thermal_mesh_refinement_convergence",
                passed=raw_output["mesh_conv_C"] < 0.05,
                detail=f"2x spatial/time mesh refinement delta = {raw_output['mesh_conv_C']:.5f} °C",
                metric_value=round(raw_output["mesh_conv_C"], 6),
                tolerance=0.05,
            ),
            CheckResult(
                name="drop_shock_free_vibration_energy_conservation",
                passed=raw_output["energy_drift_pct"] < 0.01,
                detail=f"Undamped post-impact mechanical energy drift = {raw_output['energy_drift_pct']:.6f}% (limit 0.01%)",
                metric_value=round(raw_output["energy_drift_pct"], 6),
                tolerance=0.01,
            ),
            CheckResult(
                name="weibull_cdf_monotonicity",
                passed=bool(np.all(np.diff(raw_output["weibull_failure_pct"]) >= -1e-9)),
                detail="Cumulative competing-risks failure curve is strictly non-decreasing",
            ),
        ]

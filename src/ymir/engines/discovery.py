"""Emergent Discovery, Civilian Chemical Synthesis Mixer & Multi-Objective Inverse Design Engine."""

from __future__ import annotations

import math
from typing import Any

from ymir.engines.matter import get_constant
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import AccessTier, TrustLabel
from ymir.kernel.tiers import screen_request
from ymir.packs import get_pack

# NIST Chemistry WebBook standard formation enthalpies (kJ/mol) and standard entropies (J/(mol*K)) at 298.15 K
# Strictly civilian benign industrial/energy/green-chemistry reagents only.
NIST_SPECIES: dict[str, dict[str, Any]] = {
    "H2": {"name": "Hydrogen gas", "formula": "H2", "atoms": {"H": 2}, "dHf_kJ": 0.0, "S_J": 130.68},
    "O2": {"name": "Oxygen gas", "formula": "O2", "atoms": {"O": 2}, "dHf_kJ": 0.0, "S_J": 205.15},
    "H2O": {"name": "Water (liquid)", "formula": "H2O", "atoms": {"H": 2, "O": 1}, "dHf_kJ": -285.83, "S_J": 69.95},
    "CO2": {"name": "Carbon dioxide", "formula": "CO2", "atoms": {"C": 1, "O": 2}, "dHf_kJ": -393.51, "S_J": 213.78},
    "CH4": {"name": "Methane", "formula": "CH4", "atoms": {"C": 1, "H": 4}, "dHf_kJ": -74.87, "S_J": 186.25},
    "CH3OH": {"name": "Methanol (green fuel)", "formula": "CH3OH", "atoms": {"C": 1, "H": 4, "O": 1}, "dHf_kJ": -238.4, "S_J": 127.19},
    "N2": {"name": "Nitrogen gas", "formula": "N2", "atoms": {"N": 2}, "dHf_kJ": 0.0, "S_J": 191.61},
    "NH3": {"name": "Ammonia (green fertilizer/fuel)", "formula": "NH3", "atoms": {"N": 1, "H": 3}, "dHf_kJ": -45.94, "S_J": 192.77},
    "CaO": {"name": "Calcium oxide (quicklime)", "formula": "CaO", "atoms": {"Ca": 1, "O": 1}, "dHf_kJ": -634.92, "S_J": 38.10},
    "CaCO3": {"name": "Calcium carbonate (carbon capture mineral)", "formula": "CaCO3", "atoms": {"Ca": 1, "C": 1, "O": 3}, "dHf_kJ": -1207.6, "S_J": 91.70},
    "SiO2": {"name": "Silicon dioxide (quartz)", "formula": "SiO2", "atoms": {"Si": 1, "O": 2}, "dHf_kJ": -910.7, "S_J": 41.46},
    "Si": {"name": "Solar-grade Silicon", "formula": "Si", "atoms": {"Si": 1}, "dHf_kJ": 0.0, "S_J": 18.81},
    "C": {"name": "Graphite carbon", "formula": "C", "atoms": {"C": 1}, "dHf_kJ": 0.0, "S_J": 5.74},
    "CO": {"name": "Carbon monoxide", "formula": "CO", "atoms": {"C": 1, "O": 1}, "dHf_kJ": -110.53, "S_J": 197.66},
}

CIVILIAN_SYNTHESIS_PRESETS: list[dict[str, Any]] = [
    {
        "id": "co2_to_methanol",
        "title": "CO2 Capture to Green Methanol (CO2 + 3 H2 -> CH3OH + H2O)",
        "reactants": {"CO2": 1.0, "H2": 3.0},
        "products": {"CH3OH": 1.0, "H2O": 1.0},
        "default_T_K": 500.0,
    },
    {
        "id": "haber_bosch_green",
        "title": "Green Ammonia Synthesis (N2 + 3 H2 -> 2 NH3)",
        "reactants": {"N2": 1.0, "H2": 3.0},
        "products": {"NH3": 2.0},
        "default_T_K": 650.0,
    },
    {
        "id": "mineral_carbon_capture",
        "title": "Direct Mineral Carbon Capture (CaO + CO2 -> CaCO3)",
        "reactants": {"CaO": 1.0, "CO2": 1.0},
        "products": {"CaCO3": 1.0},
        "default_T_K": 320.0,
    },
    {
        "id": "water_electrolysis",
        "title": "Green Hydrogen Electrolysis (2 H2O -> 2 H2 + O2)",
        "reactants": {"H2O": 2.0},
        "products": {"H2": 2.0, "O2": 1.0},
        "default_T_K": 333.0,
    },
    {
        "id": "silicon_carbothermic",
        "title": "Solar Silicon Reduction (SiO2 + 2 C -> Si + 2 CO)",
        "reactants": {"SiO2": 1.0, "C": 2.0},
        "products": {"Si": 1.0, "CO": 2.0},
        "default_T_K": 2100.0,
    },
]


def evaluate_chemical_synthesis(
    reactants: dict[str, float],
    products: dict[str, float],
    temperature_K: float = 350.0,
    tier: AccessTier = AccessTier.T1_VERIFIED_PRO,
) -> dict[str, Any]:
    """Evaluate any civilian chemical synthesis mixture via strict atom conservation + NIST Gibbs free energy."""
    verdict = screen_request(f"{reactants} {products}", "chemistry_kinetics_md", tier=tier)
    if not verdict.allowed:
        raise PermissionError(verdict.reason)

    R = get_constant("gas_constant").value

    # 1. Exact atomic conservation check across every element!
    r_atoms: dict[str, float] = {}
    p_atoms: dict[str, float] = {}
    for sp, coeff in reactants.items():
        if sp not in NIST_SPECIES:
            raise ValueError(f"Unknown civilian species '{sp}'. Allowed: {sorted(NIST_SPECIES.keys())}")
        for el, cnt in NIST_SPECIES[sp]["atoms"].items():
            r_atoms[el] = r_atoms.get(el, 0.0) + cnt * float(coeff)
    for sp, coeff in products.items():
        if sp not in NIST_SPECIES:
            raise ValueError(f"Unknown civilian species '{sp}'. Allowed: {sorted(NIST_SPECIES.keys())}")
        for el, cnt in NIST_SPECIES[sp]["atoms"].items():
            p_atoms[el] = p_atoms.get(el, 0.0) + cnt * float(coeff)

    all_els = sorted(set(r_atoms.keys()) | set(p_atoms.keys()))
    imbalance = {el: round(p_atoms.get(el, 0.0) - r_atoms.get(el, 0.0), 6) for el in all_els if abs(p_atoms.get(el, 0.0) - r_atoms.get(el, 0.0)) > 1e-6}
    balanced = len(imbalance) == 0

    # 2. Exact NIST Thermochemistry: dH_rxn, dS_rxn, dG(T) = dH - T*dS, K_eq(T)
    dH_kJ = sum(float(c) * NIST_SPECIES[s]["dHf_kJ"] for s, c in products.items()) - sum(
        float(c) * NIST_SPECIES[s]["dHf_kJ"] for s, c in reactants.items()
    )
    dS_J = sum(float(c) * NIST_SPECIES[s]["S_J"] for s, c in products.items()) - sum(
        float(c) * NIST_SPECIES[s]["S_J"] for s, c in reactants.items()
    )
    dG_kJ = dH_kJ - (temperature_K * dS_J) / 1000.0
    log10_Keq = (-dG_kJ * 1000.0) / (R * temperature_K * math.log(10.0))
    spontaneous = balanced and (dG_kJ < 0.0)

    # Minimum electrical voltage required if non-spontaneous (e.g. water electrolysis dG / (n*F))
    min_work_kJ = max(0.0, dG_kJ)

    if not balanced:
        trust = TrustLabel.REJECTED.value
        diagnosis = f"REJECTED: Violates conservation of atoms ({imbalance}). Nature cannot create or destroy elements."
    elif spontaneous:
        trust = TrustLabel.VERIFIED.value
        diagnosis = (
            f"VERIFIED THERMODYNAMICALLY SPONTANEOUS at {temperature_K:.0f} K (dG = {dG_kJ:.2f} kJ/mol < 0, "
            f"{'Exothermic' if dH_kJ < 0 else 'Endothermic'} dH = {dH_kJ:.2f} kJ/mol, log10(K_eq) = {log10_Keq:.2f})."
        )
    else:
        trust = TrustLabel.PLAUSIBLE.value
        diagnosis = (
            f"NON-SPONTANEOUS AT {temperature_K:.0f} K (dG = +{dG_kJ:.2f} kJ/mol): requires at least "
            f"{min_work_kJ:.2f} kJ/mol external electrical/thermal work (or higher temperature if dS > 0)."
        )

    return {
        "balanced": balanced,
        "atom_imbalance": imbalance,
        "temperature_K": temperature_K,
        "dH_kJ_mol": round(dH_kJ, 3),
        "dS_J_molK": round(dS_J, 3),
        "dG_kJ_mol": round(dG_kJ, 3),
        "log10_Keq": round(log10_Keq, 3),
        "spontaneous": spontaneous,
        "min_external_work_kJ_mol": round(min_work_kJ, 3),
        "trust": trust,
        "diagnosis": diagnosis,
        "source": "NIST Chemistry WebBook Standard Thermochemical Data (298.15 K)",
    }


def run_inverse_design_search(
    domain: str,
    target_metric: str,
    target_value: float,
    location_id: str = "lagos",
    ledger: ClaimLedger | None = None,
) -> dict[str, Any]:
    """Solver-verified inverse design: search candidate architectures and prove which satisfy real physical targets."""
    candidates: list[dict[str, Any]] = []

    if domain == "ev_vehicle":
        pack = get_pack("ev_vehicle")
        grid = [
            {"label": "Ultra-Aero LFP 65kWh", "chemistry": "lfp_cell", "battery_kwh": 65.0, "cd": 0.19, "curb_mass_kg": 1680.0, "has_heat_pump": True},
            {"label": "Long-Range LFP 90kWh", "chemistry": "lfp_cell", "battery_kwh": 90.0, "cd": 0.21, "curb_mass_kg": 1950.0, "has_heat_pump": True},
            {"label": "High-Energy NMC 95kWh", "chemistry": "nmc_cell", "battery_kwh": 95.0, "cd": 0.22, "curb_mass_kg": 1880.0, "has_heat_pump": True},
            {"label": "Heavy Boxy SUV 75kWh", "chemistry": "nmc_cell", "battery_kwh": 75.0, "cd": 0.34, "curb_mass_kg": 2450.0, "has_heat_pump": False},
            {"label": "Sodium-Ion Budget 70kWh", "chemistry": "na_ion_cell", "battery_kwh": 70.0, "cd": 0.20, "curb_mass_kg": 1760.0, "has_heat_pump": True},
        ]
        for cfg in grid:
            res = pack.execute({"location_id": location_id, **cfg}, ledger=ledger, proposed_by="discovery:inverse_design")
            rng_km = res.claims[0].quantity.value
            soh_10 = res.claims[3].quantity.value
            bom = res.claims[4].quantity.value
            metric_val = rng_km if target_metric == "range_km" else soh_10
            passed = metric_val >= target_value
            candidates.append(
                {
                    "label": cfg["label"],
                    "run_id": res.run_id,
                    "metric_value": metric_val,
                    "range_km": rng_km,
                    "soh_yr10_pct": soh_10,
                    "bom_usd": bom,
                    "meets_target": passed,
                    "trust": TrustLabel.VERIFIED.value if passed else TrustLabel.REJECTED.value,
                }
            )
        candidates.sort(key=lambda c: (not c["meets_target"], c["bom_usd"]))

    else:
        # Default: Harsh-climate Battery / Energy Inverse Design
        pack = get_pack("battery_electrochem")
        grid = [
            {"label": "LFP + 2.4x Active Cooling (0.4C)", "chemistry": "lfp_cell", "c_rate": 0.4, "cooling_factor": 2.4, "dod_pct": 75.0},
            {"label": "Sodium-Ion + 2.0x Passive Fins (0.5C)", "chemistry": "na_ion_cell", "c_rate": 0.5, "cooling_factor": 2.0, "dod_pct": 80.0},
            {"label": "LFP Passive Enclosure (0.6C)", "chemistry": "lfp_cell", "c_rate": 0.6, "cooling_factor": 1.0, "dod_pct": 85.0},
            {"label": "NMC Uncooled High-C (1.0C)", "chemistry": "nmc_cell", "c_rate": 1.0, "cooling_factor": 0.8, "dod_pct": 90.0},
            {"label": "Lead-Acid Deep Cycle (0.5C)", "chemistry": "lead_acid_tubular", "c_rate": 0.5, "cooling_factor": 1.0, "dod_pct": 80.0},
        ]
        from ymir.engines.environment import get_location

        amb = get_location(location_id).ambient_temp_mean_C + 4.0
        for cfg in grid:
            res = pack.execute({"ambient_temp_C": amb, "pack_capacity_kwh": 30.0, **cfg}, ledger=ledger, proposed_by="discovery:inverse_design")
            eol = res.claims[0].quantity.value
            peak_t = res.claims[1].quantity.value
            passed = eol >= target_value
            candidates.append(
                {
                    "label": cfg["label"],
                    "run_id": res.run_id,
                    "metric_value": eol,
                    "eol_months": eol,
                    "peak_temp_C": peak_t,
                    "meets_target": passed,
                    "trust": TrustLabel.VERIFIED.value if passed else TrustLabel.REJECTED.value,
                }
            )
        candidates.sort(key=lambda c: (not c["meets_target"], -c["eol_months"]))

    return {
        "domain": domain,
        "target_metric": target_metric,
        "target_value": target_value,
        "location_id": location_id,
        "candidates": candidates,
        "verified_winners": [c for c in candidates if c["meets_target"]],
    }

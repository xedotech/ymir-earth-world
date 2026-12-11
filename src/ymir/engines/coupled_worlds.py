"""Multi-Scale Coupled Worlds Engine — Typed Pint DAGs linking Quantum, Continuum, Physiology, Psychology & Economics."""

from __future__ import annotations

from typing import Any

from ymir.engines.environment import get_location
from ymir.kernel.graph import CouplingGraph, GraphEdge
from ymir.kernel.ledger import ClaimLedger
from ymir.packs import get_pack

COUPLED_CHAINS: dict[str, dict[str, Any]] = {
    "atomic_to_grid_economics": {
        "name": "Quantum/Molecular -> Battery -> Microgrid -> Economics & City Grid",
        "description": "Solves ab-initio quantum bond chemistry, battery PyBaMM life, pvlib microgrid dispatch, 1,000-trial MC economics, and 6-bus city OPF.",
        "nodes": [
            "molecular_quantum_chem",
            "energy_microgrid",
            "battery_electrochem",
            "virtual_company",
            "urban_grid_supply_chain",
        ],
    },
    "earth_to_human_cognition": {
        "name": "Earth Climate -> Human Physiology -> Cognitive Decisions",
        "description": "Couples local city temperature/altitude through cardiopulmonary physiology into Ratcliff cognitive decision dynamics.",
        "nodes": [
            "earth_environment",
            "human_physiology_cardio",
            "psychology_cognitive_dynamics",
        ],
    },
    "cfd_to_fea_reliability": {
        "name": "2D Navier-Stokes CFD -> 2D Q4 FEA Stress -> Hardware Reliability",
        "description": "Couples fluid flow velocity through structural beam stress and JESD22 electronics reliability.",
        "nodes": [
            "cfd_navier_stokes_2d",
            "structural_fea_2d",
            "reliability_mechanics",
        ],
    },
    "district_wind_structure_energy": {
        "name": "District Wind CFD -> Canopy Structural FEA -> Microgrid & Urban Grid",
        "description": "Couples local district wind aerodynamics through structural canopy Q4 FEM, rooftop solar+LFP microgrid, and 6-bus city DC-OPF.",
        "nodes": [
            "cfd_navier_stokes_2d",
            "structural_fea_2d",
            "energy_microgrid",
            "battery_electrochem",
            "urban_grid_supply_chain",
        ],
    },
    "climate_to_ev_battery_life": {
        "name": "Earth Climate -> RK45 EV Drive -> PyBaMM Battery Ageing -> Lifecycle Economics",
        "description": "Couples local Earth psychrometric dew-point and weather through RK45 longitudinal EV dynamics, PyBaMM SPM cell degradation, and 1,000-trial fleet lifecycle economics.",
        "nodes": [
            "earth_environment",
            "ev_vehicle",
            "battery_electrochem",
            "virtual_company",
        ],
    },
    "earth_to_electronics_reliability": {
        "name": "Earth Climate -> EUV Lithography -> Buck Power Stage -> JESD22 PCB Reliability",
        "description": "Couples local ambient thermal environment and EUV Rayleigh-Abbe wafer yield through synchronous buck MOSFET junction heating into BGA solder fatigue and Peck corrosion life.",
        "nodes": [
            "earth_environment",
            "semiconductor_euv",
            "circuits_technology",
            "reliability_mechanics",
        ],
    },
}


def run_coupled_world_chain(
    chain_id: str,
    location_id: str = "lagos",
    spec_overrides: dict[str, Any] | None = None,
    ledger: ClaimLedger | None = None,
) -> dict[str, Any]:
    """Execute a real coupled multi-physics DAG using CouplingGraph with strict Pint unit hand-offs."""
    if chain_id not in COUPLED_CHAINS:
        raise KeyError(f"Unknown coupled chain '{chain_id}'. Available: {sorted(COUPLED_CHAINS.keys())}")

    loc = get_location(location_id)
    ov = dict(spec_overrides or {})
    g = CouplingGraph()

    if chain_id == "atomic_to_grid_economics":
        g.add_node("mol", get_pack("molecular_quantum_chem"), {"molecule": ov.get("molecule", "H2")})
        g.add_node(
            "mg",
            get_pack("energy_microgrid"),
            {
                "location_id": loc.location_id,
                "pv_kwp": float(ov.get("pv_kwp", 15.0)),
                "battery_kwh": float(ov.get("battery_kwh", 30.0)),
                "daily_load_kwh": float(ov.get("daily_load_kwh", 65.0)),
                "chemistry": str(ov.get("chemistry", "lfp_cell")),
            },
        )
        g.add_node(
            "batt",
            get_pack("battery_electrochem"),
            {
                "chemistry": str(ov.get("chemistry", "lfp_cell")),
                "ambient_temp_C": loc.ambient_temp_peak_C,
                "pack_capacity_kwh": float(ov.get("battery_kwh", 30.0)),
            },
        )
        g.add_node(
            "econ",
            get_pack("virtual_company"),
            {
                "location_id": loc.location_id,
                "pv_kwp": float(ov.get("pv_kwp", 15.0)),
                "battery_kwh": float(ov.get("battery_kwh", 30.0)),
                "chemistry": str(ov.get("chemistry", "lfp_cell")),
            },
        )
        g.add_node("city", get_pack("urban_grid_supply_chain"), {"location_id": loc.location_id})

        # Typed unit-converted coupling edges!
        g.add_edge(GraphEdge("mg", "effective battery full-equivalent cycles", "batt", "daily_cycles", "cycle"))
        g.add_edge(GraphEdge("batt", "predicted battery end-of-life", "econ", "battery_eol_months", "month"))
        g.add_edge(GraphEdge("mg", "annual diesel backup fuel", "econ", "diesel_liters_per_year", "L"))
        g.add_edge(GraphEdge("mg", "annual utility grid electricity", "econ", "grid_kwh_per_year", "kWh"))

    elif chain_id == "earth_to_human_cognition":
        g.add_node("earth", get_pack("earth_environment"), {"location_id": loc.location_id})
        g.add_node(
            "phys",
            get_pack("human_physiology_cardio"),
            {
                "location_id": loc.location_id,
                "metabolic_mets": float(ov.get("metabolic_mets", 3.5)),
            },
        )
        g.add_node(
            "psych",
            get_pack("psychology_cognitive_dynamics"),
            {
                "location_id": loc.location_id,
                "hours_awake": float(ov.get("hours_awake", 16.0)),
            },
        )
        # Couple real Earth dew-point/climate -> physiology -> cognition
        g.add_edge(GraphEdge("earth", "Psychrometric dew-point temperature", "phys", "ambient_temp_C", "degC"))
        g.add_edge(GraphEdge("phys", "core body temperature", "psych", "ambient_temp_C", "degC"))

    elif chain_id == "cfd_to_fea_reliability":
        g.add_node(
            "cfd",
            get_pack("cfd_navier_stokes_2d"),
            {
                "reynolds_number": float(ov.get("reynolds_number", 100.0)),
                "lid_velocity_m_s": float(ov.get("lid_velocity_m_s", 18.0)),
                "cavity_size_m": float(ov.get("cavity_size_m", 1.5)),
            },
        )
        # The B03 district test beam edits its section depth. Keep a bounded
        # study range; the rest of the existing cantilever case is untouched.
        beam_height_m = float(ov.get("beam_height_m", 0.12))
        if not 0.08 <= beam_height_m <= 0.24:
            raise ValueError("beam_height_m must be between 0.08 and 0.24 m for this study.")
        g.add_node(
            "fea",
            get_pack("structural_fea_2d"),
            {"material_id": str(ov.get("material_id", "al6061_frame")), "height_m": beam_height_m},
        )
        g.add_node(
            "rel",
            get_pack("reliability_mechanics"),
            {
                "location_id": loc.location_id,
                "has_corner_underfill": bool(ov.get("has_corner_underfill", True)),
            },
        )
        # Couple CFD hydrodynamic stagnation load (N) -> FEA structural tip load (N)
        g.add_edge(GraphEdge("cfd", "Hydrodynamic air stagnation force", "fea", "tip_load_N", "N"))

    elif chain_id == "district_wind_structure_energy":
        g.add_node(
            "cfd",
            get_pack("cfd_navier_stokes_2d"),
            {
                "reynolds_number": float(ov.get("reynolds_number", 160.0)),
                "lid_velocity_m_s": max(2.0, float(ov.get("lid_velocity_m_s", loc.wind_speed_m_s))),
                "cavity_size_m": float(ov.get("cavity_size_m", 1.8)),
            },
        )
        g.add_node(
            "fea",
            get_pack("structural_fea_2d"),
            {
                "material_id": str(ov.get("material_id", "steel_304")),
                "length_m": float(ov.get("length_m", 2.0)),
                "height_m": float(ov.get("height_m", 0.25)),
                "thickness_m": float(ov.get("thickness_m", 0.08)),
            },
        )
        g.add_node(
            "mg",
            get_pack("energy_microgrid"),
            {
                "location_id": loc.location_id,
                "pv_kwp": float(ov.get("pv_kwp", 85.0)),
                "battery_kwh": float(ov.get("battery_kwh", 180.0)),
                "daily_load_kwh": float(ov.get("daily_load_kwh", 260.0)),
                "chemistry": str(ov.get("chemistry", "lfp_cell")),
            },
        )
        g.add_node(
            "batt",
            get_pack("battery_electrochem"),
            {
                "chemistry": str(ov.get("chemistry", "lfp_cell")),
                "ambient_temp_C": loc.ambient_temp_peak_C,
                "pack_capacity_kwh": float(ov.get("battery_kwh", 180.0)),
            },
        )
        g.add_node("city", get_pack("urban_grid_supply_chain"), {"location_id": loc.location_id})
        g.add_edge(GraphEdge("cfd", "Hydrodynamic air stagnation force", "fea", "tip_load_N", "N"))
        g.add_edge(GraphEdge("mg", "effective battery full-equivalent cycles", "batt", "daily_cycles", "cycle"))

    elif chain_id == "climate_to_ev_battery_life":
        pack_kwh = float(ov.get("battery_kwh", 75.0))
        g.add_node("earth", get_pack("earth_environment"), {"location_id": loc.location_id})
        g.add_node(
            "ev",
            get_pack("ev_vehicle"),
            {
                "location_id": loc.location_id,
                "battery_kwh": pack_kwh,
                "cruise_speed_kmh": float(ov.get("cruise_speed_kmh", 90.0)),
            },
        )
        g.add_node(
            "batt",
            get_pack("battery_electrochem"),
            {
                "chemistry": str(ov.get("chemistry", "nmc_cell")),
                "pack_capacity_kwh": pack_kwh,
                "c_rate": float(ov.get("c_rate", 0.7)),
            },
        )
        g.add_node(
            "econ",
            get_pack("virtual_company"),
            {
                "location_id": loc.location_id,
                "pv_kwp": float(ov.get("pv_kwp", 40.0)),
                "battery_kwh": pack_kwh,
                "chemistry": str(ov.get("chemistry", "nmc_cell")),
            },
        )
        g.add_edge(GraphEdge("earth", "Psychrometric dew-point temperature", "ev", "ambient_temp_C", "degC"))
        g.add_edge(GraphEdge("earth", "Psychrometric dew-point temperature", "batt", "ambient_temp_C", "degC"))
        g.add_edge(GraphEdge("batt", "predicted battery end-of-life", "econ", "battery_eol_months", "month"))

    elif chain_id == "earth_to_electronics_reliability":
        g.add_node("earth", get_pack("earth_environment"), {"location_id": loc.location_id})
        g.add_node(
            "euv",
            get_pack("semiconductor_euv"),
            {
                "wavelength_nm": float(ov.get("wavelength_nm", 13.5)),
                "numerical_aperture": float(ov.get("numerical_aperture", 0.55)),
                "die_area_mm2": float(ov.get("die_area_mm2", 120.0)),
            },
        )
        g.add_node(
            "ckt",
            get_pack("circuits_technology"),
            {
                "v_in_V": float(ov.get("v_in_V", 48.0)),
                "v_out_V": float(ov.get("v_out_V", 24.0)),
                "load_power_W": float(ov.get("load_power_W", 360.0)),
            },
        )
        g.add_node(
            "rel",
            get_pack("reliability_mechanics"),
            {
                "location_id": loc.location_id,
                "has_corner_underfill": bool(ov.get("has_corner_underfill", True)),
            },
        )
        g.add_edge(GraphEdge("earth", "Psychrometric dew-point temperature", "ckt", "ambient_temp_C", "degC"))
        g.add_edge(GraphEdge("ckt", "Steady-state MOSFET junction temperature", "rel", "ambient_temp_C", "degC"))

    else:  # pragma: no cover - defensive guard
        raise KeyError(f"Unsupported coupled chain '{chain_id}'")

    results = g.run_all(ledger=ledger, context_scope=(chain_id, loc.location_id))
    steps = [
        {
            "node_id": nid,
            "pack_id": r.pack_id,
            "domain": r.domain.value,
            "run_id": r.run_id,
            "context_id": g.contexts[nid].context_id if nid in g.contexts else None,
            "summary": r.summary,
            "top_claim": r.claims[0].model_dump() if r.claims else None,
            "claims_count": len(r.claims),
            "envelope_inside": r.envelope_inside,
            "parent_claim_ids": r.claims[0].parent_claim_ids if r.claims else [],
        }
        for nid, r in results.items()
    ]
    return {
        "chain_id": chain_id,
        "chain_name": COUPLED_CHAINS[chain_id]["name"],
        "location": loc.name,
        "location_id": loc.location_id,
        "nodes_executed": len(steps),
        "ancestry_status": "recorded" if g.contexts else "not_recorded",
        "steps": steps,
        "results": {nid: r.model_dump() for nid, r in results.items()},
    }

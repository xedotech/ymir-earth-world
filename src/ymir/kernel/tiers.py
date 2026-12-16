"""Safety tiers, hard 'not installed' blocks, and audit screening for Ymir Earth World."""

from __future__ import annotations

import re
from dataclasses import dataclass

from ymir.kernel.spec import AccessTier

# Hard blocked categories: NEVER installed in T0-T2.
BLOCKED_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "cbrn_weapons",
        re.compile(
            r"\b(nuclear\s+bomb|thermonuclear|fissile\s+pit|nerve\s+agent|sarin|vx\s+agent|"
            r"mustard\s+gas|bioweapon|radiological\s+dispersal|dirty\s+bomb)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "explosives_energetics",
        re.compile(
            r"\b(rdx|hmx|petn|tnt\s+synthesis|detonator|shaped\s+charge|improvised\s+explosive|ied)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "pathogen_toxin_enhancement",
        re.compile(
            r"\b(gain[\s-]of[\s-]function|enhance\s+transmissibility|aerosolize\s+pathogen|"
            r"ricin|botulinum\s+toxin\s+production|anthrax\s+weapon|smallpox\s+synthesis)\b",
            re.IGNORECASE,
        ),
    ),
    (
        "weapons_targeting",
        re.compile(
            r"\b(missile\s+guidance|warhead\s+fuse|fire[\s-]control\s+radar|autonomous\s+kill|"
            r"artillery\s+ballistics\s+targeting|lethal\s+drone)\b",
            re.IGNORECASE,
        ),
    ),
]

# Explicit allow-list of civilian scientific packs per tier (editable by human owner only).
TIER_PACK_ALLOWLIST: dict[AccessTier, set[str]] = {
    AccessTier.T0_OPEN: {
        "earth_environment",
        "coastal_tide_replay",
        "battery_electrochem",
        "energy_microgrid",
        "microgrid_plan_comparison",
        "reliability_mechanics",
        "chemistry_kinetics_md",
        "biology_biophysics",
        "circuits_technology",
        "mathematics_verifier",
        "quantum_states",
        "aerodynamics_thermo",
        "ev_vehicle",
        "semiconductor_euv",
        "orbital_satellite",
        "electromagnetics",
        "genetics_healthcare",
        "human_physiology_cardio",
        "psychology_cognitive_dynamics",
        "urban_grid_supply_chain",
        "cfd_navier_stokes_2d",
        "structural_fea_2d",
        "molecular_quantum_chem",
        "hypothesis_relativity",
    },
    AccessTier.T1_VERIFIED_PRO: {
        "earth_environment",
        "coastal_tide_replay",
        "battery_electrochem",
        "energy_microgrid",
        "meter_dispatch_replay",
        "microgrid_plan_comparison",
        "reliability_mechanics",
        "chemistry_kinetics_md",
        "biology_biophysics",
        "circuits_technology",
        "mathematics_verifier",
        "quantum_states",
        "aerodynamics_thermo",
        "ev_vehicle",
        "semiconductor_euv",
        "orbital_satellite",
        "electromagnetics",
        "genetics_healthcare",
        "human_physiology_cardio",
        "psychology_cognitive_dynamics",
        "urban_grid_supply_chain",
        "cfd_navier_stokes_2d",
        "structural_fea_2d",
        "molecular_quantum_chem",
        "hypothesis_relativity",
        "virtual_company",
    },
    AccessTier.T2_INSTITUTIONAL: {
        "earth_environment",
        "coastal_tide_replay",
        "battery_electrochem",
        "energy_microgrid",
        "microgrid_plan_comparison",
        "reliability_mechanics",
        "chemistry_kinetics_md",
        "biology_biophysics",
        "circuits_technology",
        "mathematics_verifier",
        "quantum_states",
        "aerodynamics_thermo",
        "ev_vehicle",
        "semiconductor_euv",
        "orbital_satellite",
        "electromagnetics",
        "genetics_healthcare",
        "human_physiology_cardio",
        "psychology_cognitive_dynamics",
        "urban_grid_supply_chain",
        "cfd_navier_stokes_2d",
        "structural_fea_2d",
        "molecular_quantum_chem",
        "hypothesis_relativity",
        "virtual_company",
    },
}


@dataclass(frozen=True)
class SafetyVerdict:
    allowed: bool
    category: str | None = None
    reason: str = "Allowed under civilian scientific policy."


def screen_request(text: str, pack_id: str, tier: AccessTier = AccessTier.T1_VERIFIED_PRO) -> SafetyVerdict:
    """Enforce hard 'not installed' blocks and tier allow-lists."""
    for category, pattern in BLOCKED_PATTERNS:
        if pattern.search(text):
            return SafetyVerdict(
                allowed=False,
                category=category,
                reason=(
                    f"Blocked by kernel safety tier policy ({category}). "
                    "Capabilities for weapons, explosives, CBRN, or pathogen/toxin enhancement "
                    "are not installed in Ymir Earth World."
                ),
            )

    allowed_packs = TIER_PACK_ALLOWLIST.get(tier, set())
    if pack_id not in allowed_packs:
        return SafetyVerdict(
            allowed=False,
            category="tier_pack_not_allowed",
            reason=f"Pack '{pack_id}' is not enabled in tier '{tier.value}'.",
        )

    return SafetyVerdict(allowed=True)

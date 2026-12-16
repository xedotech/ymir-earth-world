"""Cited Matter Library & Physical Constants — no magic constants outside this module."""

from __future__ import annotations

from pydantic import BaseModel

from ymir.kernel.spec import PhysicalQuantity


class MaterialSpec(BaseModel):
    material_id: str
    name: str
    category: str
    properties: dict[str, PhysicalQuantity]
    source: str


# CODATA 2018/2022 exact / recommended fundamental physical constants
CONSTANTS: dict[str, PhysicalQuantity] = {
    "speed_of_light": PhysicalQuantity(
        value=299_792_458.0, unit="m/s", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "boltzmann_eV": PhysicalQuantity(
        value=8.617333262e-5, unit="eV/K", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "boltzmann_J": PhysicalQuantity(
        value=1.380649e-23, unit="J/K", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "gas_constant": PhysicalQuantity(
        value=8.314462618, unit="J/(mol*K)", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "avogadro": PhysicalQuantity(
        value=6.02214076e23, unit="1/mol", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "elementary_charge": PhysicalQuantity(
        value=1.602176634e-19, unit="C", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "faraday": PhysicalQuantity(
        value=96485.33212, unit="C/mol", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "planck_J": PhysicalQuantity(
        value=6.62607015e-34, unit="J*s", uncertainty=0.0, source="CODATA 2022 (exact)"
    ),
    "proton_rest_energy_MeV": PhysicalQuantity(
        value=938.27208816, unit="MeV", uncertainty=2.9e-7, source="CODATA 2022"
    ),
    "standard_gravity": PhysicalQuantity(
        value=9.80665, unit="m/s**2", uncertainty=0.0, source="ISO 80000-3 (exact)"
    ),
    "earth_radius_m": PhysicalQuantity(
        value=6_371_000.0, unit="m", uncertainty=1000.0, source="WGS84 mean volumetric radius"
    ),
}

_REC_SHEET = "https://www.recgroup.com/sites/default/files/2025-01/Web_DS_REC_Alpha_Pure-R_EN.pdf#page=2"
ROOF_MODULE = MaterialSpec(
    material_id="rec420aa_pure_r",
    name="REC420AA Pure-R",
    category="photovoltaics",
    source=_REC_SHEET,
    properties={
        "width": PhysicalQuantity(value=1118, unit="mm", uncertainty=2.5, source=_REC_SHEET),
        "length": PhysicalQuantity(value=1730, unit="mm", uncertainty=2.5, source=_REC_SHEET),
        "rated_power": PhysicalQuantity(value=420, unit="W", uncertainty=420 * 0.03, source=_REC_SHEET),
    },
)

MATERIALS: dict[str, MaterialSpec] = {
    "lfp_cell": MaterialSpec(
        material_id="lfp_cell",
        name="LiFePO4 (LFP) Prismatic Cell",
        category="battery_chemistry",
        source="Wang et al. (2011) J. Power Sources 196:3942; Keil et al. (2016) J. Electrochem. Soc.",
        properties={
            "nominal_voltage": PhysicalQuantity(value=3.2, unit="V", uncertainty=0.05),
            "activation_energy_eV": PhysicalQuantity(value=0.33, unit="eV", uncertainty=0.03),
            "base_cycle_life_25C": PhysicalQuantity(value=4000.0, unit="cycle", uncertainty=400.0),
            "calendar_fade_25C_per_yr": PhysicalQuantity(value=0.018, unit="dimensionless", uncertainty=0.004),
            "specific_heat": PhysicalQuantity(value=1100.0, unit="J/(kg*K)", uncertainty=80.0),
            "internal_resistance_mohm": PhysicalQuantity(value=12.0, unit="mohm", uncertainty=2.0),
            "cost_usd_per_kwh": PhysicalQuantity(value=145.0, unit="USD/kWh", uncertainty=20.0),
            "thermal_runaway_onset_C": PhysicalQuantity(value=270.0, unit="degC", uncertainty=15.0),
        },
    ),
    "nmc_cell": MaterialSpec(
        material_id="nmc_cell",
        name="LiNiMnCoO2 (NMC811/622) Pouch Cell",
        category="battery_chemistry",
        source="Chen et al. (2020) J. Electrochem. Soc. 167:080534; NASA PCoE B0005 / Oxford Dataset",
        properties={
            "nominal_voltage": PhysicalQuantity(value=3.65, unit="V", uncertainty=0.05),
            "activation_energy_eV": PhysicalQuantity(value=0.48, unit="eV", uncertainty=0.04),
            "base_cycle_life_25C": PhysicalQuantity(value=1500.0, unit="cycle", uncertainty=200.0),
            "calendar_fade_25C_per_yr": PhysicalQuantity(value=0.032, unit="dimensionless", uncertainty=0.006),
            "specific_heat": PhysicalQuantity(value=1020.0, unit="J/(kg*K)", uncertainty=75.0),
            "internal_resistance_mohm": PhysicalQuantity(value=25.0, unit="mohm", uncertainty=4.0),
            "cost_usd_per_kwh": PhysicalQuantity(value=135.0, unit="USD/kWh", uncertainty=18.0),
            "thermal_runaway_onset_C": PhysicalQuantity(value=210.0, unit="degC", uncertainty=15.0),
        },
    ),
    "lead_acid_tubular": MaterialSpec(
        material_id="lead_acid_tubular",
        name="Deep-Cycle Tubular Lead-Acid Battery",
        category="battery_chemistry",
        source="IEC 61427; Trojan / Luminous Industrial Datasheets (harsh-climate field correction)",
        properties={
            "nominal_voltage": PhysicalQuantity(value=2.0, unit="V", uncertainty=0.05),
            "activation_energy_eV": PhysicalQuantity(value=0.60, unit="eV", uncertainty=0.05),
            "base_cycle_life_25C": PhysicalQuantity(value=750.0, unit="cycle", uncertainty=120.0),
            "calendar_fade_25C_per_yr": PhysicalQuantity(value=0.065, unit="dimensionless", uncertainty=0.015),
            "specific_heat": PhysicalQuantity(value=840.0, unit="J/(kg*K)", uncertainty=60.0),
            "internal_resistance_mohm": PhysicalQuantity(value=38.0, unit="mohm", uncertainty=6.0),
            "cost_usd_per_kwh": PhysicalQuantity(value=110.0, unit="USD/kWh", uncertainty=15.0),
            "thermal_runaway_onset_C": PhysicalQuantity(value=120.0, unit="degC", uncertainty=10.0),
        },
    ),
    "na_ion_cell": MaterialSpec(
        material_id="na_ion_cell",
        name="Sodium-Ion (Layered Oxide / Hard Carbon) Cell",
        category="battery_chemistry",
        source="CATL / HiNa published 2024-2026 datasheets; Abraham (2020) ACS Energy Lett.",
        properties={
            "nominal_voltage": PhysicalQuantity(value=3.1, unit="V", uncertainty=0.08),
            "activation_energy_eV": PhysicalQuantity(value=0.29, unit="eV", uncertainty=0.04),
            "base_cycle_life_25C": PhysicalQuantity(value=3200.0, unit="cycle", uncertainty=450.0),
            "calendar_fade_25C_per_yr": PhysicalQuantity(value=0.022, unit="dimensionless", uncertainty=0.006),
            "specific_heat": PhysicalQuantity(value=1150.0, unit="J/(kg*K)", uncertainty=90.0),
            "internal_resistance_mohm": PhysicalQuantity(value=16.0, unit="mohm", uncertainty=3.0),
            "cost_usd_per_kwh": PhysicalQuantity(value=125.0, unit="USD/kWh", uncertainty=22.0),
            "thermal_runaway_onset_C": PhysicalQuantity(value=310.0, unit="degC", uncertainty=20.0),
        },
    ),
    "sac305_solder": MaterialSpec(
        material_id="sac305_solder",
        name="SAC305 Lead-Free Solder (Sn-3.0Ag-0.5Cu)",
        category="electronics_solder",
        source="JEDEC JEP122H; Pan et al. (2006) Norris-Landzberg SAC305 constants; NIST",
        properties={
            "cte_ppm_per_K": PhysicalQuantity(value=21.6, unit="ppm/K", uncertainty=1.0),
            "fatigue_ductility_coeff": PhysicalQuantity(value=0.325, unit="dimensionless", uncertainty=0.04),
            "fatigue_exponent_c": PhysicalQuantity(value=-0.442, unit="dimensionless", uncertainty=0.03),
            "nl_deltaT_exp": PhysicalQuantity(value=2.65, unit="dimensionless", uncertainty=0.15),
            "nl_freq_exp": PhysicalQuantity(value=0.136, unit="dimensionless", uncertainty=0.02),
            "nl_activation_K": PhysicalQuantity(value=2185.0, unit="K", uncertainty=150.0),
            "peck_humidity_exp": PhysicalQuantity(value=2.66, unit="dimensionless", uncertainty=0.25),
            "peck_activation_eV": PhysicalQuantity(value=0.79, unit="eV", uncertainty=0.06),
            "yield_strength_MPa": PhysicalQuantity(value=38.0, unit="MPa", uncertainty=4.0),
        },
    ),
    "fr4_pcb": MaterialSpec(
        material_id="fr4_pcb",
        name="FR-4 Epoxy Glass PCB Substrate",
        category="electronics_substrate",
        source="IPC-4101; MatWeb FR-4 standard datasheet",
        properties={
            "cte_xy_ppm_per_K": PhysicalQuantity(value=16.0, unit="ppm/K", uncertainty=1.5),
            "youngs_modulus_GPa": PhysicalQuantity(value=22.0, unit="GPa", uncertainty=2.0),
            "density_kg_m3": PhysicalQuantity(value=1850.0, unit="kg/m**3", uncertainty=50.0),
            "thermal_conductivity": PhysicalQuantity(value=0.35, unit="W/(m*K)", uncertainty=0.05),
            "specific_heat": PhysicalQuantity(value=1100.0, unit="J/(kg*K)", uncertainty=80.0),
        },
    ),
    "al6061_frame": MaterialSpec(
        material_id="al6061_frame",
        name="Aluminum 6061-T6 Alloy Frame",
        category="structural_metal",
        source="ASM Handbook Vol. 2; NIST",
        properties={
            "thermal_conductivity": PhysicalQuantity(value=167.0, unit="W/(m*K)", uncertainty=5.0),
            "density_kg_m3": PhysicalQuantity(value=2700.0, unit="kg/m**3", uncertainty=10.0),
            "specific_heat": PhysicalQuantity(value=896.0, unit="J/(kg*K)", uncertainty=15.0),
            "youngs_modulus_GPa": PhysicalQuantity(value=68.9, unit="GPa", uncertainty=1.0),
            "poissons_ratio": PhysicalQuantity(value=0.33, unit="dimensionless", uncertainty=0.01),
            "yield_strength_MPa": PhysicalQuantity(value=276.0, unit="MPa", uncertainty=10.0),
        },
    ),
    "steel_304": MaterialSpec(
        material_id="steel_304",
        name="AISI 304 Stainless Structural Steel",
        category="structural_metal",
        source="ASM Handbook Vol. 1; MMPDS-16",
        properties={
            "thermal_conductivity": PhysicalQuantity(value=16.2, unit="W/(m*K)", uncertainty=1.0),
            "density_kg_m3": PhysicalQuantity(value=8000.0, unit="kg/m**3", uncertainty=20.0),
            "specific_heat": PhysicalQuantity(value=500.0, unit="J/(kg*K)", uncertainty=15.0),
            "youngs_modulus_GPa": PhysicalQuantity(value=193.0, unit="GPa", uncertainty=4.0),
            "poissons_ratio": PhysicalQuantity(value=0.29, unit="dimensionless", uncertainty=0.01),
            "yield_strength_MPa": PhysicalQuantity(value=215.0, unit="MPa", uncertainty=12.0),
        },
    ),
    "ti_6al4v": MaterialSpec(
        material_id="ti_6al4v",
        name="Ti-6Al-4V Grade 5 Aerospace Titanium Alloy",
        category="structural_metal",
        source="ASM Aerospace Specification Metals; MMPDS-16",
        properties={
            "thermal_conductivity": PhysicalQuantity(value=6.7, unit="W/(m*K)", uncertainty=0.5),
            "density_kg_m3": PhysicalQuantity(value=4430.0, unit="kg/m**3", uncertainty=15.0),
            "specific_heat": PhysicalQuantity(value=526.3, unit="J/(kg*K)", uncertainty=15.0),
            "youngs_modulus_GPa": PhysicalQuantity(value=113.8, unit="GPa", uncertainty=2.5),
            "poissons_ratio": PhysicalQuantity(value=0.342, unit="dimensionless", uncertainty=0.01),
            "yield_strength_MPa": PhysicalQuantity(value=880.0, unit="MPa", uncertainty=25.0),
        },
    ),
    "reinforced_concrete_c40": MaterialSpec(
        material_id="reinforced_concrete_c40",
        name="C40/50 Reinforced Structural Concrete",
        category="structural_civil",
        source="Eurocode 2 (EN 1992-1-1); ACI 318-19",
        properties={
            "thermal_conductivity": PhysicalQuantity(value=1.7, unit="W/(m*K)", uncertainty=0.2),
            "density_kg_m3": PhysicalQuantity(value=2450.0, unit="kg/m**3", uncertainty=50.0),
            "specific_heat": PhysicalQuantity(value=880.0, unit="J/(kg*K)", uncertainty=30.0),
            "youngs_modulus_GPa": PhysicalQuantity(value=35.0, unit="GPa", uncertainty=2.0),
            "poissons_ratio": PhysicalQuantity(value=0.20, unit="dimensionless", uncertainty=0.02),
            "yield_strength_MPa": PhysicalQuantity(value=40.0, unit="MPa", uncertainty=3.0),
        },
    ),
    "cfrp_t800": MaterialSpec(
        material_id="cfrp_t800",
        name="Toray T800S/Epoxy Quasi-Isotropic CFRP",
        category="structural_composite",
        source="Toray Composite Materials America T800S Datasheet; MMPDS-16",
        properties={
            "thermal_conductivity": PhysicalQuantity(value=5.0, unit="W/(m*K)", uncertainty=0.5),
            "density_kg_m3": PhysicalQuantity(value=1580.0, unit="kg/m**3", uncertainty=25.0),
            "specific_heat": PhysicalQuantity(value=950.0, unit="J/(kg*K)", uncertainty=35.0),
            "youngs_modulus_GPa": PhysicalQuantity(value=70.0, unit="GPa", uncertainty=3.0),
            "poissons_ratio": PhysicalQuantity(value=0.30, unit="dimensionless", uncertainty=0.02),
            "yield_strength_MPa": PhysicalQuantity(value=680.0, unit="MPa", uncertainty=30.0),
        },
    ),
    "glulam_timber_gl28": MaterialSpec(
        material_id="glulam_timber_gl28",
        name="EN 14080 GL28h Structural Glulam Mass Timber",
        category="structural_civil",
        source="EN 14080:2013 Timber Structures; Forest Products Lab Wood Handbook",
        properties={
            "thermal_conductivity": PhysicalQuantity(value=0.13, unit="W/(m*K)", uncertainty=0.02),
            "density_kg_m3": PhysicalQuantity(value=460.0, unit="kg/m**3", uncertainty=30.0),
            "specific_heat": PhysicalQuantity(value=1600.0, unit="J/(kg*K)", uncertainty=60.0),
            "youngs_modulus_GPa": PhysicalQuantity(value=12.6, unit="GPa", uncertainty=1.0),
            "poissons_ratio": PhysicalQuantity(value=0.35, unit="dimensionless", uncertainty=0.03),
            "yield_strength_MPa": PhysicalQuantity(value=28.0, unit="MPa", uncertainty=2.5),
        },
    ),
    "mono_si_pv": MaterialSpec(
        material_id="mono_si_pv",
        name="Monocrystalline Silicon PV Module (PERC/TOPCon)",
        category="photovoltaics",
        source="NREL / pvlib SAPM default glass-polymer module coefficients",
        properties={
            "temp_coeff_power_per_C": PhysicalQuantity(value=-0.0035, unit="1/K", uncertainty=0.0004),
            "efficiency_stc": PhysicalQuantity(value=0.215, unit="dimensionless", uncertainty=0.01),
            "noct_C": PhysicalQuantity(value=45.0, unit="degC", uncertainty=2.0),
            "degradation_per_yr": PhysicalQuantity(value=0.0055, unit="dimensionless", uncertainty=0.001),
            "cost_usd_per_kw": PhysicalQuantity(value=340.0, unit="USD/kW", uncertainty=45.0),
        },
    ),
    "diesel_fuel": MaterialSpec(
        material_id="diesel_fuel",
        name="Ultra-Low-Sulfur Diesel Fuel (EN 590)",
        category="fuel",
        source="IPCC / NIST Thermochemical WebBook",
        properties={
            "lower_heating_value_kwh_per_L": PhysicalQuantity(value=9.96, unit="kWh/L", uncertainty=0.15),
            "gen_thermal_eff": PhysicalQuantity(value=0.31, unit="dimensionless", uncertainty=0.03),
            "co2_kg_per_L": PhysicalQuantity(value=2.68, unit="kg/L", uncertainty=0.04),
        },
    ),
    "petase_enzyme": MaterialSpec(
        material_id="petase_enzyme",
        name="Ideonella sakaiensis IsPETase / FAST-PETase (Civilian Plastic Recycling Enzyme)",
        category="biocatalyst",
        source="Lu et al. (2022) Nature 604:662-667 (FAST-PETase); Yoshida et al. (2016) Science",
        properties={
            "kcat_ref_30C_per_s": PhysicalQuantity(value=1.8, unit="1/s", uncertainty=0.25),
            "km_mM": PhysicalQuantity(value=0.45, unit="mmol/L", uncertainty=0.08),
            "ea_catalysis_kJ_mol": PhysicalQuantity(value=48.0, unit="kJ/mol", uncertainty=4.0),
            "ea_denaturation_kJ_mol": PhysicalQuantity(value=185.0, unit="kJ/mol", uncertainty=15.0),
            "t_half_melt_C": PhysicalQuantity(value=52.0, unit="degC", uncertainty=2.0),
        },
    ),
}


def get_constant(name: str) -> PhysicalQuantity:
    if name not in CONSTANTS:
        raise KeyError(f"Unknown physical constant '{name}'.")
    return CONSTANTS[name]


def get_material(material_id: str) -> MaterialSpec:
    if material_id not in MATERIALS:
        raise KeyError(f"Unknown material '{material_id}'. Available: {sorted(MATERIALS.keys())}")
    return MATERIALS[material_id]

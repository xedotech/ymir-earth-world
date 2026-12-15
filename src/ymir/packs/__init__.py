"""Registry of installed Ymir World scientific, engineering, physiology, psychology, and economics packs."""

from ymir.engines.economics import VirtualCompanyPack
from ymir.kernel.pack_contract import PhysicsPack
from ymir.packs.aerodynamics_thermo import AerodynamicsThermoPack
from ymir.packs.battery import BatteryElectrochemPack
from ymir.packs.biology import BiologyBiophysicsPack
from ymir.packs.cfd_navier_stokes_2d import CFDNavierStokes2DPack
from ymir.packs.chemistry import ChemistryKineticsMDPack
from ymir.packs.circuits_tech import CircuitsTechnologyPack
from ymir.packs.coastal_tide_replay import CoastalTideReplayPack
from ymir.packs.earth_environment import EarthEnvironmentPack
from ymir.packs.electromagnetics import ElectromagneticsPack
from ymir.packs.energy_microgrid import EnergyMicrogridPack
from ymir.packs.ev_vehicle import EVVehiclePack
from ymir.packs.genetics_healthcare import GeneticsHealthcarePack
from ymir.packs.human_physiology import HumanPhysiologyPack
from ymir.packs.hypothesis_relativity import HypothesisRelativityPack
from ymir.packs.mathematics import MathematicsVerifierPack
from ymir.packs.microgrid_plan_comparison import MicrogridPlanComparisonPack
from ymir.packs.molecular_quantum_chem import MolecularQuantumChemPack
from ymir.packs.orbital_satellite import OrbitalSatellitePack
from ymir.packs.psychology_cognitive import PsychologyCognitivePack
from ymir.packs.quantum_states import QuantumStatesPack
from ymir.packs.reliability_mechanics import ReliabilityMechanicsPack
from ymir.packs.semiconductor_euv import SemiconductorEUVPack
from ymir.packs.structural_fea_2d import StructuralFEA2DPack
from ymir.packs.urban_infrastructure import UrbanInfrastructurePack

PACK_REGISTRY: dict[str, type[PhysicsPack]] = {
    "earth_environment": EarthEnvironmentPack,
    "coastal_tide_replay": CoastalTideReplayPack,
    "battery_electrochem": BatteryElectrochemPack,
    "energy_microgrid": EnergyMicrogridPack,
    "microgrid_plan_comparison": MicrogridPlanComparisonPack,
    "ev_vehicle": EVVehiclePack,
    "semiconductor_euv": SemiconductorEUVPack,
    "orbital_satellite": OrbitalSatellitePack,
    "electromagnetics": ElectromagneticsPack,
    "genetics_healthcare": GeneticsHealthcarePack,
    "human_physiology_cardio": HumanPhysiologyPack,
    "psychology_cognitive_dynamics": PsychologyCognitivePack,
    "urban_grid_supply_chain": UrbanInfrastructurePack,
    "reliability_mechanics": ReliabilityMechanicsPack,
    "cfd_navier_stokes_2d": CFDNavierStokes2DPack,
    "structural_fea_2d": StructuralFEA2DPack,
    "aerodynamics_thermo": AerodynamicsThermoPack,
    "quantum_states": QuantumStatesPack,
    "molecular_quantum_chem": MolecularQuantumChemPack,
    "chemistry_kinetics_md": ChemistryKineticsMDPack,
    "biology_biophysics": BiologyBiophysicsPack,
    "circuits_technology": CircuitsTechnologyPack,
    "mathematics_verifier": MathematicsVerifierPack,
    "hypothesis_relativity": HypothesisRelativityPack,
    "virtual_company": VirtualCompanyPack,
}


def get_pack(pack_id: str) -> PhysicsPack:
    if pack_id not in PACK_REGISTRY:
        raise KeyError(f"Unknown pack '{pack_id}'. Available: {sorted(PACK_REGISTRY.keys())}")
    return PACK_REGISTRY[pack_id]()

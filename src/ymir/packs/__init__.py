"""Registry of all 14 installed Ymir Earth World scientific, engineering & economics packs."""

from ymir.engines.economics import VirtualCompanyPack
from ymir.kernel.pack_contract import PhysicsPack
from ymir.packs.aerodynamics_thermo import AerodynamicsThermoPack
from ymir.packs.battery import BatteryElectrochemPack
from ymir.packs.biology import BiologyBiophysicsPack
from ymir.packs.chemistry import ChemistryKineticsMDPack
from ymir.packs.circuits_tech import CircuitsTechnologyPack
from ymir.packs.earth_environment import EarthEnvironmentPack
from ymir.packs.electromagnetics import ElectromagneticsPack
from ymir.packs.energy_microgrid import EnergyMicrogridPack
from ymir.packs.ev_vehicle import EVVehiclePack
from ymir.packs.genetics_healthcare import GeneticsHealthcarePack
from ymir.packs.hypothesis_relativity import HypothesisRelativityPack
from ymir.packs.mathematics import MathematicsVerifierPack
from ymir.packs.orbital_satellite import OrbitalSatellitePack
from ymir.packs.quantum_states import QuantumStatesPack
from ymir.packs.reliability_mechanics import ReliabilityMechanicsPack
from ymir.packs.semiconductor_euv import SemiconductorEUVPack

PACK_REGISTRY: dict[str, type[PhysicsPack]] = {
    "earth_environment": EarthEnvironmentPack,
    "battery_electrochem": BatteryElectrochemPack,
    "energy_microgrid": EnergyMicrogridPack,
    "ev_vehicle": EVVehiclePack,
    "semiconductor_euv": SemiconductorEUVPack,
    "orbital_satellite": OrbitalSatellitePack,
    "electromagnetics": ElectromagneticsPack,
    "genetics_healthcare": GeneticsHealthcarePack,
    "reliability_mechanics": ReliabilityMechanicsPack,
    "aerodynamics_thermo": AerodynamicsThermoPack,
    "quantum_states": QuantumStatesPack,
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

# Ymir World — Virtual R&D Operating System

**Fail virtually, ship once.**
*An interactive 3D scientific world backed by real numerical solvers, an append-only Claim Ledger, a public Reality-Gap Meter, Virtual Company economics, and tamper-evident Proof Packs.*

## Core Guarantee
**The AI never authors a number.** Every numeric claim is produced by a real scientific solver, a cited physical constant (`pint` units + uncertainty), or a timestamped empirical dataset—verified against conservation, convergence, and validity-envelope checks, then hashed (SHA-256) into an immutable SQLite Claim Ledger.

## Installed Scientific Packs (17 Real Solvers)
- **Energy & Electrochemistry:** `battery_electrochem` (PyBaMM SPM + coupled Arrhenius/SEI ageing + NASA PCoE B0005 anchor), `energy_microgrid` (`pvlib` solar irradiance, Faiman thermal derating, 720-hour harsh-grid/cloudy-blackout/diesel dispatch)
- **Earth & Aerospace:** `earth_environment` (ISA-1976 hydrostatic atmosphere, Magnus-Tetens psychrometrics, optional live Open-Meteo & FX feeds), `orbital_satellite` (Keplerian LEO, J2 Sun-Synchronous inclination, eclipse power budget, Tsiolkovsky launch mass ratio), `aerodynamics_thermo` (Prandtl-Glauert finite-wing lift/drag, Sutherland air viscosity, Brayton vs Carnot thermodynamic cycle)
- **Technology, Vehicles & Foundries:** `ev_vehicle` (RK45 0–100 km/h dynamics, ISA aerodynamic drag, thermal range, 10-year battery ageing, BOM cost), `semiconductor_euv` (13.5 nm Rayleigh CD/DOF, High-NA 0.55, Poisson photon shot-noise LER, Mo/Si Bragg mirror throughput, Murphy wafer yield & good-die cost), `reliability_mechanics` (Crank-Nicolson 1D transient heat PDE, RK45 JESD22-B111 drop shock, Coffin-Manson/Norris-Landzberg/Peck/Weibull), `circuits_technology` (RK45 RLC transient + MOSFET conduction/switching thermal loss)
- **Quantum, Electromagnetics, Chemistry, Biology & Math:** `quantum_states` (SciPy 601-point Schrödinger eigenstates, exact tunneling unitarity, transmon qubit $T_1/T_2$), `electromagnetics` (1D Yee FDTD Maxwell wave propagation, Fresnel Poynting conservation, copper skin depth, Friis RF link), `chemistry_kinetics_md` (Symplectic Velocity-Verlet Lennard-Jones Molecular Dynamics + Radau stiff thermochemical kinetics), `biology_biophysics` (civilian FAST-PETase enzyme kinetics/denaturation + Hodgkin-Huxley 1952 action potential), `genetics_healthcare` (civilian two-compartment clinical PK/PD + diploid selection genetics + diagnostic primer $T_m$), `mathematics_verifier` (SymPy exact closed-form ODE theorem proof + Richardson convergence order)
- **Economics & Hypothesis Worlds:** `virtual_company` (1,000-trial Monte Carlo CAPEX/OPEX/FX/LCOE & bankability verdict), `hypothesis_relativity` (striped `HYPOTHESIS` world — never `CALIBRATED` — relativistic shielding + 2nd-Law Carnot perpetual-motion rejector)

## Quick Start

```powershell
# 1. Install Python 3.11 scientific solvers
uv sync --python 3.11

# 2. Run the full verification, conservation & tamper test suite
uv run pytest -v

# 3. Launch Ymir World (Unified FastAPI + 3D WebGL Mission Control)
uv run uvicorn ymir.api.server:app --host 127.0.0.1 --port 8000
# Open http://127.0.0.1:8000
```

## CLI & Independent Proof Pack Verification
```powershell
uv run ymir run ev_vehicle --spec '{"location_id":"lagos","cd":0.20}' --export
uv run ymir verify exports/<run_id>_proofpack.json
uv run ymir anchors
```

## External AI Agent Connectors (MCP / REST)
- Tool manifest: `GET /api/agents/tools`
- Governed solver execution: `POST /api/agents/call`
- Live multi-agent mission stream: `WS /ws/mission/{mission}`

## Safety & Governance
Civilian tiers (`T0–T2`) enforce hard **"not installed"** blocks on weapons, CBRN, explosives/energetics, and pathogen/toxin enhancement at the kernel level, logged to an immutable audit table.

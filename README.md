# Ymir World — Physics-First Real-World Digital Twin & Virtual R&D OS

**Fail virtually, ship once.**
*An interactive 1:1 meter 3D real-world district twin and scientific R&D operating system backed by 23 real numerical solvers, an append-only SHA-256 Claim Ledger, a public Reality-Gap Meter, Multi-Scale Coupled Physics DAGs, Live HIL/IoT Telemetry, EPC Quote Underwriting, and tamper-evident Proof Packs.*

See [Ymir World completion criteria](docs/WORLD_SCOPE.md) for the full scope and the evidence required to expand coverage beyond the reference district.

## Core Guarantee
**The AI never authors a number.** Every numeric claim is produced by a real scientific solver, a cited physical constant (`pint` units + uncertainty), or a timestamped empirical dataset—verified against conservation, convergence, and validity-envelope checks, then hashed (SHA-256) into an append-only Claim Ledger (SQLite WAL or PostgreSQL 16).

## Featured Playable Real-World 3D District (v1.0)
- **San Francisco Embarcadero & Ferry Building District (`37.7953° N, 122.3942° W`)** built at true **1:1 meter scale**:
  - **Real Source Data:** OpenStreetMap 3D building footprints & multi-tier `building:part` silhouettes (143 tiers including the 9-tier 74.7 m Ferry Building Clock Tower, 18-tier stepped Hyatt Regency pyramid, One Market Plaza twin towers, Embarcadero Center 4, and the 1889 mansard-roofed Audiffred Building), 162 typed streets, 21 F-Market streetcar tracks, 14 waterfront piers, 184 mapped street trees, Copernicus GLO-90 DEM elevation grid, ESRI World Imagery aerial orthophoto, and live Open-Meteo weather.
  - **Properly Licensed PBR Materials:** CC0 1.0 Poly Haven PBR textures (Colusa sandstone, historic brick, asphalt, worn concrete, plaza pavers, coastal daylight HDRI) + original procedural architectural facade, live clock-face, night-window, and San Francisco Bay water shaders.
  - **Ground-Level Immersion:** Eye-level (`1.65 m`) WASD walking with building collision & stride footsteps, continuous guided 260 m walkthrough tour, live WebM walkthrough recording, moving Embarcadero vehicles, historic F-Market streetcars, walking pedestrians, and Bay ferry traffic.
  - **Day/Night & Weather (Sight + 3D Spatial Sound):** Dynamic sky dome, sun shadows, wet reflective rain pavement, coastal marine fog, illuminated night skyline & streetlights, coupled to 100% original procedural WebAudio HRTF 3D spatial sound (Bay surf, foghorn, streetcar bell, rain patter, wet tires, BESS 120 Hz transformer hum, footsteps).
  - **Inspectable In-Scene Solver Stations:** Click (or press `E` near) the **Ferry Plaza Solar Canopy & LFP BESS Substation** (`energy_microgrid` + `battery_electrochem`), **Embarcadero 6-Bus Switchgear** (`urban_grid_supply_chain`), or **Bayfront Coastal Airflow Mast** (`cfd_navier_stokes_2d`) to solve live physics in-scene and open full analytics & Claim Ledger provenance in one click.
  - **Global Real Earth:** Search any city/GPS coordinates or click anywhere on the 3D Globe to fetch live Overpass 3D buildings, streets, DEM elevation, Open-Meteo weather, and ESRI imagery.
  - See [docs/REAL_DISTRICT_BENCHMARK.md](docs/REAL_DISTRICT_BENCHMARK.md) for continuous walkthrough recording, side-by-side real reference comparisons, measured PC hardware FPS, and explicit approximation labels.

## Installed Scientific Solver Packs (23 Real Solvers)
- **Energy & Electrochemistry:** `battery_electrochem` (PyBaMM SPM + coupled Arrhenius/SEI ageing + NASA PCoE B0005 anchor), `energy_microgrid` (`pvlib` solar irradiance, Faiman thermal derating, 720-hour cloudy-blackout/grid/diesel dispatch)
- **Earth, Aerospace & Continuum Mechanics:** `earth_environment` (ISA-1976 atmosphere, Magnus-Tetens psychrometrics, live Open-Meteo & FX), `orbital_satellite` (Keplerian LEO, J2 SSO, ISS anchor), `aerodynamics_thermo` (Prandtl-Glauert finite-wing lift/drag, Brayton/Carnot), `cfd_navier_stokes_2d` (2D staggered-MAC Chorin Navier-Stokes projection + Ghia 1982 Re=100 anchor), `structural_fea_2d` (2D plane-stress Q4 FEM + Timoshenko analytical cantilever anchor)
- **Technology, Vehicles, Foundries & Infrastructure:** `ev_vehicle` (RK45 0–100 dynamics, thermal range, 10-year ageing), `semiconductor_euv` (13.5 nm High-NA Rayleigh CD/DOF, shot-noise LER, Murphy wafer yield), `reliability_mechanics` (Crank-Nicolson heat PDE, RK45 JESD22-B111 drop shock, Weibull), `circuits_technology` (RK45 RLC transient + MOSFET thermal), `urban_grid_supply_chain` (SciPy HiGHS 6-Bus DC Optimal Power Flow + N-1 contingency + Bullwhip supply chain)
- **Quantum, Chemistry, Biology, Physiology, Psychology & Math:** `quantum_states` (601-pt Schrödinger eigenstates, tunneling unitarity, transmon T1/T2), `molecular_quantum_chem` (ab-initio STO-3G Restricted Hartree-Fock SCF + Szabo-Ostlund anchor), `electromagnetics` (1D Yee FDTD Maxwell wave + Fresnel conservation), `chemistry_kinetics_md` (Symplectic Velocity-Verlet Lennard-Jones MD + Radau stiff kinetics), `biology_biophysics` (FAST-PETase + Hodgkin-Huxley 1952 action potential), `genetics_healthcare` (2-compartment clinical PK/PD + diploid genetics), `human_physiology_cardio` (Windkessel arterial BP + West high-altitude PaO2 anchor), `psychology_cognitive_dynamics` (Ratcliff 1978 DDM + Kahneman-Tversky Prospect Theory + Rescorla-Wagner + Bass diffusion), `mathematics_verifier` (SymPy exact ODE proof + Richardson convergence)
- **Economics & Hypothesis Worlds:** `virtual_company` (1,000-trial Monte Carlo CAPEX/OPEX/FX/LCOE & EPC Quote Underwriting), `hypothesis_relativity` (striped `HYPOTHESIS` world — never `CALIBRATED` — relativistic shielding + Carnot rejector)

## Quick Start

```powershell
# 1. Install Python 3.11 scientific solvers
uv sync --python 3.11

# 2. Run lint and full verification, conservation, API & tamper test suite
uv run ruff check src tests
uv run pytest -v -p no:cacheprovider

# 3. Build frontend (optional — prebuilt bundle in web/dist)
cd web && npm run build && cd ..

# 4. Launch Ymir World (Unified FastAPI + 1:1 Meter 3D Real District Mission Control)
uv run uvicorn ymir.api.server:app --host 127.0.0.1 --port 8000
# Open http://127.0.0.1:8000
```

## CLI & Independent Proof Pack Verification
```powershell
uv run ymir run ev_vehicle --spec '{"location_id":"london","cd":0.20}' --export
uv run ymir verify exports/<run_id>_proofpack.json
uv run ymir anchors
```

## External AI Agent Connectors (MCP / REST)
- Tool manifest (27 governed tools): `GET /api/agents/tools`
- Governed solver execution: `POST /api/agents/call`
- Live multi-agent mission stream: `WS /ws/mission/{mission}`

## Safety & Governance
Civilian tiers (`T0–T2`) enforce hard **"not installed"** blocks on weapons, CBRN, explosives/energetics, and pathogen/toxin enhancement at the kernel level, logged to an immutable audit table.

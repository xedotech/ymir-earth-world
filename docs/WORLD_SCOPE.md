# Ymir World completion criteria

Ymir World is an Earth twin people can enter and explore, with geographic, sensory, and scientific fidelity. The full-world goal includes the places, natural processes, materials, machines, infrastructure, living systems, and human activity relevant to an advertised use case. Each release must state its geographic coverage, time range, supported experiments, and uncertainty.

## Current evidence

The release ships six contract-validated real-world districts spanning all six inhabited continents (`sf_embarcadero`, `london_southbank`, `tokyo_shibuya`, `lagos_victoria_island`, `sydney_harbour` with 200 buildings / 180 roads, and `saopaulo_paulista` with 200 buildings / 91 roads), nineteen inspectable solver stations across eight physics/engineering/biology domains (microgrid PV/BESS, battery ageing, 6-bus DC-OPF, 2D CFD, Q4 structural FEA, aerodynamics/Brayton thermo, 3.5 GHz 5G Yee FDTD, and ISO 9920 cardiopulmonary physiology) backed by all 23 numerical packs ([SCIENTIFIC_COVERAGE.md](SCIENTIFIC_COVERAGE.md)), 4 coupled multi-scale DAGs verified across all six continents (`tests/test_coupled_multiscale.py`), 12 seeded blind Reality-Gap Anchors, tamper-evident Proof Pack round-trip checks, automated provenance/outage/transition checks for generic coordinates (`tests/test_earth_twin_provenance.py`, `tests/test_district_contract.py`), six bespoke enterable landmark interiors plus universal click-to-enter Sky-Lobby & MEP Engineering Floors for any OSM building (wired to live `PV Microgrid`, `Structural FEA`, and `HVAC / Comfort` solvers), a physics-coupled Drivable Fastback EV mode (`Drive EV [V]` with smart open-road spawn, Chase/Hood cam `[C]`, dynamic night headlights `[L]`, horn `[H]`, drivetrain spatial WebAudio, Copernicus DEM grade gravity, and RK45 `ev_vehicle` verification), and localhost-only Cesium ion Google Photorealistic 3D Tiles with Eye-Height Street Walk (`Walk (F)`), Skyline/Street Plaza presets, and HRTF spatial WebAudio alongside the walkable CC0 PBR + OSM fallback scenes. Geometry, photogrammetry, procedural sounds, and solver benchmarks establish different properties; procedurally generated Sky-Lobbies are stylized MEP floors rather than private-interior scans, non-curated places depend on upstream OSM/Open-Meteo coverage, and Google Photorealistic 3D Tiles remain outer photogrammetry shells without enterable interiors.

## Acceptance criteria

| Scope | Evidence required before claiming coverage |
| --- | --- |
| Geography and time | A location and date resolve consistently across terrain, features, weather, and solver inputs. Origin, resolution, capture time, license, and gaps are inspectable. Validation includes dense cities, sparse areas, coastlines, and missing upstream coverage. |
| Visual and sensory experience | Continuous eye-level routes match paired reference views for recognizable landmarks, scale, materials, lighting, and occlusion. Movement, collision, sound, and environmental changes work in the same mode. Measure frame time and streaming delays on named hardware. Judge visual quality against reference footage and the project's stated quality target. |
| Physics and materials | Every supported regime has explicit units, sources, validity limits, numerical checks, and independent measured or analytical references. Compare coupled runs with data and report uncertainty. Scope claims to those regimes and reference conditions. |
| Machines, equipment, and infrastructure | Recognizable assets link to versioned specs, operating data, and experiments. Include component behavior and system interactions. Distinguish measured operation, simulations, and proposed designs. |
| Biology and human systems | Document the physiological or behavioral phenomena each model covers and its calibration data, validity limits, and uncertainty. Keep evaluation within the repository's governed scientific scope. |
| Evidence and release | Reproduce selected experiments, check exports and ledger provenance, test offline and degraded paths, and rerun the end-to-end suite on the exact release. Verify deployment, usage capacity, data licensing, access control, backups, and restore on the target environment. |

## Sequence for broadening coverage

1. Make generic location loading reliable and inspectable. Test mapped geometry, empty results, outages, partial responses, and transitions between nearby places.
2. Reproduce the reference district's route, sourcing, and experiment workflow in districts with materially different geography and data availability. Use this replication to establish the ingestion and validation contract.
3. Bring street-level capture and movement into the high-fidelity viewport. Compare it with the curated scene and paired source references on the target hardware.
4. Extend the model and asset libraries with documented use cases, then validate coupled behavior at each supported scale. Increase coverage as new data and benchmarks pass the same checks.
5. Verify a release from a clean checkout on the target infrastructure with the declared coverage and licensed assets.

Keep the goal open until the supported coverage and experience meet the agreed scope. Report unknown coverage explicitly and match public claims to the verified build.

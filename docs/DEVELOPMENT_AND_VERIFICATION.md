# Ymir World development and verification

Ymir World should let people enter recognizable places, inspect the systems around them, and build and compare changes using models they can reproduce. The intended scope includes Earth, industrial systems, technology, mathematics, science, construction, and medicine. [World scope and release gates](WORLD_SCOPE.md) define how to measure coverage across geography, time, resolution, and validated uses.

## Build on the current world

Use the existing district viewer, solver registry, Claim Ledger, and Proof Pack exports as working foundations. Replace individual components when a measured performance, fidelity, or verification gap warrants it. Keep public reference material, measured site state, simulated state, and proposed changes distinct in the model and in the viewer.

| Workstream | Next deliverable | Evidence required |
| --- | --- | --- |
| Reusable plans | Link charging and storage revisions to a site and compare them against the same baseline. Add explicit upstream update previews and preserve previous revisions. | Two independently maintained plans can be combined in a clean browser session. A second user can rerun both cases from an export. Adopting an update produces a new result tied to its inputs. |
| Embodied Earth | Establish a reference route in a dense city, then repeat in contrasting coastal and lower-detail settings. | Paired ground-level reference views, known survey control points, collision and traversal checks, and frame and load measurements on specified hardware. |
| Industry and construction | Connect site geometry and equipment specifications to energy, structural, thermal, and hydraulic models. | Declared scenario envelopes, withheld field measurements, independent error estimates, and conservation or convergence checks. Distinguish calculated outcomes from field validation. |
| Mathematics and technology | Add versioned benchmarks for numerical methods and subsystem models, then test their connections. | Known-answer cases, sensitivity checks, verified units at interfaces, and repeatable benchmark output across supported platforms. |
| Medicine and biology | Start with a defined educational use case in healthy-adult physiology. Expand coverage through evidence and independent domain review. | A declared purpose and population, independent measured references, accuracy and uncertainty reporting, and explicit limits of applicability. Clinical use needs its own evidence and governance. |
| Release and operations | Produce an evidence manifest from an exact revision and run a clean deployment and restore. | Browser journey tests, solver replay, authorization checks, data-provider outage tests, supported migration and rollback, backup restore, and load measurements. |

The microgrid comparison uses modeled site demand and weather. Baseline and combined cases start at the same state of charge percentage, so a larger battery starts with more stored energy. Peak import refers to an hourly average under the modeled grid and diesel assumptions. Keep those assumptions visible and validate against measured site dispatch before making claims about field accuracy. The current workflow uses portable plan JSON and content hashes. An imported revision can be previewed against the active plans using the same canonical site assumptions and solver version. Adoption is explicit, and both cases have Proof Packs. A maintained plan catalogue and cross-user version subscriptions remain open.

The local San Francisco browser check exercised the starter plans, a charging schedule edit, and an imported charging revision. The baseline remained 1,950 kWh over 30 modeled days. Combined demand was 2,166, 2,382, and 2,598 kWh respectively as charging increased from one to three hours per day at 7.2 kW. All three exported Proof Packs reproduced the observed revisions and results. The web CI gate now runs the Node test suite before the production build. [Comparison tests](../tests/test_microgrid_plan_comparison.py) · [CI workflow](../.github/workflows/ci.yml)

## Keep the world portable

- Give each place and asset a stable identifier that survives source refreshes. Record source version, capture time, coverage, license, coordinate reference, vertical datum, and epoch for each spatial layer. Use a presentation format suited to the geometry without letting its renderer define the physical state. [OGC 3D Tiles](https://docs.ogc.org/cs/22-025r4/22-025r4.html)
- Keep solver interfaces versioned and typed. Pin executable models, input schemas, units, dataset checksums, and dependencies for each replay. Evaluate FMI where a co-simulation boundary needs to interoperate with an external solver. [FMI 3.0](https://fmi-standard.org/docs/3.0/)
- Separate numerical agreement, field calibration, and author attestation. The current verifier checks the manifest and rerun hashes and compares the displayed claim statements, values, and units with the rerun. Trusted signatures and a runtime inventory remain separate work. Match calibration to the solver version, intended use, dataset, and validity envelope as well as pack ID. [W3C PROV](https://www.w3.org/TR/prov-o/)
- Maintain a documented verification and evidence process for safe medical simulations as their intended use evolves. [FDA computational modeling credibility guidance](https://www.fda.gov/regulatory-information/search-fda-guidance-documents/assessing-credibility-computational-modeling-and-simulation-medical-device-submissions)
- Expand coverage in measured increments. Keep a machine-readable record of which places, dates, assets, resolutions, and scientific claims each release can support. Show the source and coverage directly in the app.

## Build a network of reusable work

A person should get value by running a plan on their own site before a community exists. When they link two plans, preserve their content digests, units, required site inputs, and upstream identities. Show what accepting a later revision would change in the destination case. Track cross-author reuse and accepted upstream updates as the evidence that participation improves the product.

## Work allocation

Give GPT‑6.2 Sol narrow implementation, research, and test-review assignments at medium reasoning by default. Use Terra at high reasoning for screens and reference imagery, with higher effort when a visual discrepancy changes a release decision. Assign clear file ownership and deliverable checks. The orchestrator owns integration, source decisions, and verification of the exact running build.

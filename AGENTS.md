# AGENTS.md — Ymir Labs Earth World

## Mission
Build a physics-first virtual R&D world ("Fail virtually, ship once").
**The language model never authors a number.** Every numeric output must come from a solver, a cited physical constant, or a timestamped real-world dataset, tracked through the append-only Claim Ledger.

## Non-Negotiable Hard Rules
1. All physical quantities carry explicit `pint` units and uncertainty bounds across module boundaries.
2. No hard-coded physical constants or material values outside `src/ymir/engines/matter/` (every entry cites its source and uncertainty).
3. Every physics pack implements the 4-function Pack Contract (`build_input`, `run`, `parse`, `checks`) and ships with:
   - a known-answer analytical or published benchmark test,
   - a numerical convergence or conservation check,
   - a declared validity envelope (refuse or flag out-of-domain requests — never silently extrapolate),
   - an honest reality-gap status (`NOT_YET_CALIBRATED` until matched against measured data).
4. Never edit a verification test to make broken physics pass.
5. Hard safety blocks on T0–T2 are "not installed" — zero weapons, explosives/energetics, pathogens/toxins, or targeting/fire-control packs exist in this repo.
6. Hypothesis worlds are strictly stamped `HYPOTHESIS` and can never earn a `CALIBRATED` badge.

"""Anchor/replay order must not change the CFD estimate for a fixed numerical run."""

import numpy as np

from ymir.packs.cfd_navier_stokes_2d import (
    _CFD_STEADY_CACHE,
    CFDNavierStokes2DPack,
    _solve_lid_driven_cavity,
    run_ghia_1982_anchor_prediction,
)


def test_anchor_cache_never_changes_pack_run_hash():
    pack = CFDNavierStokes2DPack()
    assert pack.solver_version.endswith("-v2")
    _CFD_STEADY_CACHE.clear()
    cold = pack.execute({"reynolds_number": 100.0})
    _CFD_STEADY_CACHE.clear()
    run_ghia_1982_anchor_prediction()
    warm = pack.execute({"reynolds_number": 100.0})
    assert cold.run_id == warm.run_id
    assert cold.outputs_sha256 == warm.outputs_sha256
    assert cold.series == warm.series


def test_steady_cache_includes_horizon_and_exact_reynolds():
    _CFD_STEADY_CACHE.clear()
    a = _solve_lid_driven_cavity(100.001, n=15, n_steps=4)
    b = _solve_lid_driven_cavity(100.004, n=15, n_steps=4)
    c = _solve_lid_driven_cavity(100.001, n=15, n_steps=6)
    assert a["steps"] == b["steps"] == 4
    assert c["steps"] == 6
    assert not np.array_equal(a["u_cc"], b["u_cc"])
    assert not np.array_equal(a["u_cc"], c["u_cc"])

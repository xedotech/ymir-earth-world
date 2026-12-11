"""Matrix oracle, order-sensitive fixture, bounded topology cache and force scaling."""
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from ymir.packs.structural_fea_2d import (
    _assemble_q4_csc,
    _q4_assembly_pattern,
    _solve_cantilever_q4_fem,
)


def _dense_reference(nx, ny, ke):
    n = 2 * (nx + 1) * (ny + 1)
    out = np.zeros((n, n))
    for ey in range(ny):
        for ex in range(nx):
            nodes = [(ex, ey), (ex + 1, ey), (ex + 1, ey + 1), (ex, ey + 1)]
            dofs = [2 * (y * (nx + 1) + x) + c for x, y in nodes for c in range(2)]
            for a, row in enumerate(dofs):
                for b, col in enumerate(dofs):
                    out[row, col] += ke[a, b]
    return out


def test_repeated_slot_and_cancellation_match_independent_scalar_dense_reference():
    rng = np.random.default_rng(91462)
    matrix = rng.normal(size=(8, 8))
    matrix[0, 0], matrix[2, 2], matrix[4, 4], matrix[6, 6] = 1e16, -1e16, 1.0, 2.0
    for nx, ny in ((1, 1), (3, 2), (2, 4), (12, 7)):
        for ke in (matrix, np.zeros((8, 8)), matrix.T):
            _, got = _assemble_q4_csc(nx, ny, ke)
            ref = _dense_reference(nx, ny, ke)
            assert np.array_equal(got.toarray(), ref)
            assert got.has_canonical_format
            assert got.nnz == np.count_nonzero(ref)


def test_topology_is_immutable_and_numeric_matrix_cannot_contaminate_next_solve():
    a = np.eye(8)
    pattern = _q4_assembly_pattern(5, 3)
    assert not any(x.flags.writeable for x in pattern)
    _, square = _assemble_q4_csc(5, 3, a)
    square.data[:] = -1000
    _, square = _assemble_q4_csc(5, 3, a)
    assert np.array_equal(square.toarray(), _dense_reference(5, 3, a))
    for k in range(9):
        _q4_assembly_pattern(k + 1, 2)
    assert _q4_assembly_pattern.cache_info().currsize <= 8


def test_concurrent_mesh_readers_do_not_mix_materials():
    def solve(scale):
        return _assemble_q4_csc(6, 4, np.eye(8) * scale)[1].toarray()
    with ThreadPoolExecutor(max_workers=3) as pool:
        values = list(pool.map(solve, (1., 2., 3., 2., 1.)))
    ref = _dense_reference(6, 4, np.eye(8))
    assert all(np.array_equal(v, ref*s) for v, s in zip(values, (1., 2., 3., 2., 1.)))


def test_linear_governing_equation_scaling_not_a_field_accuracy_claim():
    def run(force):
        return _solve_cantilever_q4_fem(1.2, .12, .025, force, 69e9, .33, 10, 4)
    base, double = run(4500), run(9000)
    for key in ("tip_defl_mm", "max_vm_MPa"):
        assert np.isclose(double[key], 2*base[key], rtol=1e-10)
    assert np.isclose(double["strain_energy_J"], 4*base["strain_energy_J"], rtol=1e-10)

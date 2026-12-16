"""Exact synthetic layout examples and representative district checks."""

import json
from pathlib import Path

import pytest

from ymir.engines.roof_geometry import layout_slots

RECT = [[0, 0], [9, 0], [9, 7], [0, 7]]


def slots(poly=RECT, **overrides):
    return layout_slots(
        poly,
        **{
            "width_m": 2,
            "length_m": 1,
            "clearance_m": 1,
            "gap_m": 0.5,
            "rotate": False,
            **overrides,
        },
    )


def test_analytical_count_centering_order_and_rotation():
    # 7 by 5 usable. Three widths fit exactly and three lengths leave 1 m.
    expected = [[x, z] for z in (2, 3.5, 5) for x in (2, 4.5, 7)]
    assert slots() == expected
    assert slots(RECT + [RECT[0]]) == expected
    assert slots(RECT[::-1]) == expected
    assert slots(RECT[2:] + RECT[:2]) == expected
    assert slots(rotate=True) == [[x, z] for z in (2.25, 4.75) for x in (1.5, 3, 4.5, 6, 7.5)]
    assert slots(clearance_m=4) == []


def test_decimal_grid_touching_boundary_and_zero_gap():
    footprint = [[-0.3, -0.1], [0.3, -0.1], [0.3, 0.1], [-0.3, 0.1]]
    assert slots(footprint, width_m=0.2, length_m=0.2, gap_m=0, clearance_m=0) == [
        [-0.2, 0],
        [0, 0],
        [0.2, 0],
    ]
    assert slots(footprint, width_m=0.2, length_m=0.2, gap_m=0, clearance_m=0.0001) == []


def test_narrow_notch_misses_both_center_and_corners():
    # The notch enters only the left half of the central top module.
    poly = [[0, 0], [6, 0], [6, 4], [2.5, 4], [2.5, 3.5], [2.25, 3.5], [2.25, 4], [0, 4]]
    assert slots(poly, length_m=2, clearance_m=0, gap_m=0) == [
        [1, 1],
        [3, 1],
        [5, 1],
        [1, 3],
        [5, 3],
    ]
    # The notch hits only the expanded clearance rectangle here.
    assert slots(poly, width_m=4, length_m=2, clearance_m=1) == []


def test_diagonal_cut_and_boundary_tangency():
    # A 2x2 module fits the triangle iff its far corner has x+z <= 6.
    triangle = [[0, 0], [6, 0], [0, 6]]
    assert slots(triangle, length_m=2, clearance_m=0, gap_m=0) == [[1, 1], [3, 1], [1, 3]]


@pytest.mark.parametrize(
    "poly",
    [
        [],
        [[0, 0], [1, 0], [2, 0]],
        [[1, 0], [2, 0], [2, 0], [1, 1]],
        [[0, 0], [4, 0], [3, 0], [3, 4], [0, 4]],  # immediate overlap
        [[0, 0], [5, 3], [0, 4], [3, 0]],  # self-intersection with nonzero area
        [[0, 0], [4, 0], [4, 4], [2, 0], [0, 4]],  # nonadjacent edge tangency
        RECT + [[0, 0], [2, 2], [2, 3], [3, 2], [2, 2], [0, 0]],  # retraced hole
        RECT + [[1, float("nan")]],
        RECT + [[float("inf"), 1]],
        RECT + [[True, 0]],
        RECT + [[0]],
        RECT + [[0, 1, 2]],
        [RECT],
        [[i, i] for i in range(258)],
    ],
)
def test_invalid_boundaries_fail_closed(poly):
    with pytest.raises(ValueError):
        slots(poly)


@pytest.mark.parametrize(
    "overrides",
    [
        {"width_m": 0},
        {"length_m": -2},
        {"clearance_m": -1},
        {"gap_m": -0.1},
        {"rotate": 1},
        {"width_m": True},
        {"length_m": float("nan")},
        {"gap_m": float("inf")},
    ],
)
def test_invalid_parameters(overrides):
    with pytest.raises(ValueError):
        slots(**overrides)


def test_refuses_excess_work_instead_of_truncating():
    with pytest.raises(ValueError, match="candidate"):
        slots(width_m=0.001, length_m=0.001, gap_m=0)
    with pytest.raises(ValueError, match="module limit"):
        slots(width_m=0.05, length_m=0.05, gap_m=0)


def test_district_examples_are_reproducible():
    root = Path(__file__).resolve().parents[1] / "src" / "ymir" / "data"
    for district in ("lagos_victoria_island", "sf_embarcadero"):
        data = json.loads((root / f"{district}_district.json").read_bytes())
        ring = next(b["polygon_m"] for b in data["buildings"] if b["roof_shape"] == "flat")
        centers = slots(ring)
        assert centers and centers == slots(ring[::-1])

"""Deterministic, axis-aligned packing on a simple flat roof ring in local metres.

Design inputs are exact decimal metre magnitudes supplied by the caller. Use
doubled integer coordinates internally, so contact tests, half-widths and
centering are exact. Convert centres to float only after checking containment.
A single ring cannot describe holes or obstacles. No inference of actual roof
condition, equipment clearances, structural feasibility or maximum capacity.
"""

from decimal import Decimal
from math import isfinite, lcm, ulp

Point = tuple[int, int]
Edge = tuple[Point, Point]
_MAX_VERTICES = 256
_MAX_CANDIDATES = 50_000
_MAX_SLOTS = 12_000


def _decimal(number: float) -> Decimal:
    if (
        type(number) not in (int, float)
        or (type(number) is int and number.bit_length() > 1023)
        or not isfinite(number)
    ):
        raise ValueError("Roof coordinates and dimensions must be finite numbers.")
    return Decimal(str(number))


def _cross(a: Point, b: Point, c: Point) -> int:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _intersects(a: Point, b: Point, c: Point, d: Point) -> bool:
    for axis in (0, 1):
        if max(a[axis], b[axis]) < min(c[axis], d[axis]) or max(c[axis], d[axis]) < min(
            a[axis], b[axis]
        ):
            return False
    return _cross(a, b, c) * _cross(a, b, d) <= 0 and _cross(c, d, a) * _cross(c, d, b) <= 0


def _edges(vertices: list[Point]) -> list[Edge]:
    if vertices[0] == vertices[-1]:
        vertices.pop()
    n = len(vertices)
    if not 3 <= n <= _MAX_VERTICES or len(set(vertices)) != n:
        raise ValueError("Expected a single roof ring with 3 to 256 distinct vertices.")
    edges = list(zip(vertices, vertices[1:] + vertices[:1], strict=True))
    if not sum(x * v - z * u for (x, z), (u, v) in edges):
        raise ValueError("The roof polygon has zero area.")
    for i, (a, b) in enumerate(edges):
        c = vertices[(i + 2) % n]
        if _cross(a, b, c) == 0 and sum((a[k] - b[k]) * (c[k] - b[k]) for k in (0, 1)) > 0:
            raise ValueError("The roof boundary doubles back on itself.")
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            if _intersects(a, b, *edges[j]):
                raise ValueError("The roof polygon intersects itself.")
    return edges


def _fits(x: int, z: int, hx: int, hz: int, row_edges: list[Edge]) -> bool:
    # An interior centre plus no boundary through the open rectangle proves
    # containment for a simple polygon, including a notch between the corners.
    inside = False
    for (x0, z0), (x1, z1) in row_edges:
        dx, dz = x1 - x0, z1 - z0
        signed = dx * (z - z0) - dz * (x - x0)
        if (z0 > z) != (z1 > z) and (signed > 0) == (dz > 0):
            inside = not inside
        # Separating axes of a rectangle and segment are x, z (filtered
        # per row), and the segment normal. Equality permits tangency.
        if max(x0, x1) <= x - hx or min(x0, x1) >= x + hx:
            continue
        if abs(signed) < abs(dx) * hz + abs(dz) * hx:
            return False
    return inside


def layout_slots(
    polygon_m: list[list[float]],
    *,
    width_m: float,
    length_m: float,
    clearance_m: float,
    gap_m: float,
    rotate: bool,
) -> list[list[float]]:
    """Return a centred grid of [x, z] centres in metres, sorted by z then x.

    Clearance expands each module on all four sides for the boundary test.
    Only the gap separates neighbouring modules. Rotation swaps x and z sizes.
    """
    if not isinstance(polygon_m, (list, tuple)) or not 3 <= len(polygon_m) <= _MAX_VERTICES + 1:
        raise ValueError("Expected a roof ring with 3 to 256 vertices and optional closure.")
    if not all(isinstance(p, (list, tuple)) and len(p) == 2 for p in polygon_m):
        raise ValueError("Each roof point requires two coordinates.")
    dimensions = [_decimal(v) for v in (width_m, length_m, clearance_m, gap_m)]
    if min(dimensions[:2]) <= 0 or min(dimensions[2:]) < 0 or type(rotate) is not bool:
        raise ValueError("Invalid module dimensions, clearance, gap or rotation.")
    values = [_decimal(v) for p in polygon_m for v in p]
    precision = max(ulp(float(v)) for v in values)
    if min(width_m, length_m) <= precision:
        raise ValueError("Module dimensions are too small for this coordinate precision.")
    ratios = [v.as_integer_ratio() for v in dimensions + values]
    # Double the common denominator to keep every possible half-step exact.
    scale = 2 * lcm(*(q for _, q in ratios))
    w, h, margin, gap, *coords = [p * (scale // q) for p, q in ratios]
    if rotate:
        w, h = h, w
    xs, zs = coords[::2], coords[1::2]
    edges = _edges(list(zip(xs, zs, strict=True)))
    pitch_x, pitch_z = w + gap, h + gap
    cols = (max(xs) - min(xs) - 2 * margin + gap) // pitch_x
    rows = (max(zs) - min(zs) - 2 * margin + gap) // pitch_z
    if min(cols, rows) < 1:
        return []
    if cols * rows > _MAX_CANDIDATES:
        raise ValueError("Roof layout exceeds the 50000 candidate grid budget.")
    start_x = (max(xs) + min(xs) - (cols - 1) * pitch_x) // 2
    start_z = (max(zs) + min(zs) - (rows - 1) * pitch_z) // 2
    hx, hz = w // 2 + margin, h // 2 + margin
    slots = []
    for row in range(rows):
        z = start_z + row * pitch_z
        active = [(a, b) for a, b in edges if max(a[1], b[1]) > z - hz and min(a[1], b[1]) < z + hz]
        for col in range(cols):
            x = start_x + col * pitch_x
            if _fits(x, z, hx, hz, active):
                if len(slots) >= _MAX_SLOTS:
                    raise ValueError("Roof layout exceeds the 12000 module limit.")
                slots.append([x / scale, z / scale])
    return slots

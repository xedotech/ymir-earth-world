"""Loopback comparison of geometry windows to full curated Ymir district data."""

import argparse
import json
import math
import statistics
from functools import cache
from itertools import pairwise
from urllib.parse import urlencode, urlsplit
from urllib.request import ProxyHandler, build_opener


def inside_polygon(x, z, points):
    hit = False
    for (px, pz), (qx, qz) in zip(points, points[1:] + points[:1], strict=True):
        if (pz > z) != (qz > z) and x < px + (qx - px) * (z - pz) / (qz - pz):
            hit = not hit
    return hit


def near_road(x, z, road):
    points = road["points_m"]
    for (px, pz), (qx, qz) in pairwise(points):
        dx, dz = qx - px, qz - pz
        norm = dx * dx + dz * dz
        f = max(0, min(1, ((x - px) * dx + (z - pz) * dz) / norm)) if norm else 0
        if math.hypot(x - (px + dx * f), z - (pz + dz * f)) <= road["width_m"] / 2:
            return True
    return False


def hits(x, z, source):
    return (
        tuple(b["id"] for b in source["buildings"] if inside_polygon(x, z, b["polygon_m"])),
        tuple(r["id"] for r in source["roads_typed"] if near_road(x, z, r)),
    )


def route_points(positions, step):
    for (x0, z0), (x1, z1) in pairwise(positions):
        samples = max(1, math.ceil(math.hypot(x1 - x0, z1 - z0) / 6))
        for n in range(samples + 1):
            t = n / samples
            yield (x0 + (x1 - x0) * t, z0 + (z1 - z0) * t), False
        for a, b in ((0, 1), (1, 0)):
            p, q = (x0, z0)[a], (x1, z1)[a]
            for g in range(math.ceil(min(p, q) / step), math.ceil(max(p, q) / step)):
                k = step * g
                if p != q and min(p, q) < k < max(p, q):
                    t = (k - p) / (q - p)
                    other = (x0, z0)[b] + ((x1, z1)[b] - (x0, z0)[b]) * t
                    for eps in (-.01, .01):
                        yield ((k + eps, other) if a == 0 else (other, k + eps)), True


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--api", required=True)
    args = p.parse_args()
    target = urlsplit(args.api)
    if not (target.scheme == "http" and target.hostname == "127.0.0.1" and target.port):
        p.error("Use the disposable local Ymir API, not a deployment.")
    opener = build_opener(ProxyHandler({}))

    def load(path, **query):
        with opener.open(args.api + path + ("?" + urlencode(query) if query else ""), timeout=25) as f:
            raw = f.read()
            return json.loads(raw), len(raw)

    out = {}
    for district in load("/api/earth/districts")[0]["districts"]:
        key = district["district_id"]
        base = "/api/earth/district-tiles/" + key
        info, manifest_bytes = load(base + "/manifest")
        source, full_bytes = load("/api/earth/site-twin", lat=district["lat"], lon=district["lon"])
        assert source["district_id"] == key and source["geometry_source"] == "curated_osm"
        step = info["tile_size_m"]
        west, north, east, south = info["tile_extent_inclusive_xz"]
        same_layers = {k: source[k] for k in info["layer_counts"]}
        geometry_bytes = len(json.dumps(same_layers, ensure_ascii=False, separators=(",", ":")).encode())

        @cache  # only the finite benchmark route, not a runtime client
        def get_window(x, z, base=base, version=info["version"], budget=info["max_json_bytes"]):
            w, size = load(base + "/window", version=version, x=x, z=z, ring=1)
            assert w["version"] == version and size <= budget
            return w, size

        probes = outside = seam = building_hits = road_hits = 0
        sizes = {}
        for (x, z), edge in route_points([w["pos_m"] for w in source["walk_route"]], step):
            tx, tz = math.floor(x / step), math.floor(z / step)
            if not (west <= tx <= east and north <= tz <= south):
                outside += 1
                continue
            w, size = get_window(tx, tz)
            sizes[(tx, tz)] = size
            expected = hits(x, z, source)
            assert hits(x, z, w) == expected, (key, x, z, edge)
            probes += 1
            seam += edge
            building_hits += bool(expected[0])
            road_hits += bool(expected[1])
        center, middle = get_window(0, 0)
        assert len(center["tiles"]) == 9
        out[key] = {
            "full_site_bytes_other_layers_included": full_bytes,
            "full_building_and_typed_road_json_bytes": geometry_bytes,
            "manifest_bytes": manifest_bytes,
            "central_3x3_window_bytes": middle,
            "walk_window_count": len(sizes),
            "walk_total_bytes_each_unique_window_once_plus_manifest": sum(sizes.values()) + manifest_bytes,
            "walk_window_median_bytes": statistics.median(sizes.values()),
            "walk_window_max_bytes": max(sizes.values()),
            "probes": probes,
            "seam_side_probes": seam,
            "outside_extent_samples_not_scored": outside,
            "with_polygon_hit": building_hits,
            "with_road_corridor_hit": road_hits,
        }
    print(json.dumps(out, sort_keys=True, indent=2))


if __name__ == "__main__":
    main()

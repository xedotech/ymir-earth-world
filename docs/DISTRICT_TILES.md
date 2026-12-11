# Curated district geometry windows

This is the first district streaming API slice. The current full-scene renderer and the existing site-twin endpoint are unchanged. Do not use this API as a complete scene, navigation mesh, physics surface, or field observation.

1. Read GET /api/earth/district-tiles/{district}/manifest for grid origin, frame, attribution, version and extent. It is available only for the packaged curated districts and does not fetch third-party data.
2. Read GET /api/earth/district-tiles/{district}/window?version=...&x=0&z=0&ring=1. Coordinates are integer cells in a fixed 96 m grid, +x east and +z south. A point's cell is floor(coordinate / 96). Ring 0 is one cell, ring 1 up to nine on the source extent.
3. Keep identity scoped by district, snapshot version, layer and source ID. Features crossing a cell boundary are emitted in full, once per window; IDs, complete source records and source order are unchanged across overlapping windows. The conservative index selects footprint envelopes and padded road-segment envelopes. It may include features which do not actually intersect a window.
4. A tile marked no_features_in_snapshot may be unmapped, not truly empty. An outside_snapshot_extent tile is unavailable. The footprint-layer extent is not a claim of completeness even inside its bounds. Terrain, imagery, untyped roads, props and physics are out of scope. On a stale version (409) reacquire the manifest instead of mixing old and new coordinates. On 413 request ring 0; if a single tile exceeds the budget, do not display it as empty. Response size is capped at 96 KiB of JSON before compression.

The snapshot version is a hash of the schema identifier, grid size and original snapshot bytes. It is immutable for those bytes; do not use layer IDs as cross-version identity or reproject nearby districts into an assumed shared origin. Limits do not yet bound geometry object's JavaScript heap footprint, texture uploads, or collision tables in a browser.

## Reproduce

Run the API locally, then run scripts/benchmark_district_windows.py with --api http://127.0.0.1:8000. It compares unchanged full records and tests footprint containment and source road-width distance on walk-route chords, including both sides of sampled seams. These checks are on the raw geometry, not the current renderer's triangle mesh, procedural sidewalks, collision logic, or a city survey. The HTTP regression tests independently scan every cell in all six snapshot footprints against the original source.

## Loopback observations

Six packaged snapshots passed 345 raw-geometry probes, including 58 on either side of a seam. Each central 3×3 window was smaller than the identical two full geometry layers: London 56,571 versus 103,884 bytes; Lagos 16,216 versus 48,175 bytes. This is not a whole-walk bandwidth reduction. Fetching every unique overlapping walk window once, including the small manifest, used 202,895 bytes in London and 66,212 bytes in Lagos. Repeated records across different windows account for extra transfer; retain the full renderer until an exact overlap-aware loader is validated. No frame-time, real-world collision, or memory claim is made from these wire-byte counts.

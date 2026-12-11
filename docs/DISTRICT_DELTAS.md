# Overlap-aware curated geometry transport

The bounded windows remain the fallback. The additive /delta endpoint takes the same district, snapshot version, target x/z/ring, and the previous complete window's base_x, base_z, base_ring and base_membership. It returns either a smaller change set or the complete target, whichever is cheaper to encode. A delta echoes its exact parent and carries the target's normal tile coverage and ordered membership hash. A move never replaces the record for an ID retained within the same snapshot. Newly visible records are inserted at positions in the target source order; only absent IDs are removed.

The membership hash is SHA-256 of the compact UTF-8 JSON array [schema, district ID, snapshot version, center x/z array, ring, ordered building IDs, ordered typed-road IDs]. IDs refer to the curated snapshot identified by version. This authenticates neither coordinates nor transport against untrusted sources, and is not a scientific or geographic proof. Use the usual trusted same-origin HTTPS API (loopback in the tests).

The TypeScript DistrictWindowLoader bounds response bodies while reading, validates frame, version, parent, ordered membership and tile coverage before committing, and checks the size of its reconstructed JSON. It owns one accepted active window; unchanged records are immutable and shared with its prior accepted view during reconstruction. An obsolete completion cannot replace the newest selection. It retries a failed delta once as a complete window; if that also fails it reports the error without silently substituting the old window for the requested position. Refresh the manifest explicitly if its version changes. This does not bound browser heap or GPU allocations, and is not wired into default rendering.

## Acceptance check

Run the disposable local API. Compile web/src/districtWindows.ts as an ES module (target ES2022), then run Node with web/scripts/smoke_district_deltas.mjs, passing http://127.0.0.1:8000 and the compiled .mjs module path. The script drives both original walk-route chords and jumps/reversals, compares every accepted window with unmodified complete API responses, compares against full-layer and per-tile cache bytes, and checks stale, lost, out-of-order, over-budget and malformed responses. Counterbalanced local timings cover one Node client and a loopback API; the process CPU sample covers only the Node client. It is not a browser FPS, physical collision, terrain, or world-completeness benchmark.

## Results on the six packaged districts

84 accepted windows (36 walk transitions and 48 stress steps) matched the complete API reply, including records, order and coverage. Seven negative/recovery checks passed. The largest reserialized active window on the observed walk paths was 56,436 bytes; the separate 96 KiB response cap remained in force throughout.

Uncompressed JSON bytes, including the manifest for each streaming strategy:

| District | Delta walk | Each distinct overlapping window once | Each distinct one-cell reply once | One full geometry pair |
| --- | ---: | ---: | ---: | ---: |
| London | 80,514 | 203,243 | 79,116 | 103,330 |
| Lagos | 42,511 | 66,560 | 49,563 | 47,651 |
| San Francisco | 81,132 | 147,594 | 106,631 | 89,449 |
| Tokyo | 81,366 | 109,807 | 78,970 | 109,103 |
| Sydney | 62,480 | 73,511 | 75,482 | 122,513 |
| São Paulo | 53,732 | 79,943 | 78,802 | 110,600 |

The one/full geometry pair represents only building and typed-road data, encoded by the same Node process; not the full site response and no assumed network compression. Delta beat the one-cell cache in four districts, not in London or Tokyo. The one-cell baseline makes optimistic offline membership checks without charging for an extra source-order index. Counterbalanced timings were mixed: typical loopback medians were about 1.6–3.2 ms, with no general latency claim. Default rendering remains unchanged.

For the synthetic jump-and-revisit sequence, the one-active-window delta strategy sent more total data than retaining every distinct complete window in all six districts. For example, London used 188,729 versus 92,288 bytes. The comparison cache retains more than one window; an integration should choose a bounded reuse policy based on the actual navigation pattern, not assume deltas always win.

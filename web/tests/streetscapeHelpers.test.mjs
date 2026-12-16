import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeBuildingFacadeDoorAnchor,
  computeBuildingParapetSegments,
  computeRoadCurbSegments,
  computeTerrainAnchoredFoundationDrop,
  detectRoadIntersections,
  isExcludedFromGlbExport,
} from "../src/components/streetscapeHelpers.ts";

test("computeBuildingFacadeDoorAnchor returns street-facing outward normal for CCW polygon", () => {
  const ccwRect = [
    [-10, -10],
    [-10, 10],
    [10, 10],
    [10, -10],
  ];
  const anchor = computeBuildingFacadeDoorAnchor(ccwRect, [0, 0], [0, 28]);
  assert.ok(anchor, "Expected anchor on south street-facing facade");
  assert.ok(Math.abs(anchor.x - 0) < 1e-6);
  assert.ok(Math.abs(anchor.z - 10) < 1e-6);
  assert.ok(Math.abs(anchor.nx - 0) < 1e-6);
  assert.ok(anchor.nz > 0.99);
  assert.ok(Math.abs(Math.sin(anchor.yaw) - anchor.nx) < 1e-6);
  assert.ok(Math.abs(Math.cos(anchor.yaw) - anchor.nz) < 1e-6);
});

test("computeBuildingFacadeDoorAnchor is invariant to clockwise polygon winding", () => {
  const cwRect = [
    [-10, -10],
    [10, -10],
    [10, 10],
    [-10, 10],
  ];
  const anchor = computeBuildingFacadeDoorAnchor(cwRect, [0, 0], [28, 0]);
  assert.ok(anchor, "Expected anchor on east street-facing facade");
  assert.ok(Math.abs(anchor.x - 10) < 1e-6);
  assert.ok(Math.abs(anchor.z - 0) < 1e-6);
  assert.ok(anchor.nx > 0.99);
  assert.ok(Math.abs(anchor.nz) < 1e-6);
});

test("computeBuildingFacadeDoorAnchor skips narrow chamfer edges (< minEdgeLen)", () => {
  // Narrow 3 m chamfer closer to street at (10, 10) -> (12, 8); main facade edge [-10,10]->[10,10] (20 m) must win
  const chamfered = [
    [-10, -10],
    [-10, 10],
    [10, 10],
    [12, 8],
    [12, -10],
  ];
  const anchor = computeBuildingFacadeDoorAnchor(chamfered, [0, 0], [11, 22], 5.5);
  assert.ok(anchor);
  assert.ok(anchor.edgeLen >= 5.5);
  assert.ok(Math.abs(anchor.z - 10) < 1e-6);
  assert.ok(anchor.nz > 0.99);
});

test("detectRoadIntersections locates crossing vertices and emits unit road tangents", () => {
  const roads = [
    {
      highway: "primary",
      width_m: 14,
      points_m: [
        [-60, 0],
        [0, 0],
        [60, 0],
      ],
    },
    {
      highway: "secondary",
      width_m: 10,
      points_m: [
        [0.5, -50],
        [0.5, 0.5],
        [0.5, 50],
      ],
    },
  ];
  const anchors = detectRoadIntersections(roads, 42, 14, 165);
  assert.equal(anchors.length, 1);
  assert.ok(Math.hypot(anchors[0].x - 0.25, anchors[0].z - 0.25) < 1e-6);
  assert.ok(Math.abs(Math.hypot(anchors[0].roadDirX, anchors[0].roadDirZ) - 1.0) < 1e-9);
  assert.equal(anchors[0].roadWidthM, 14);
});

test("detectRoadIntersections enforces spacing deduplication and ignores isolated streets", () => {
  const roads = [
    {
      highway: "primary",
      width_m: 12,
      points_m: [
        [-80, 0],
        [0, 0],
        [20, 0],
        [80, 0],
      ],
    },
    {
      highway: "residential",
      width_m: 7,
      points_m: [
        [0, -40],
        [0, 0],
        [0, 40],
      ],
    },
    {
      highway: "secondary",
      width_m: 9,
      points_m: [
        [20, -40],
        [20, 0],
        [20, 40],
      ],
    },
    {
      highway: "tertiary",
      width_m: 8,
      points_m: [
        [100, 100],
        [130, 100],
      ],
    },
  ];
  const anchors = detectRoadIntersections(roads, 42, 14, 165);
  // Second crossing at x=20 is only 20 m from x=0 (< minSpacingM=42), and tertiary at (100,100) is isolated
  assert.equal(anchors.length, 1);
  assert.ok(Math.abs(anchors[0].x) < 1e-6);
});

test("computeRoadCurbSegments emits left/right curbs at width*0.5 + 0.18 split into <= maxChunkLenM chunks", () => {
  const roads = [
    {
      highway: "primary",
      width_m: 12,
      points_m: [
        [0, 0],
        [0, 24],
      ],
    },
  ];
  const segs = computeRoadCurbSegments(roads, 175, 12);
  // 24 m split into 2 chunks x 2 sides = 4 segments
  assert.equal(segs.length, 4);
  for (const s of segs) {
    assert.ok(s.len <= 12.0 + 1e-9);
    assert.ok(Math.abs(Math.abs(s.cx) - 6.18) < 1e-9, `Expected |cx|=6.18, got ${s.cx}`);
  }
});

test("computeRoadCurbSegments ignores pedestrian paths and clips outside maxRadiusM", () => {
  const roads = [
    {
      highway: "pedestrian",
      width_m: 6,
      points_m: [
        [0, 0],
        [0, 30],
      ],
    },
    {
      highway: "secondary",
      width_m: 10,
      points_m: [
        [0, 200],
        [0, 240],
      ],
    },
  ];
  const segs = computeRoadCurbSegments(roads, 175, 12);
  assert.equal(segs.length, 0);
});

test("computeBuildingParapetSegments emits all 4 perimeter segments of a rectangle", () => {
  const rect = [
    [-10, -5],
    [10, -5],
    [10, 5],
    [-10, 5],
  ];
  const segs = computeBuildingParapetSegments(rect, 2.0);
  assert.equal(segs.length, 4);
  assert.equal(segs[0].len, 20);
  assert.ok(Math.abs(segs[0].cx - 0) < 1e-9 && Math.abs(segs[0].cz + 5) < 1e-9);
  assert.equal(segs[1].len, 10);
  assert.ok(Math.abs(segs[1].cx - 10) < 1e-9 && Math.abs(segs[1].cz - 0) < 1e-9);
});

test("computeBuildingParapetSegments filters out short chamfer/micro edges", () => {
  const poly = [
    [0, 0],
    [10, 0],
    [10.8, 0.8], // short 1.13 m bevel (< 2.0 m)
    [10, 8],
    [0, 8],
  ];
  const segs = computeBuildingParapetSegments(poly, 2.0);
  assert.equal(segs.length, 4);
  assert.ok(segs.every((s) => s.len >= 2.0));
});

test("computeTerrainAnchoredFoundationDrop returns minDrop on flat terrain", () => {
  const poly = [
    [-10, -10],
    [10, -10],
    [10, 10],
    [-10, 10],
  ];
  const drop = computeTerrainAnchoredFoundationDrop(poly, 5.0, () => 5.0, 0.6, 3.5);
  assert.ok(Math.abs(drop - 0.6) < 1e-9);
});

test("computeTerrainAnchoredFoundationDrop increases depth for downhill polygon corners", () => {
  const poly = [
    [-10, -10],
    [10, -10],
    [10, 10],
    [-10, 10],
  ];
  const drop = computeTerrainAnchoredFoundationDrop(poly, 5.0, (x) => (x < 0 ? 3.2 : 5.2), 0.6, 3.5);
  assert.ok(Math.abs(drop - 2.4) < 1e-9, `Expected 2.4 m foundation drop, got ${drop}`);
});

test("computeTerrainAnchoredFoundationDrop clamps extreme slope drop at maxDrop", () => {
  const poly = [
    [-20, -20],
    [20, 20],
  ];
  const drop = computeTerrainAnchoredFoundationDrop(poly, 12.0, (x) => (x < 0 ? 1.0 : 12.0), 0.6, 3.5);
  assert.ok(Math.abs(drop - 3.5) < 1e-9);
});

test("isExcludedFromGlbExport flags only skyDome/hitbox/weather helpers", () => {
  assert.equal(isExcludedFromGlbExport({ excludeFromGlb: true }), true);
  assert.equal(isExcludedFromGlbExport({ excludeFromGlb: false }), false);
  assert.equal(isExcludedFromGlbExport({}), false);
  assert.equal(isExcludedFromGlbExport(undefined), false);
});

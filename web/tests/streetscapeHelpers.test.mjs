import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeBuildingFacadeDoorAnchor,
  detectRoadIntersections,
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

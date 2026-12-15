import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  clipStreetStepAtDepth,
  streetBarriers,
  streetBarriersNearby,
  streetDestination,
  streetDisplacement,
} from "../src/components/streetNavigation.ts";

const eyeHeightM = 1.65;
const narrowWall = { polygon_m: [[0, 0], [0.2, 0], [0.2, 4], [0, 4]] };

test("a visible barrier stops the swept step before the mapped boundary", () => {
  const start = { x: 0, z: 0 };
  const end = { x: 3, z: 0 };
  assert.deepEqual(clipStreetStepAtDepth(start, end, { x: 3.5, z: 0 }, 2), { x: 1.5, z: 0 });
  assert.equal(clipStreetStepAtDepth(start, end, { x: 1.5, z: 0 }, 2), start);
  assert.equal(clipStreetStepAtDepth(start, end, { x: 2, z: 2.5 }, 2), end);
  assert.equal(clipStreetStepAtDepth(start, end, { x: -1, z: 0 }, 2), end);
});

test("the depth readback gate includes the exterior approach but excludes distant buildings", () => {
  const barriers = streetBarriers("live_osm", [narrowWall], eyeHeightM);
  assert.ok(streetBarriersNearby({ x: -16, z: 1 }, barriers, 18));
  assert.ok(!streetBarriersNearby({ x: -20, z: 1 }, barriers, 18));
});

test("walking takes its direction from heading and normalizes diagonals", () => {
  assert.deepEqual(streetDisplacement(0, 1, 0, 4), { x: 0, z: -4 });
  assert.deepEqual(streetDisplacement(0, 0, 1, 4), { x: 4, z: 0 });
  const east = streetDisplacement(Math.PI / 2, 1, 0, 4);
  assert.equal(east.x, 4);
  assert.ok(Math.abs(east.z) < 1e-12);
  const diagonal = streetDisplacement(0, 1, 1, 4);
  assert.ok(Math.abs(Math.hypot(diagonal.x, diagonal.z) - 4) < 1e-12);
});

test("a step cannot tunnel through a wall and can slide along it", () => {
  const barriers = streetBarriers("live_osm", [narrowWall], eyeHeightM);
  const start = { x: -0.4, z: 1 };
  assert.equal(streetDestination(start, { x: 1, z: 0 }, barriers, 0), start);
  assert.deepEqual(streetDestination(start, { x: 1, z: 1 }, barriers, 0), { x: -0.4, z: 2 });
  assert.deepEqual(streetDestination({ x: 0.1, z: 1 }, { x: 0.4, z: 0 }, barriers, 0), { x: 0.5, z: 1 });
});

test("clearance prevents camera clipping, including between sampled endpoints", () => {
  const barriers = streetBarriers("live_osm", [narrowWall], eyeHeightM);
  const start = { x: -2.4, z: 1 };
  assert.equal(streetDestination(start, { x: 0.6, z: 0 }, barriers, 2), start);
  assert.deepEqual(streetDestination(start, { x: 0.6, z: 1 }, barriers, 2), { x: -2.4, z: 2 });
  const nearEdge = { x: -1, z: 1 };
  assert.deepEqual(streetDestination(nearEdge, { x: -0.5, z: 0 }, barriers, 2), { x: -1.5, z: 1 });
  assert.equal(streetDestination(nearEdge, { x: 0.5, z: 0 }, barriers, 2), nearEdge);
  const beforeCorner = { x: -1, z: -3 };
  assert.equal(streetDestination(beforeCorner, { x: 0, z: 10 }, barriers, 2), beforeCorner);
});

test("explicitly elevated parts and synthetic footprints do not block street steps", () => {
  assert.deepEqual(streetBarriers("synthetic_preview", [narrowWall], eyeHeightM), []);
  assert.deepEqual(streetBarriers("no_mapped_features", [narrowWall], eyeHeightM), []);
  assert.deepEqual(streetBarriers("curated_osm", [{ ...narrowWall, min_height_m: 3 }], eyeHeightM), []);
});

test("the real San Francisco waypoint can approach the Ferry Building without crossing its footprint", () => {
  const data = JSON.parse(readFileSync(new URL("../../src/ymir/data/sf_embarcadero_district.json", import.meta.url)));
  const [plaza, crosswalk] = data.walk_route;
  const all = streetBarriers("curated_osm", data.buildings, eyeHeightM);
  const start = { x: plaza.pos_m[0], z: plaza.pos_m[1] };
  const crossing = { x: crosswalk.pos_m[0], z: crosswalk.pos_m[1] };
  assert.deepEqual(streetDestination(start, { x: crossing.x - start.x, z: crossing.z - start.z }, all, 2), crossing);
  const ferryBuilding = data.buildings.find((building) => building.id === "osm_24460886");
  assert.ok(ferryBuilding);
  const ferryBarriers = streetBarriers("curated_osm", [ferryBuilding], eyeHeightM);
  const eastOfBuilding = Math.max(...ferryBuilding.polygon_m.map(([x]) => x)) + 1;
  assert.equal(streetDestination(crossing, { x: eastOfBuilding - crossing.x, z: 0 }, ferryBarriers, 2), crossing);
});

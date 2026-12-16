import assert from "node:assert/strict";
import { test } from "node:test";
import { assertTransfer, localAssumptions, reviewedPair, transferRecord } from "../src/components/planTransfer.ts";

const charging = { plan_id: "ev", revision: 2, kind: "ev_charging", start_hour_utc: 8, duration_hours: 3, power_kw: 7.2 };
const storage = { plan_id: "batt", revision: 1, kind: "storage_addition", capacity_kwh: 30 };
const pair = { charging, storage };
const claims = Array.from({ length: 6 }, () => ({ provenance: { solver_version: "example" } }));
const source = {
  pack_id: "microgrid_plan_comparison", run_id: "original", inputs_sha256: "c".repeat(64),
  outputs_sha256: "d".repeat(64), envelope_inside: true, checks: [{passed: true}], claims,
  inputs: { location_name: "San Francisco", wind_speed_m_s: 3, days: 30, plans: [storage, charging] },
  series: { plans: [{ sha256: "a".repeat(64) }, { sha256: "b".repeat(64) }] },
};
const review = { source_bundle_sha256: "f".repeat(64), source };
const target = {
  ...source, run_id: "destination", inputs_sha256: "e".repeat(64),
  inputs: { ...source.inputs, location_name: "Lagos", wind_speed_m_s: 4 },
  series: { plans: [...source.series.plans].reverse() },
};

test("an unchanged plan pair can be reviewed at a different site", () => {
  assert.deepEqual(reviewedPair(pair, review), pair);
  assertTransfer(source, target);
  const changes = localAssumptions(source, target);
  assert.deepEqual(changes.map(change => change.key), ["location_name", "wind_speed_m_s"]);
  assert.equal(changes[1].local, 4);
  const receipt = transferRecord(review, { ...target, run_id: "previous" }, target);
  assert.deepEqual(receipt.overrides, changes);
  assert.equal(receipt.previous.run_id, "previous");
  assert.equal(receipt.adopted.run_id, "destination");
  assert.deepEqual(receipt.source.plan_digests, receipt.adopted.plan_digests);
  assert.equal(receipt.source_bundle_sha256, review.source_bundle_sha256);
});

test("a collision with an existing revision still blocks proof import", () => {
  const conflict = { ...pair, charging: { ...charging, duration_hours: 5 } };
  assert.throws(() => reviewedPair(conflict, review), /different contents/);
});

test("missing or changed solver evidence blocks a transfer", () => {
  assert.throws(() => reviewedPair(pair, { ...review, source: { ...source, checks: [] } }), /reproduced/);
  assert.throws(() => assertTransfer(source, { ...target, series: { plans: [] } }), /identifiers/);
  assert.throws(() => assertTransfer(source, { ...target, claims: [{provenance: {solver_version: "other"}}] }), /differ/);
  const changed = { plans: [{ sha256: "0".repeat(64) }, source.series.plans[1]] };
  assert.throws(() => assertTransfer(source, { ...target, series: changed }), /differ/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { composePlanRevisions, makePlanLink, planDigestFromInput } from "../src/components/microgridPlanRevisions.ts";

const charging = Object.freeze({
  plan_id: "facility-charging", revision: 1, kind: "ev_charging",
  start_hour_utc: 23, duration_hours: 1, power_kw: 7.2,
});
const storage = Object.freeze({
  plan_id: "storage", revision: 1, kind: "storage_addition", capacity_kwh: 30,
});
const current = Object.freeze({ charging, storage });

test("a plan link preserves the digest and sends readers to the publishing workspace", () => {
  const digest = "a".repeat(64);
  const origin = "https://ymir.example";
  assert.equal(planDigestFromInput(makePlanLink(digest, origin), origin), digest);
  assert.equal(planDigestFromInput(digest, origin), digest);
  assert.equal(planDigestFromInput(JSON.stringify(charging), origin), undefined);
  assert.throws(() => planDigestFromInput(makePlanLink(digest, "https://other.example"), origin), /original Ymir/);
  assert.throws(() => planDigestFromInput(`${origin}/?plan=unknown`, origin), /does not identify/);
});

test("an imported charging revision leaves the current pins and storage unchanged", () => {
  const newer = { ...charging, revision: 2, duration_hours: 2 };
  const preview = composePlanRevisions(current, JSON.stringify(newer));
  assert.deepEqual(preview.charging, newer);
  assert.strictEqual(preview.storage, storage);
  assert.strictEqual(current.charging, charging);
  assert.equal(current.charging.revision, 1);
});

test("the same plan identity and revision cannot silently change content", () => {
  assert.throws(() => composePlanRevisions(current, JSON.stringify({ ...charging, power_kw: 8 })),
    /different contents/);
  const same = { kind: "ev_charging", power_kw: 7.2, duration_hours: 1, start_hour_utc: 23,
    plan_id: "facility-charging", revision: 1 };
  assert.throws(() => composePlanRevisions(current, JSON.stringify(same)), /already match/);
});

test("invalid or unsupported imports cannot become candidate plans", () => {
  assert.throws(() => composePlanRevisions(current, JSON.stringify({ ...charging, duration_hours: 0 })), /valid hourly/);
  assert.throws(() => composePlanRevisions(current, JSON.stringify({ ...charging, repeat: "weekends" })), /does not support/);
  assert.throws(() => composePlanRevisions(current, JSON.stringify({ ...storage, plan_id: charging.plan_id })), /distinct IDs/);
});

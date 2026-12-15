import assert from "node:assert/strict";
import { test } from "node:test";
import { computeLocalSolarHour, computeSolarDirectionENU } from "../src/components/solarEphemeris.ts";

test("solar direction vector is unit length across global latitudes and hours", () => {
  for (const lat of [-54.8, -33.8614, 0, 37.7953, 51.5033, 78.2]) {
    for (const hr of [0, 6, 9.5, 12, 13.5, 18, 22]) {
      const s = computeSolarDirectionENU(lat, hr, 0);
      const norm = Math.hypot(s.east, s.up, s.south);
      assert.ok(Math.abs(norm - 1.0) < 1e-9, `Expected unit vector at lat=${lat}, hr=${hr}, got ${norm}`);
    }
  }
});

test("sunrise points East (+X) and sunset points West (-X)", () => {
  const morning = computeSolarDirectionENU(37.7953, 6.0, 0);
  const evening = computeSolarDirectionENU(37.7953, 18.0, 0);
  assert.ok(morning.east > 0.99);
  assert.ok(Math.abs(morning.up) < 1e-9);
  assert.ok(evening.east < -0.99);
  assert.ok(Math.abs(evening.up) < 1e-9);
});

test("northern hemisphere noon places the sun in the southern sky (+Z)", () => {
  const sf = computeSolarDirectionENU(37.7953, 12.0, 0);
  const london = computeSolarDirectionENU(51.5033, 12.0, 0);
  assert.ok(sf.south > 0.55);
  assert.ok(Math.abs(sf.up - Math.cos((37.7953 * Math.PI) / 180)) < 1e-9);
  assert.ok(london.south > sf.south);
  assert.ok(Math.abs(london.up - Math.cos((51.5033 * Math.PI) / 180)) < 1e-9);
});

test("southern hemisphere noon places the sun in the northern sky (-Z)", () => {
  const sydney = computeSolarDirectionENU(-33.8614, 12.0, 0);
  const saoPaulo = computeSolarDirectionENU(-23.5614, 12.0, 0);
  assert.ok(sydney.south < -0.5);
  assert.ok(saoPaulo.south < -0.35);
  assert.ok(Math.abs(sydney.up - Math.cos((33.8614 * Math.PI) / 180)) < 1e-9);
});

test("equatorial solar noon places the sun overhead near zenith", () => {
  const eq = computeSolarDirectionENU(0, 12.0, 0);
  assert.ok(eq.up > 0.999999);
  assert.ok(Math.abs(eq.east) < 1e-9);
  assert.ok(Math.abs(eq.south) < 1e-9);
});

test("computeLocalSolarHour matches Greenwich UTC at prime meridian 0°", () => {
  const hr = computeLocalSolarHour(0, new Date("2026-06-21T14:30:00Z"));
  assert.ok(Math.abs(hr - 14.5) < 1e-9, `Expected 14.5 at 0°, got ${hr}`);
});

test("computeLocalSolarHour wraps west-longitude UTC dates cleanly into [0, 24)", () => {
  // San Francisco (-122.3942° -> -8.15961333h) across UTC midnight wrap
  const hr = computeLocalSolarHour(-122.3942, new Date("2026-06-21T03:00:00Z"));
  const expected = 24 + 3 - 122.3942 / 15.0;
  assert.ok(hr >= 0 && hr < 24);
  assert.ok(Math.abs(hr - expected) < 1e-9, `Expected ${expected}, got ${hr}`);
});

test("computeLocalSolarHour wraps east-longitude UTC dates cleanly into [0, 24)", () => {
  // Sydney (+151.2108° -> +10.08072h) wrapping past 24:00
  const hr = computeLocalSolarHour(151.2108, new Date("2026-06-21T20:00:00Z"));
  const expected = 20 + 151.2108 / 15.0 - 24;
  assert.ok(hr >= 0 && hr < 24);
  assert.ok(Math.abs(hr - expected) < 1e-9, `Expected ${expected}, got ${hr}`);
});

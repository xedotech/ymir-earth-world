import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const assets = new URL("../src/data/", import.meta.url);
const metadata = JSON.parse(readFileSync(new URL("sf_embarcadero_elevation.json", assets), "utf8"));
const bytes = readFileSync(new URL("sf_embarcadero_elevation.f32", assets));
const [rows, columns] = metadata.shape;

test("the shipped shoreline raster matches its pinned NOAA window", () => {
  assert.equal(bytes.length, rows * columns * Float32Array.BYTES_PER_ELEMENT);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), metadata.source.window_sha256);
  assert.equal(metadata.vertical_datum, "NAVD88");
  let terrain = 0;
  let ocean = 0;
  let missing = 0;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const value = bytes.readFloatLE(offset);
    if (value === metadata.source_open_water) ocean += 1;
    else if (!Number.isFinite(value) || value === metadata.source_nodata) missing += 1;
    else {
      terrain += 1;
      assert.ok(value >= metadata.minimum_m && value <= metadata.maximum_m);
    }
  }
  assert.equal(terrain, metadata.terrain_cells);
  assert.equal(ocean, metadata.open_water_cells);
  assert.equal(missing, metadata.missing_cells);
});

test("the georeference locates a plaza elevation and masks adjacent offshore water", () => {
  const [west, dx, , north, , dy] = metadata.geotransform;
  function elevationAt(latitude, longitude) {
    const row = Math.floor((latitude - north) / dy);
    const column = Math.floor((longitude - west) / dx);
    assert.ok(row >= 0 && row < rows);
    assert.ok(column >= 0 && column < columns);
    return bytes.readFloatLE((row * columns + column) * 4);
  }
  assert.ok(Math.abs(elevationAt(37.794959, -122.39445) - 2.9325294494628906) < 1e-6);
  assert.equal(elevationAt(37.7964, -122.3918), metadata.source_open_water);
});

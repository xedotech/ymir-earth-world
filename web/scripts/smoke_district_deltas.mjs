import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const [api, compiledModule] = process.argv.slice(2);
const origin = new URL(api);
assert.equal(origin.hostname, "127.0.0.1");
assert.equal(origin.protocol, "http:");
assert(origin.port);
const { DistrictWindowLoader } = await import(pathToFileURL(resolve(compiledModule)));
const layers = ["buildings", "roads_typed"];
const encode = new TextEncoder();

async function call(path, query = {}) {
  const response = await fetch(origin.origin + path + "?" + new URLSearchParams(query));
  assert(response.ok, response.status);
  const raw = await response.arrayBuffer();
  return { data: JSON.parse(new TextDecoder().decode(raw)), bytes: raw.byteLength };
}
function waypointsToCells(waypoints, size) {
  const out = [];
  for (let i = 0; i + 1 < waypoints.length; i++) {
    const [x0, z0] = waypoints[i].pos_m;
    const [x1, z1] = waypoints[i + 1].pos_m;
    const n = Math.max(1, Math.ceil(Math.hypot(x0 - x1, z0 - z1) / 6));
    for (let j = 0; j <= n; j++) {
      const row = [
        Math.floor((x0 + (x1 - x0) * j / n) / size),
        Math.floor((z0 + (z1 - z0) * j / n) / size),
      ];
      if (!out.length || out.at(-1).join() !== row.join()) out.push(row);
    }
  }
  return out;
}
const getPath = d => "/api/earth/district-tiles/" + d;
const quant = (rows, p) => [...rows].sort((a, b) => a - b)[Math.ceil(rows.length * p) - 1];

async function compare(d, manifest, manifestBytes, targetPath, includeRingZero = true) {
  const byKey = new Map();
  const singles = new Map();
  let ringZeroBytes = manifestBytes;
  let fullBytes = manifestBytes;
  let deltaWire = manifestBytes;
  let actualDeltaCount = 0;
  const elapsed = [];
  const byteLog = [];
  const apiPath = getPath(d);
  const query = (x, z, ring) => ({ version: manifest.version, x, z, ring });
  const loader = new DistrictWindowLoader(manifest, origin.origin, async (url, options) => {
    const res = await fetch(url, options);
    const n = Number(res.headers.get("content-length"));
    assert(n > 0);
    byteLog.push(n);
    return res;
  });
  const [west, north, east, south] = manifest.tile_extent_inclusive_xz;
  let maxActive = 0;
  for (const [x, z, ring] of targetPath) {
    const key = [x, z, ring].join();
    let target = byKey.get(key);
    if (!target) {
      target = await call(apiPath + "/window", query(x, z, ring));
      fullBytes += target.bytes;
      byKey.set(key, target);
    }
    const t = performance.now();
    const before = byteLog.length;
    const w = await loader.load(x, z, ring);
    elapsed.push(performance.now() - t);
    assert.equal(byteLog.length, before + 1);
    const n = byteLog.at(-1);
    deltaWire += n;
    assert(n <= target.bytes && n <= manifest.max_json_bytes);
    actualDeltaCount += Number(n < target.bytes);
    assert.deepEqual(w, target.data);
    assert.equal(loader.current, w);
    assert(Object.isFrozen(w.buildings));
    if (w.buildings.length) assert(Object.isFrozen(w.buildings[0].polygon_m));
    maxActive = Math.max(maxActive, encode.encode(JSON.stringify(w)).byteLength);
    if (!includeRingZero) continue;
    // Conventional ideal cache of distinct one-cell responses. Uses the full target
    // as an oracle for membership; no re-sorting or wire costs for source-order indexes.
    const union = Object.fromEntries(layers.map(layer => [layer, new Map()]));
    for (let tx = x - ring; tx <= x + ring; tx++) {
      for (let tz = z - ring; tz <= z + ring; tz++) {
        if (tx < west || tx > east || tz < north || tz > south) continue;
        const id = [tx, tz].join();
        if (!singles.has(id)) {
          const tile = await call(apiPath + "/window", query(tx, tz, 0));
          ringZeroBytes += tile.bytes;
          singles.set(id, tile.data);
        }
        const tile = singles.get(id);
        for (const layer of layers) for (const f of tile[layer]) {
          if (union[layer].has(f.id)) assert.deepEqual(union[layer].get(f.id), f);
          union[layer].set(f.id, f);
        }
      }
    }
    for (const layer of layers) {
      assert.equal(union[layer].size, target.data[layer].length);
      for (const row of target.data[layer]) assert.deepEqual(union[layer].get(row.id), row);
    }
  }
  return {
    steps: targetPath.length, distinct_windows: byKey.size, smaller_delta_replies: actualDeltaCount,
    delta_path_bytes: deltaWire, full_window_cache_bytes: fullBytes,
    unique_cell_cache_bytes: includeRingZero ? ringZeroBytes : null,
    max_active_reserialized_json_bytes: maxActive,
    delta_load_observed_p50_ms: quant(elapsed, .5),
    delta_load_observed_max_ms: Math.max(...elapsed),
  };
}

async function profile(manifest, path) {
  const result = [];
  let first = null;
  for (const arm of ["delta", "full", "full", "delta"]) {
    const loader = new DistrictWindowLoader(manifest, origin.origin, (url, opts) => {
      if (arm === "full") {
        const u = new URL(url);
        u.pathname = u.pathname.replace(/\/delta$/, "/window");
        for (const k of ["base_x", "base_z", "base_ring", "base_membership"]) u.searchParams.delete(k);
        return fetch(u, opts);
      }
      return fetch(url, opts);
    });
    const elapsed = [];
    const signatures = [];
    const before = process.cpuUsage();
    for (const p of path) {
      const start = performance.now();
      const w = await loader.load(...p);
      elapsed.push(performance.now() - start);
      signatures.push(w.membership_sha256);
    }
    const cpu = process.cpuUsage(before);
    if (first) assert.deepEqual(signatures, first);
    else first = signatures;
    result.push({
      arm, wall_p50_ms: quant(elapsed, .5), wall_max_ms: Math.max(...elapsed),
      node_client_cpu_ms_per_step: (cpu.user + cpu.system) / 1000 / path.length,
    });
  }
  return result;
}

const output = {};
const { data: { districts } } = await call("/api/earth/districts");
for (const d of districts) {
  const name = d.district_id;
  const { data: manifest, bytes } = await call(getPath(name) + "/manifest");
  const { data: source, bytes: siteBytes } = await call("/api/earth/site-twin", { lat: d.lat, lon: d.lon });
  assert.equal(source.district_id, name);
  const [west, north, east, south] = manifest.tile_extent_inclusive_xz;
  const path = waypointsToCells(source.walk_route, manifest.tile_size_m)
    .filter(([x, z]) => x >= west && x <= east && z >= north && z <= south)
    .map(([x, z]) => [x, z, 1]);
  const route = await compare(name, manifest, bytes, path);
  const stress = await compare(name, manifest, bytes,
    [[0, 0, 1], [1, 0, 1], [1, -1, 0], [0, 0, 1], [west, north, 1],
      [east, south, 0], [0, 0, 1], [0, 0, 1]], false);
  output[name] = {
    route, stress,
    paired_loopback_profile: await profile(manifest, path),
    one_full_geometry_bytes: encode.encode(JSON.stringify(Object.fromEntries(
      layers.map(k => [k, source[k]])))).byteLength,
    existing_site_bytes: siteBytes,
  };
}

const city = "london_southbank";
const { data: manifest } = await call(getPath(city) + "/manifest");
const requestWindow = (x, z, ring) => call(getPath(city) + "/window", {
  version: manifest.version, x, z, ring,
});
let mode = "";
const requests = [];
let letOldGo, oldArrived;
const oldArriving = new Promise(resolve => { oldArrived = resolve; });
const loader = new DistrictWindowLoader(manifest, origin.origin, async (url, options) => {
  const parsed = new URL(url);
  requests.push(parsed.pathname);
  if (mode === "hold" && parsed.searchParams.get("x") === "1") {
    const result = await fetch(url); // intentionally ignore cancellation in this control
    return new Promise(resolve => { letOldGo = () => resolve(result); oldArrived(); });
  }
  if (!parsed.pathname.endsWith("/delta")) return fetch(url, options);
  if (mode === "wrong-base") {
    parsed.searchParams.set("base_membership", "0".repeat(64));
    return fetch(parsed, options);
  }
  const real = await fetch(url, options);
  if (mode === "wrong-digest") {
    const payload = await real.json();
    return Response.json({ ...payload, membership_sha256: "0".repeat(64) });
  }
  if (mode === "over-budget") {
    await real.body?.cancel();
    return new Response(new ReadableStream({
      start(c) { c.enqueue(new Uint8Array(manifest.max_json_bytes + 1)); c.close(); },
    }));
  }
  return real;
});
await loader.load(0, 0);
for (const condition of ["wrong-base", "wrong-digest", "over-budget"]) {
  mode = condition;
  const before = requests.length;
  const prior = loader.current;
  const x = 1 - prior.center_xz[0];
  const w = await loader.load(x, 0);
  assert.deepEqual(w, (await requestWindow(x, 0, 1)).data);
  assert.equal(requests.length - before, 2);
}
mode = "hold";
const waiting = loader.load(1, 0);
await oldArriving;
const latest = await loader.load(-1, 0);
letOldGo();
assert.equal(await waiting, null);
assert.equal(loader.current, latest);
assert.deepEqual(latest, (await requestWindow(-1, 0, 1)).data);
mode = "";
await assert.rejects(() => loader.load(999, 999), /HTTP 404/);
assert.equal(loader.current, latest);
const staleManifest = new DistrictWindowLoader({ ...manifest, version: "0".repeat(64) }, origin.origin);
await assert.rejects(() => staleManifest.load(0, 0), /HTTP 409/);
assert.equal(staleManifest.current, null);
loader.clear();
assert.equal(loader.current, null);

console.log(JSON.stringify({
  districts: output,
  defensive_controls: ["bad base", "bad target digest", "over-budget streamed reply",
    "obsolete completion ignored", "outside extent", "stale manifest", "explicit clear"],
}, null, 2));

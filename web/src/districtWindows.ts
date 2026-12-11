/** Bounded transport for snapshot-local geometry. Not a renderer or collision mesh. */
type Obj = Record<string, unknown>;
type XZ = readonly [number, number];
type Ring = 0 | 1;
type Layer = "buildings" | "roads_typed";
type Feature = Readonly<Obj & { id: string }>;
type Coverage = "partial_curated_snapshot" | "no_features_in_snapshot" | "outside_snapshot_extent";
type Tile = Readonly<{ xz: XZ; coverage: Coverage }>;
export type DistrictGeometryWindow = Readonly<{
  schema: "ymir.district-tiles.v1";
  district_id: string;
  version: string;
  coverage: "partial_curated_snapshot";
  center_xz: XZ;
  ring: Ring;
  tiles: readonly Tile[];
  membership_sha256: string;
  buildings: readonly Feature[];
  roads_typed: readonly Feature[];
}>;
export type DistrictWindowManifest = Readonly<{
  district_id: string;
  version: string;
  max_json_bytes: number;
  max_ring: 1;
}>;
const schema = "ymir.district-tiles.v1" as const;
const coverage = "partial_curated_snapshot" as const;
const layers = ["buildings", "roads_typed"] as const;
const wireCeiling = 96 * 1024;
const digestPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();

function requireThat(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
function object(x: unknown): Obj {
  requireThat(x && typeof x === "object" && !Array.isArray(x), "Invalid window object");
  return x as Obj;
}
function list(x: unknown): unknown[] {
  requireThat(Array.isArray(x), "Invalid window array");
  return x;
}
function coordinate(x: unknown, value: XZ): x is XZ {
  return Array.isArray(x) && x.length === 2 && x[0] === value[0] && x[1] === value[1];
}
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}
function feature(x: unknown): Feature {
  const row = object(x);
  requireThat(typeof row.id === "string" && row.id.length > 0, "Invalid feature identity");
  return freeze(row as Feature);
}
function unique(rows: readonly Feature[]): void {
  requireThat(new Set(rows.map(r => r.id)).size === rows.length, "Duplicate geometry identity");
}
function readChanges(prior: readonly Feature[], edit: unknown): Feature[] {
  const e = object(edit);
  const removed = list(e.remove);
  const priorIds = new Set(prior.map(r => r.id));
  requireThat(removed.every(id => typeof id === "string" && priorIds.has(id)), "Invalid removals");
  const drop = new Set(removed);
  requireThat(drop.size === removed.length, "Duplicate removals");
  const kept = prior.filter(r => !drop.has(r.id));
  const added = list(e.insert);
  const n = kept.length + added.length;
  const positions = new Map<number, Feature>();
  let prev = -1;
  for (const editRow of added) {
    const place = list(editRow);
    const at = place[0];
    requireThat(place.length === 2 && typeof at === "number" && Number.isInteger(at)
      && at > prev && at < n, "Invalid insertion position");
    const f = feature(place[1]);
    requireThat(!priorIds.has(f.id), "An existing feature cannot be inserted as new");
    positions.set(at, f);
    prev = at;
  }
  const result: Feature[] = [];
  let next = 0;
  for (let i = 0; i < n; i++) result.push(positions.get(i) ?? kept[next++]);
  requireThat(next === kept.length, "Incomplete window");
  unique(result);
  return result;
}
async function verifyMembership(w: DistrictGeometryWindow) {
  const data = JSON.stringify([
    w.schema, w.district_id, w.version, w.center_xz, w.ring,
    ...layers.map(layer => w[layer].map(row => row.id)),
  ]);
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(data));
  const hash = Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, "0")).join("");
  requireThat(hash === w.membership_sha256, "Geometry membership does not match the response");
}
async function boundedJson(response: Response, limit: number): Promise<unknown> {
  const n = Number(response.headers.get("Content-Length"));
  if (n > limit) {
    await response.body?.cancel();
    throw new Error("Geometry wire budget exceeded");
  }
  const stream = response.body?.getReader();
  requireThat(stream, "Missing geometry body");
  const bytes = new Uint8Array(limit);
  let pos = 0;
  try {
    for (;;) {
      const next = await stream.read();
      if (next.done) break;
      if (pos + next.value.byteLength > limit) {
        await stream.cancel();
        throw new Error("Geometry wire budget exceeded");
      }
      bytes.set(next.value, pos);
      pos += next.value.byteLength;
    }
  } finally {
    stream.releaseLock();
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, pos)));
}

export class DistrictWindowLoader {
  readonly #manifest: DistrictWindowManifest;
  readonly #api: string;
  readonly #fetcher: typeof fetch;
  #current: DistrictGeometryWindow | null = null;
  #request: AbortController | null = null;
  #generation = 0;

  constructor(manifest: DistrictWindowManifest, apiOrigin = "", fetcher: typeof fetch = (...a) => fetch(...a)) {
    requireThat(/^[a-z0-9_]+$/.test(manifest.district_id) && digestPattern.test(manifest.version)
      && Number.isInteger(manifest.max_json_bytes) && manifest.max_json_bytes > 0
      && manifest.max_json_bytes <= wireCeiling && manifest.max_ring === 1, "Invalid district manifest");
    this.#manifest = Object.freeze({ ...manifest });
    this.#api = apiOrigin.replace(/\/$/, "") + "/api/earth/district-tiles/" + manifest.district_id;
    this.#fetcher = fetcher;
  }
  get current() { return this.#current; }
  clear() {
    this.#generation++;
    this.#request?.abort();
    this.#request = null;
    this.#current = null;
  }
  async load(x: number, z: number, ring: Ring = 1): Promise<DistrictGeometryWindow | null> {
    requireThat([x, z].every(n => Number.isInteger(n) && Math.abs(n) <= 1024) &&
      (ring === 0 || ring === 1), "Invalid requested tile");
    this.#request?.abort();
    const controller = new AbortController();
    this.#request = controller;
    const revision = ++this.#generation;
    const previous = this.#current;
    const baseQuery = { version: this.#manifest.version, x: String(x), z: String(z), ring: String(ring) };
    const isCurrent = () => this.#generation === revision;
    const fetchWindow = (path: string, extra = {}) =>
      this.#fetcher(this.#api + path + "?" + new URLSearchParams({ ...baseQuery, ...extra }), {
        signal: controller.signal,
      });
    const validate = async (response: Response, parent: DistrictGeometryWindow | null) => {
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Geometry request failed (HTTP ${response.status})`);
      }
      const data = await boundedJson(response, this.#manifest.max_json_bytes);
      return this.#build(data, [x, z], ring, parent);
    };
    try {
      let next: DistrictGeometryWindow;
      if (previous) {
        try {
          const response = await fetchWindow("/delta", {
            base_x: String(previous.center_xz[0]), base_z: String(previous.center_xz[1]),
            base_ring: String(previous.ring), base_membership: previous.membership_sha256,
          });
          next = await validate(response, previous);
        } catch (error) {
          if (!isCurrent()) return null;
          // A rejected or malformed delta never mutates the active window.
          next = await validate(await fetchWindow("/window"), null);
        }
      } else {
        next = await validate(await fetchWindow("/window"), null);
      }
      if (!isCurrent()) return null;
      this.#current = next;
      return next;
    } catch (error) {
      if (!isCurrent()) return null;
      throw error;
    } finally {
      if (isCurrent()) this.#request = null;
    }
  }

  async #build(value: unknown, center: XZ, ring: Ring, previous: DistrictGeometryWindow | null) {
    const raw = object(value);
    requireThat(raw.schema === schema && raw.district_id === this.#manifest.district_id
      && raw.version === this.#manifest.version && raw.ring === ring
      && coordinate(raw.center_xz, center) && raw.coverage === coverage
      && typeof raw.membership_sha256 === "string" && digestPattern.test(raw.membership_sha256),
    "Unexpected geometry frame, version or target");
    const tiles = list(raw.tiles);
    const width = ring * 2 + 1;
    requireThat(tiles.length === width * width, "Invalid window coverage");
    const tileRows = tiles.map((value, i): Tile => {
      const t = object(value);
      const tx = center[0] - ring + Math.floor(i / width);
      const tz = center[1] - ring + i % width;
      requireThat(coordinate(t.xz, [tx, tz])
        && (t.coverage === coverage || t.coverage === "no_features_in_snapshot"
          || t.coverage === "outside_snapshot_extent"), "Unexpected coverage cell");
      return { xz: t.xz, coverage: t.coverage };
    });
    const asFull = (k: Layer) => {
      const rows = list(raw[k]).map(feature);
      unique(rows);
      return rows;
    };
    let buildings: Feature[];
    let roads_typed: Feature[];
    if ("changes" in raw) {
      requireThat(previous, "Geometry delta has no local parent");
      const parent = object(raw.base);
      requireThat(parent.membership_sha256 === previous.membership_sha256
        && coordinate(parent.center_xz, previous.center_xz) && parent.ring === previous.ring,
      "Geometry delta parent not current");
      const delta = object(raw.changes);
      buildings = readChanges(previous.buildings, delta.buildings);
      roads_typed = readChanges(previous.roads_typed, delta.roads_typed);
    } else {
      buildings = asFull("buildings");
      roads_typed = asFull("roads_typed");
    }
    const next: DistrictGeometryWindow = {
      schema, district_id: this.#manifest.district_id, version: this.#manifest.version, coverage,
      center_xz: center, ring, tiles: tileRows, membership_sha256: raw.membership_sha256,
      buildings, roads_typed,
    };
    requireThat(encoder.encode(JSON.stringify(next)).byteLength <= this.#manifest.max_json_bytes,
      "Geometry active representation exceeds the JSON budget");
    await verifyMembership(next);
    return freeze(next);
  }
}

import * as THREE from "three";
import type { BuildingFootprint } from "../types";

export type FacadeAtlasKind =
  | "ferry_arcade"
  | "modern_grid"
  | "glass_tower"
  | "hyatt_ribs"
  | "brick_windows"
  | "civic"
  | "storefront";

export interface OccluderEntry {
  id: number;
  cx: number;
  cz: number;
  radius: number;
  baseY: number;
  topY: number;
}

export interface OccluderGrid {
  cellSize: number;
  cells: Map<string, OccluderEntry[]>;
  occluders: OccluderEntry[];
}

export interface WorldBakeTransform {
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  rotY: number;
}

export interface FacadePbrAtlas {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export interface InteriorPbrSuite {
  terrazzoMap: THREE.CanvasTexture;
  terrazzoRoughnessMap: THREE.CanvasTexture;
  ceilingOakMap: THREE.CanvasTexture;
  scadaScreenMap: THREE.CanvasTexture;
  scadaScreenEmissiveMap: THREE.CanvasTexture;
}

/** Deterministic pseudo-random helper in [0, 1). */
function hash2(a: number, b: number): number {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Index buildings into a 36 m spatial hash grid so every vertex can query its
 * local urban canyon horizon in O(1) without touching GPU resources.
 */
export function buildOccluderGrid(
  buildings: BuildingFootprint[],
  sampleTerrainY?: (x: number, z: number) => number,
  cellSize = 36
): OccluderGrid {
  const cells = new Map<string, OccluderEntry[]>();
  const occluders: OccluderEntry[] = [];

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    if (!b || !Number.isFinite(b.height_m) || b.height_m < 5.0) continue;
    const cx = b.center_m?.[0] ?? 0;
    const cz = b.center_m?.[1] ?? 0;
    const ground = sampleTerrainY ? sampleTerrainY(cx, cz) : 0;
    const baseY = ground + (b.min_height_m ?? 0);
    const topY = ground + b.height_m;
    const approxR = Math.sqrt(Math.max(20, b.footprint_m2 || 60) / Math.PI) * 1.08;
    const radius = Math.min(48, Math.max(2.5, approxR));

    const entry: OccluderEntry = { id: occluders.length, cx, cz, radius, baseY, topY };
    occluders.push(entry);

    const minGx = Math.floor((cx - radius) / cellSize);
    const maxGx = Math.floor((cx + radius) / cellSize);
    const minGz = Math.floor((cz - radius) / cellSize);
    const maxGz = Math.floor((cz + radius) / cellSize);
    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gz = minGz; gz <= maxGz; gz++) {
        const key = `${gx},${gz}`;
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(entry);
      }
    }
  }

  return { cellSize, cells, occluders };
}

// Scratch lives only for a geometry bake. Bound both cells and references so
// a wide or unusually dense imported district cannot grow the cache indefinitely.
const MAX_NEIGHBOR_CELLS = 256;
const MAX_NEIGHBOR_REFS = 8192;
interface RadiosityScratch {
  seenStamp: Int32Array;
  stamp: number;
  neighbors: Map<string, OccluderEntry[]>;
  neighborRefs: number;
  buffer: OccluderEntry[];
  lastX: number;
  lastZ: number;
  last: OccluderEntry[];
}

function occludersNearCell(grid: OccluderGrid, gx: number, gz: number, scratch?: RadiosityScratch): OccluderEntry[] {
  if (scratch && gx === scratch.lastX && gz === scratch.lastZ) return scratch.last;
  const cellKey = `${gx},${gz}`;
  const cached = scratch?.neighbors.get(cellKey);
  if (cached) {
    scratch!.lastX = gx;
    scratch!.lastZ = gz;
    scratch!.last = cached;
    return cached;
  }

  const entries = scratch ? scratch.buffer : [];
  entries.length = 0;
  const seen = scratch ? null : new Set<number>();
  if (scratch) {
    // Advance once per uncached cell, not once per vertex.
    if (scratch.stamp === 0x7fffffff) {
      scratch.seenStamp.fill(0);
      scratch.stamp = 0;
    }
    scratch.stamp++;
  }

  // Preserve the original nested-cell and first-seen entry order: changing
  // accumulation order could change float32 colors of otherwise identical vertices.
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const bucket = grid.cells.get(`${gx + ox},${gz + oz}`);
      if (!bucket) continue;
      for (const occ of bucket) {
        if (scratch) {
          if (scratch.seenStamp[occ.id] === scratch.stamp) continue;
          scratch.seenStamp[occ.id] = scratch.stamp;
        } else {
          if (seen!.has(occ.id)) continue;
          seen!.add(occ.id);
        }
        entries.push(occ);
      }
    }
  }

  if (!scratch) return entries;
  scratch.lastX = gx;
  scratch.lastZ = gz;
  if (scratch.neighbors.size < MAX_NEIGHBOR_CELLS &&
      scratch.neighborRefs + entries.length <= MAX_NEIGHBOR_REFS) {
    const snapshot = entries.slice();
    scratch.neighbors.set(cellKey, snapshot);
    scratch.neighborRefs += snapshot.length;
    scratch.last = snapshot;
  } else {
    scratch.last = entries;
  }
  return scratch.last;
}

/**
 * Pure CPU Sky-View Factor (SVF), street-level Ground-Contact AO, upward sky lift,
 * and subtle warm canyon bounce light evaluated per vertex.
 */
export function computeVertexRadiosityRgb(
  wx: number,
  wy: number,
  wz: number,
  nx: number,
  ny: number,
  nz: number,
  groundY: number,
  grid: OccluderGrid,
  scratch?: RadiosityScratch
): [number, number, number] {
  const gx = Math.floor(wx / grid.cellSize);
  const gz = Math.floor(wz / grid.cellSize);

  const horizNormalLen = Math.hypot(nx, nz);
  const isRoofOrUp = ny >= 0.72;

  let occAccum = 0;
  let warmBounceAccum = 0;

  for (const occ of occludersNearCell(grid, gx, gz, scratch)) {
    const dAbove = occ.topY - wy;
    if (dAbove <= 0.4) continue;

    const dx = occ.cx - wx;
    const dz = occ.cz - wz;
    if (Math.abs(dx) > 86 || Math.abs(dz) > 86) continue;
    const dist = Math.hypot(dx, dz);
    if (dist < 1e-3 || dist > 86) continue;

    // Skip self-interior occluder inside the building's own core
    if (dist < occ.radius * 0.88 && wy < occ.topY + 0.5) continue;

    let dirWeight = 0;
    if (isRoofOrUp) {
      dirWeight = 0.55;
    } else if (horizNormalLen > 1e-3) {
      const dot2D = (dx * nx + dz * nz) / (dist * horizNormalLen);
      if (dot2D <= 0.12) continue;
      dirWeight = dot2D;
    }

    const effDist = Math.max(2.2, dist - occ.radius * 0.55);
    const elevAngle = Math.atan2(dAbove, effDist);
    const angleNorm = Math.min(1, Math.max(0, elevAngle / (Math.PI * 0.5)));
    const falloff = 1.0 - Math.min(1, effDist / 86);
    const contrib = angleNorm * dirWeight * (0.45 + 0.55 * falloff);
    occAccum += contrib;

    if (!isRoofOrUp && dAbove > 2.5 && effDist < 54) {
      warmBounceAccum += contrib * 0.36;
    }
  }

  // Sky-View Factor in [0.34, 1.0]
  const svf = Math.max(0.34, Math.min(1.0, 1.0 - occAccum * 0.42));

  // Smooth exponential street-level Ground-Contact AO (0..5.0m+ above local ground)
  const relH = Math.max(0, wy - groundY);
  const expAo = 0.62 + 0.38 * (1.0 - Math.exp(-relH * 0.72));
  const groundAo = isRoofOrUp ? 0.90 + 0.10 * expAo : expAo;

  const base = svf * groundAo;
  let r = base;
  let g = base;
  let b = base;

  // Upward sky-bounce lift on roofs & upper floors (+0.07 cool zenith tint)
  if (ny > 0.35) {
    const roofLift = Math.max(0, (ny - 0.35) / 0.65) * Math.min(1, 0.45 + svf * 0.55);
    r += 0.03 * roofLift;
    g += 0.05 * roofLift;
    b += 0.07 * roofLift;
  }

  // Warm opposing-facade street-canyon bounce in sheltered mid-lower canyons
  if (!isRoofOrUp && relH < 24.0 && svf < 0.94 && warmBounceAccum > 0.04) {
    const canyonShelter = Math.min(1, (1.0 - svf) * 2.2) * Math.min(1, warmBounceAccum);
    r += 0.04 * canyonShelter;
    g += 0.02 * canyonShelter;
    b -= 0.02 * canyonShelter;
  }

  return [
    Math.min(1.12, Math.max(0.28, r)),
    Math.min(1.12, Math.max(0.28, g)),
    Math.min(1.12, Math.max(0.28, b)),
  ];
}

/**
 * Bake CPU-computed SVF + Ground Contact AO + Multi-Bounce Canyon Radiosity directly into
 * a merged BufferGeometry's vertex `color` attribute in a single pass.
 */
export function bakeUrbanRadiosityVertexColors(
  geo: THREE.BufferGeometry,
  grid: OccluderGrid,
  sampleTerrainY: (x: number, z: number) => number,
  worldTransform?: WorldBakeTransform
): { vertexCount: number; bakeMs: number } {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const pos = geo.attributes.position;
  if (!pos) return { vertexCount: 0, bakeMs: 0 };
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const norm = geo.attributes.normal;
  const count = pos.count;
  const colors = new Float32Array(count * 3);

  const hasXform = Boolean(worldTransform);
  const offX = worldTransform?.offsetX ?? 0;
  const offY = worldTransform?.offsetY ?? 0;
  const offZ = worldTransform?.offsetZ ?? 0;
  const rotY = worldTransform?.rotY ?? 0;
  const cosY = Math.cos(rotY);
  const sinY = Math.sin(rotY);
  const scratch: RadiosityScratch = {
    seenStamp: new Int32Array(grid.occluders.length),
    stamp: 0,
    neighbors: new Map(),
    neighborRefs: 0,
    buffer: [],
    lastX: NaN,
    lastZ: NaN,
    last: [],
  };

  for (let i = 0; i < count; i++) {
    const lx = pos.getX(i);
    const ly = pos.getY(i);
    const lz = pos.getZ(i);
    const lnx = norm.getX(i);
    const lny = norm.getY(i);
    const lnz = norm.getZ(i);

    let wx = lx;
    let wy = ly;
    let wz = lz;
    let nx = lnx;
    let ny = lny;
    let nz = lnz;

    if (hasXform) {
      wx = lx * cosY + lz * sinY + offX;
      wy = ly + offY;
      wz = -lx * sinY + lz * cosY + offZ;
      nx = lnx * cosY + lnz * sinY;
      ny = lny;
      nz = -lnx * sinY + lnz * cosY;
    }

    const gY = sampleTerrainY(wx, wz);
    const [r, g, b] = computeVertexRadiosityRgb(wx, wy, wz, nx, ny, nz, gY, grid, scratch);
    const idx = i * 3;
    colors[idx] = r;
    colors[idx + 1] = g;
    colors[idx + 2] = b;
  }

  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  return { vertexCount: count, bakeMs: t1 - t0 };
}

/**
 * Pure CPU 3x3 wrap-around Sobel normal synthesizer from a scalar architectural relief heightfield.
 */
export function computeSobelNormalRgba(
  heightfield: Float32Array,
  width: number,
  height: number,
  strength = 2.8
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const samp = (x: number, y: number): number => {
    const wx = ((x % width) + width) % width;
    const wy = ((y % height) + height) % height;
    return heightfield[wy * width + wx];
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tl = samp(x - 1, y - 1);
      const t = samp(x, y - 1);
      const tr = samp(x + 1, y - 1);
      const l = samp(x - 1, y);
      const r = samp(x + 1, y);
      const bl = samp(x - 1, y + 1);
      const b = samp(x, y + 1);
      const br = samp(x + 1, y + 1);

      const gx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const gy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      // +X right, +Y up in OpenGL/Three tangent space normal map (canvas Y increases downward)
      let nx = -gx * strength;
      let ny = gy * strength;
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * width + x) * 4;
      out[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      out[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}

function fillHeightRect(
  hf: Float32Array,
  W: number,
  H: number,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  value: number
): void {
  const x0 = Math.max(0, Math.floor(rx));
  const y0 = Math.max(0, Math.floor(ry));
  const x1 = Math.min(W, Math.ceil(rx + rw));
  const y1 = Math.min(H, Math.ceil(ry + rh));
  for (let y = y0; y < y1; y++) {
    const rowOff = y * W;
    for (let x = x0; x < x1; x++) {
      hf[rowOff + x] = value;
    }
  }
}

function drawInteriorWindowDetail(
  ctx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  ectx: CanvasRenderingContext2D,
  hf: Float32Array,
  W: number,
  H: number,
  x: number,
  y: number,
  w: number,
  h: number,
  seedA: number,
  seedB: number,
  warmBias = 0.65,
  occupancyThreshold = 0.45
): void {
  // Deep architectural window reveal frame in heightfield + subtle lintel shadow
  fillHeightRect(hf, W, H, x, y, w, h, 0.16);
  fillHeightRect(hf, W, H, x + 2, y + 3, w - 4, h - 5, 0.10);

  // Linear glass specular roughness (~0.10) vs rough surrounding masonry
  rctx.fillStyle = "rgb(28, 28, 28)";
  rctx.fillRect(x, y, w, h);

  // Subtle room depth inside glazing (upper sky reflect + warm ceiling + blind hints)
  const glassGrad = ctx.createLinearGradient(x, y, x, y + h);
  glassGrad.addColorStop(0.0, "#172531");
  glassGrad.addColorStop(0.32, "#243b4d");
  glassGrad.addColorStop(0.75, "#334d5e");
  glassGrad.addColorStop(1.0, "#24313b");
  ctx.fillStyle = glassGrad;
  ctx.fillRect(x, y, w, h);

  // Recessed upper lintel ambient shadow & sill dust gradient
  const lintel = ctx.createLinearGradient(x, y, x, y + Math.min(10, h * 0.28));
  lintel.addColorStop(0, "rgba(6, 10, 14, 0.72)");
  lintel.addColorStop(1, "rgba(6, 10, 14, 0)");
  ctx.fillStyle = lintel;
  ctx.fillRect(x, y, w, Math.min(10, h * 0.28));

  // Interior depth cue: venetian blinds / office ceiling light strip on random bays
  const r1 = hash2(seedA, seedB);
  const r2 = hash2(seedA + 17.3, seedB + 9.1);
  if (r2 > 0.45 && h > 18) {
    const blindH = Math.round(h * (0.24 + 0.26 * r1));
    ctx.fillStyle = "rgba(218, 224, 228, 0.14)";
    ctx.fillRect(x + 2, y + 2, w - 4, blindH);
    ctx.fillStyle = "rgba(18, 24, 30, 0.22)";
    for (let sy = y + 4; sy < y + blindH; sy += 4) {
      ctx.fillRect(x + 2, sy, w - 4, 1);
    }
  }
  if (r1 > 0.35 && w > 12) {
    ctx.fillStyle = "rgba(255, 226, 178, 0.16)";
    ctx.fillRect(x + 3, y + 3, w - 6, 3);
  }

  // Crisp angled specular sky reflection ribbon
  ctx.fillStyle = "rgba(195, 228, 246, 0.14)";
  ctx.fillRect(x + 2, y + 2, Math.max(2, Math.round(w * 0.18)), h - 4);

  // Night occupancy emission
  if (r1 > occupancyThreshold) {
    const warm = r2 < warmBias;
    ectx.fillStyle = warm ? (r1 > 0.78 ? "#ffe3b0" : "#ffc982") : "#b6e3ff";
    ectx.fillRect(x + 2, y + 2, Math.max(2, w - 4), Math.max(2, h - 4));
  }
}

const facadeAtlasCache = new Map<FacadeAtlasKind, FacadePbrAtlas>();

/**
 * Generate & cache coupled architectural albedo (`map`), `roughnessMap`,
 * Sobel tangent-space `normalMap`, and multi-temperature `emissiveMap` on CPU once.
 */
export function getCachedFacadePbrAtlas(kind: FacadeAtlasKind, anisotropy = 2): FacadePbrAtlas {
  const cappedAniso = Math.max(1, Math.min(2, anisotropy));
  const existing = facadeAtlasCache.get(kind);
  if (existing) {
    existing.map.anisotropy = Math.min(2, Math.max(existing.map.anisotropy, cappedAniso));
    return existing;
  }

  const W = 512;
  const H = 512;

  const mapCanvas = document.createElement("canvas");
  mapCanvas.width = W;
  mapCanvas.height = H;
  const ctx = mapCanvas.getContext("2d")!;

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = W;
  roughCanvas.height = H;
  const rctx = roughCanvas.getContext("2d")!;

  const emCanvas = document.createElement("canvas");
  emCanvas.width = W;
  emCanvas.height = H;
  const ectx = emCanvas.getContext("2d")!;
  ectx.fillStyle = "#000000";
  ectx.fillRect(0, 0, W, H);

  // Default matte masonry height 0.58 and roughness ~0.86
  const hf = new Float32Array(W * H).fill(0.58);
  rctx.fillStyle = "rgb(220, 220, 220)";
  rctx.fillRect(0, 0, W, H);

  if (kind === "ferry_arcade") {
    ctx.fillStyle = "#cbc4b5";
    ctx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 16) {
      ctx.fillStyle = "rgba(75, 68, 56, 0.20)";
      ctx.fillRect(0, y, W, 2);
      fillHeightRect(hf, W, H, 0, y, W, 2, 0.44);
    }
    ctx.fillStyle = "#e1dbcd";
    ctx.fillRect(0, 0, W, 38);
    fillHeightRect(hf, W, H, 0, 0, W, 38, 0.86);
    ctx.fillStyle = "#968e80";
    ctx.fillRect(0, 38, W, 10);
    fillHeightRect(hf, W, H, 0, 38, W, 10, 0.40);
    ctx.fillStyle = "#ddd7c8";
    ctx.fillRect(0, 245, W, 24);
    fillHeightRect(hf, W, H, 0, 245, W, 24, 0.82);

    const bays = 4;
    const bw = W / bays;
    for (let b = 0; b < bays; b++) {
      const cx = b * bw + bw * 0.5;
      drawInteriorWindowDetail(
        ctx, rctx, ectx, hf, W, H,
        cx - bw * 0.25, 114, bw * 0.50, 112,
        b * 13.7, 4.1, 0.85, 0.35
      );
      ctx.fillStyle = "#dcd6c8";
      ctx.fillRect(b * bw + 4, 50, 14, 195);
      ctx.fillRect((b + 1) * bw - 18, 50, 14, 195);
      fillHeightRect(hf, W, H, b * bw + 4, 50, 14, 195, 0.78);
      fillHeightRect(hf, W, H, (b + 1) * bw - 18, 50, 14, 195, 0.78);

      drawInteriorWindowDetail(
        ctx, rctx, ectx, hf, W, H,
        cx - bw * 0.28, 336, bw * 0.56, 162,
        b * 19.3, 11.9, 0.92, 0.2
      );
      // Warm ground arcade sill highlight
      ctx.fillStyle = "rgba(85, 75, 62, 0.35)";
      ctx.fillRect(b * bw, 270, bw, 8);
    }
  } else if (kind === "modern_grid") {
    ctx.fillStyle = "#d9d6cc";
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = "rgb(214, 214, 214)";
    rctx.fillRect(0, 0, W, H);
    const cols = 8;
    const rows = 8;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = "#b5b0a5";
      ctx.fillRect(0, r * rh, W, 5);
      fillHeightRect(hf, W, H, 0, r * rh, W, 6, 0.74);
      for (let col = 0; col < cols; col++) {
        drawInteriorWindowDetail(
          ctx, rctx, ectx, hf, W, H,
          col * cw + 6, r * rh + 10, cw - 12, rh - 18,
          r * 19.3 + col * 7.1, col * 3.7, 0.55, 0.42
        );
      }
    }
  } else if (kind === "glass_tower") {
    ctx.fillStyle = "#294052";
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = "rgb(72, 72, 72)"; // metallic spandrels/mullions (~0.28)
    rctx.fillRect(0, 0, W, H);
    const cols = 10;
    const rows = 8;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = "#1c2c3a";
      ctx.fillRect(0, r * rh, W, 12);
      fillHeightRect(hf, W, H, 0, r * rh, W, 12, 0.72);
      for (let col = 0; col < cols; col++) {
        drawInteriorWindowDetail(
          ctx, rctx, ectx, hf, W, H,
          col * cw + 3, r * rh + 13, cw - 6, rh - 16,
          r * 31.7 + col * 11.9, r * 5.3, 0.48, 0.50
        );
      }
    }
    ctx.fillStyle = "#8a9aa8";
    for (let col = 0; col <= cols; col++) {
      ctx.fillRect(col * cw - 1, 0, 2, H);
      fillHeightRect(hf, W, H, col * cw - 1, 0, 2, H, 0.80);
    }
  } else if (kind === "hyatt_ribs") {
    ctx.fillStyle = "#c9c1b2";
    ctx.fillRect(0, 0, W, H);
    const rows = 8;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      const y = r * rh;
      ctx.fillStyle = "#d7d0c2";
      ctx.fillRect(0, y, W, rh * 0.44);
      fillHeightRect(hf, W, H, 0, y, W, rh * 0.44, 0.86);
      // Rain drip weathering along balcony underside
      ctx.fillStyle = "rgba(65, 58, 48, 0.25)";
      ctx.fillRect(0, y + rh * 0.39, W, rh * 0.05);

      for (let c0 = 0; c0 < 12; c0++) {
        const bx = c0 * (W / 12);
        drawInteriorWindowDetail(
          ctx, rctx, ectx, hf, W, H,
          bx + 7, y + rh * 0.47, W / 12 - 11, rh * 0.48,
          r * 13.7 + c0 * 5.3, c0 * 2.9, 0.82, 0.56
        );
        ctx.fillStyle = "#b8b0a1";
        ctx.fillRect(bx, y, 6, rh);
        fillHeightRect(hf, W, H, bx, y, 6, rh, 0.88);
      }
    }
  } else if (kind === "brick_windows") {
    ctx.fillStyle = "#8a4233";
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = "rgb(232, 232, 232)"; // matte kiln-fired brick ~0.91
    rctx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 8) {
      ctx.fillStyle = y % 16 === 0 ? "rgba(55, 22, 16, 0.28)" : "rgba(182, 102, 76, 0.16)";
      ctx.fillRect(0, y, W, 2);
      fillHeightRect(hf, W, H, 0, y, W, 2, 0.46);
    }
    const cols = 6;
    const rows = 4;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = "#dfd9cc";
      ctx.fillRect(0, r * rh, W, 9);
      fillHeightRect(hf, W, H, 0, r * rh, W, 9, 0.82);
      for (let col = 0; col < cols; col++) {
        const cx = col * cw + cw * 0.5;
        const wy = r * rh + 24;
        ctx.fillStyle = "#e6e0d2";
        ctx.fillRect(cx - 21, wy - 5, 42, rh - 38);
        fillHeightRect(hf, W, H, cx - 21, wy - 5, 42, rh - 38, 0.72);
        drawInteriorWindowDetail(
          ctx, rctx, ectx, hf, W, H,
          cx - 16, wy, 32, rh - 48,
          r * 23.1 + col * 9.7, col * 6.1, 0.88, 0.45
        );
        ctx.fillStyle = "#e6e0d2";
        ctx.fillRect(cx - 16, wy + (rh - 48) * 0.48, 32, 3);
      }
    }
  } else if (kind === "storefront") {
    ctx.fillStyle = "#22262b";
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = "rgb(78, 78, 78)"; // architectural anodized bronze metal ~0.30
    rctx.fillRect(0, 0, W, H);
    ctx.fillStyle = "#3a3f46";
    ctx.fillRect(0, 0, W, 56);
    fillHeightRect(hf, W, H, 0, 0, W, 56, 0.84);
    ctx.fillStyle = "#525862";
    ctx.fillRect(0, 56, W, 10);
    fillHeightRect(hf, W, H, 0, 56, W, 10, 0.90);

    const bays = 4;
    const bw = W / bays;
    for (let b = 0; b < bays; b++) {
      const gx = b * bw + 12;
      const gw = bw - 24;
      drawInteriorWindowDetail(
        ctx, rctx, ectx, hf, W, H,
        gx, 78, gw, H - 102,
        b * 13.7 + 2.3, b * 4.1, 0.96, 0.15
      );
      ctx.fillStyle = "#181a1d";
      ctx.fillRect(gx - 4, H - 24, gw + 8, 24);
      fillHeightRect(hf, W, H, gx - 4, H - 24, gw + 8, 24, 0.78);
    }
  } else {
    // civic
    ctx.fillStyle = "#bfb8aa";
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = "rgb(218, 218, 218)";
    rctx.fillRect(0, 0, W, H);
    const cols = 6;
    const rows = 6;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = "#aba395";
      ctx.fillRect(0, r * rh, W, 4);
      fillHeightRect(hf, W, H, 0, r * rh, W, 4, 0.74);
      for (let col = 0; col < cols; col++) {
        drawInteriorWindowDetail(
          ctx, rctx, ectx, hf, W, H,
          col * cw + 10, r * rh + 14, cw - 20, rh - 24,
          r * 17.1 + col * 8.3, col * 5.9, 0.72, 0.50
        );
      }
    }
  }

  // Subtle macro masonry plaster grain on heightfield
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const idx = y * W + x;
      if (hf[idx] > 0.35) {
        const n = (hash2(x * 0.25, y * 0.25) - 0.5) * 0.04;
        hf[idx] = Math.min(1, Math.max(0, hf[idx] + n));
      }
    }
  }

  const normalRgba = computeSobelNormalRgba(hf, W, H, 3.0);
  const normCanvas = document.createElement("canvas");
  normCanvas.width = W;
  normCanvas.height = H;
  const nctx = normCanvas.getContext("2d")!;
  const normImg = nctx.createImageData(W, H);
  normImg.data.set(normalRgba);
  nctx.putImageData(normImg, 0, 0);

  const cfgTex = (c: HTMLCanvasElement, isSrgb: boolean, aniso: number): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = aniso;
    if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  const downsampleToHalf = (src: HTMLCanvasElement): HTMLCanvasElement => {
    const halfW = Math.max(1, src.width >> 1);
    const halfH = Math.max(1, src.height >> 1);
    const dst = document.createElement("canvas");
    dst.width = halfW;
    dst.height = halfH;
    const dctx = dst.getContext("2d")!;
    dctx.drawImage(src, 0, 0, halfW, halfH);
    return dst;
  };

  const bundle: FacadePbrAtlas = {
    map: cfgTex(mapCanvas, true, cappedAniso),
    roughnessMap: cfgTex(downsampleToHalf(roughCanvas), false, 1),
    normalMap: cfgTex(normCanvas, false, 1),
    emissiveMap: cfgTex(downsampleToHalf(emCanvas), true, 1),
  };
  facadeAtlasCache.set(kind, bundle);
  return bundle;
}

let cachedContactShadowTex: THREE.CanvasTexture | null = null;

/** Module-cached 128x128 radial Gaussian soft contact shadow alpha map (1 draw call for all moving entities). */
export function getCachedContactShadowTexture(): THREE.CanvasTexture {
  if (cachedContactShadowTex) return cachedContactShadowTex;
  const S = 128;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(S, S);
  const half = S * 0.5;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const dx = (x + 0.5 - half) / half;
      const dy = (y + 0.5 - half) / half;
      const r2 = dx * dx + dy * dy;
      const alpha = r2 >= 1 ? 0 : Math.exp(-r2 * 3.8) * (1.0 - r2);
      const idx = (y * S + x) * 4;
      img.data[idx] = 8;
      img.data[idx + 1] = 10;
      img.data[idx + 2] = 14;
      img.data[idx + 3] = Math.round(Math.min(1, Math.max(0, alpha * 0.92)) * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  cachedContactShadowTex = tex;
  return tex;
}

let cachedInteriorSuite: InteriorPbrSuite | null = null;

/**
 * Module-cached rich CPU-synthesized interior material maps (veined architectural marble terrazzo,
 * acoustic slatted oak ceiling, and high-contrast engineering SCADA / FEA / BESS / HVAC display).
 */
export function getCachedInteriorPbrSuite(anisotropy = 2): InteriorPbrSuite {
  const cappedAniso = Math.max(1, Math.min(2, anisotropy));
  if (cachedInteriorSuite) {
    cachedInteriorSuite.terrazzoMap.anisotropy = Math.min(2, Math.max(cachedInteriorSuite.terrazzoMap.anisotropy, cappedAniso));
    cachedInteriorSuite.ceilingOakMap.anisotropy = Math.min(2, Math.max(cachedInteriorSuite.ceilingOakMap.anisotropy, cappedAniso));
    return cachedInteriorSuite;
  }

  // 1. Veined marble terrazzo + matched roughness
  const S = 512;
  const tCanvas = document.createElement("canvas");
  tCanvas.width = S;
  tCanvas.height = S;
  const tctx = tCanvas.getContext("2d")!;
  const trCanvas = document.createElement("canvas");
  trCanvas.width = S;
  trCanvas.height = S;
  const trctx = trCanvas.getContext("2d")!;

  tctx.fillStyle = "#dcd4c5";
  tctx.fillRect(0, 0, S, S);
  trctx.fillStyle = "rgb(82, 82, 82)"; // polished stone ~0.32 roughness
  trctx.fillRect(0, 0, S, S);

  const tile = S / 4;
  for (let gy = 0; gy < 4; gy++) {
    for (let gx = 0; gx < 4; gx++) {
      const dark = (gx + gy) % 2 === 1;
      tctx.fillStyle = dark ? "#cfc6b4" : "#e3dccd";
      tctx.fillRect(gx * tile, gy * tile, tile, tile);
      trctx.fillStyle = dark ? "rgb(96, 96, 96)" : "rgb(74, 74, 74)";
      trctx.fillRect(gx * tile, gy * tile, tile, tile);
    }
  }
  // Subtle mineral veins + aggregate flecks
  tctx.strokeStyle = "rgba(130, 120, 106, 0.24)";
  tctx.lineWidth = 1.6;
  for (let v = 0; v < 18; v++) {
    tctx.beginPath();
    let vx = hash2(v, 1.3) * S;
    let vy = hash2(v, 2.7) * S;
    tctx.moveTo(vx, vy);
    for (let st = 0; st < 5; st++) {
      vx += (hash2(v * 3 + st, 4.1) - 0.35) * 90;
      vy += (hash2(v * 5 + st, 7.9) - 0.5) * 60;
      tctx.lineTo(vx, vy);
    }
    tctx.stroke();
  }
  for (let p = 0; p < 700; p++) {
    const px = hash2(p, 8.2) * S;
    const py = hash2(p, 3.4) * S;
    tctx.fillStyle = p % 3 === 0 ? "rgba(70,62,52,0.22)" : "rgba(255,252,246,0.34)";
    tctx.fillRect(px, py, 2.5, 2.5);
  }
  // Brass inlay joints (lower roughness ~0.18)
  tctx.strokeStyle = "rgba(182, 138, 62, 0.80)";
  tctx.lineWidth = 3;
  trctx.strokeStyle = "rgb(46, 46, 46)";
  trctx.lineWidth = 4;
  for (let i = 0; i <= 4; i++) {
    const p = i * tile;
    tctx.beginPath(); tctx.moveTo(p, 0); tctx.lineTo(p, S); tctx.stroke();
    tctx.beginPath(); tctx.moveTo(0, p); tctx.lineTo(S, p); tctx.stroke();
    trctx.beginPath(); trctx.moveTo(p, 0); trctx.lineTo(p, S); trctx.stroke();
    trctx.beginPath(); trctx.moveTo(0, p); trctx.lineTo(S, p); trctx.stroke();
  }

  // 2. Acoustic slatted oak ceiling
  const oCanvas = document.createElement("canvas");
  oCanvas.width = 512;
  oCanvas.height = 512;
  const octx = oCanvas.getContext("2d")!;
  octx.fillStyle = "#191512"; // black acoustic felt backing
  octx.fillRect(0, 0, 512, 512);
  for (let sx = 0; sx < 512; sx += 24) {
    const tone = Math.round((hash2(sx, 1.9) - 0.5) * 16);
    octx.fillStyle = `rgb(${112 + tone}, ${76 + Math.round(tone * 0.7)}, ${46 + Math.round(tone * 0.5)})`;
    octx.fillRect(sx + 2, 0, 16, 512);
    octx.fillStyle = "rgba(255, 224, 184, 0.12)";
    octx.fillRect(sx + 2, 0, 2, 512);
  }

  // 3. Engineering SCADA / FEA / BESS / HVAC Monitor Screen
  const scCanvas = document.createElement("canvas");
  scCanvas.width = 512;
  scCanvas.height = 256;
  const sctx = scCanvas.getContext("2d")!;
  sctx.fillStyle = "#08131d";
  sctx.fillRect(0, 0, 512, 256);
  sctx.strokeStyle = "rgba(79, 209, 224, 0.35)";
  sctx.lineWidth = 2;
  sctx.strokeRect(8, 8, 496, 240);
  // Subtle scope grid
  sctx.strokeStyle = "rgba(79, 209, 224, 0.12)";
  sctx.lineWidth = 1;
  for (let gx = 24; gx < 496; gx += 32) {
    sctx.beginPath(); sctx.moveTo(gx, 16); sctx.lineTo(gx, 240); sctx.stroke();
  }
  for (let gy = 24; gy < 240; gy += 32) {
    sctx.beginPath(); sctx.moveTo(16, gy); sctx.lineTo(496, gy); sctx.stroke();
  }
  // Waveform trace
  sctx.strokeStyle = "#4fd1e0";
  sctx.lineWidth = 3;
  sctx.beginPath();
  for (let px = 22; px <= 300; px += 8) {
    const py = 148 - Math.sin(px * 0.045) * 34 - Math.cos(px * 0.02) * 16;
    if (px === 22) sctx.moveTo(px, py);
    else sctx.lineTo(px, py);
  }
  sctx.stroke();
  // Telemetry bars
  const barColors = ["#10b981", "#4fd1e0", "#d48a28", "#10b981"];
  for (let b = 0; b < 4; b++) {
    sctx.fillStyle = barColors[b];
    const bh = 48 + b * 24;
    sctx.fillRect(334 + b * 36, 208 - bh, 22, bh);
  }
  sctx.fillStyle = "#f9f0e0";
  sctx.font = "bold 20px monospace";
  sctx.fillText("YMIR MEP // PV-BESS + Q4 FEA + HVAC", 22, 38);

  const mkRepeatTex = (c: HTMLCanvasElement, rx: number, ry: number, srgb: boolean, aniso: number): THREE.CanvasTexture => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.anisotropy = aniso;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  const scadaTex = new THREE.CanvasTexture(scCanvas);
  scadaTex.colorSpace = THREE.SRGBColorSpace;

  cachedInteriorSuite = {
    terrazzoMap: mkRepeatTex(tCanvas, 3, 3, true, cappedAniso),
    terrazzoRoughnessMap: mkRepeatTex(trCanvas, 3, 3, false, 1),
    ceilingOakMap: mkRepeatTex(oCanvas, 4, 3, true, cappedAniso),
    scadaScreenMap: scadaTex,
    scadaScreenEmissiveMap: scadaTex,
  };
  return cachedInteriorSuite;
}

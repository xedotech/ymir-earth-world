import * as THREE from "three";
import { closedExtrusion } from "./closedExtrusion";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type {
  BuildingFootprint,
  InspectableStation,
  PackRunResult,
  RealEarthSiteTwin,
  VehicleTelemetry,
  WalkWaypoint,
  WeatherOverride,
} from "../types";
import { api } from "../api";
import {
  bakeUrbanRadiosityVertexColors,
  buildOccluderGrid,
  getCachedContactShadowTexture,
  getCachedFacadePbrAtlas,
  getCachedInteriorPbrSuite,
} from "./cpuComputeGraphics";
import { DistrictSoundscape } from "./spatialAudio";
import { computeSolarDirectionENU } from "./solarEphemeris";
import {
  computeBuildingFacadeDoorAnchor,
  computeBuildingParapetSegments,
  computeRoadCurbSegments,
  computeTerrainAnchoredFoundationDrop,
  detectRoadIntersections,
} from "./streetscapeHelpers";

export type BuildingInteriorLevel = "ground" | "sky";

// Properly licensed CC0 1.0 Poly Haven PBR textures (diffuse + normal maps)
const DISTRICT_ASSETS = {
  asphaltColor: new URL("../assets/coastal/asphalt-color.jpg", import.meta.url).href,
  asphaltNormal: new URL("../assets/coastal/asphalt-normal.jpg", import.meta.url).href,
  concreteColor: new URL("../assets/coastal/concrete-color.jpg", import.meta.url).href,
  concreteNormal: new URL("../assets/coastal/concrete-normal.jpg", import.meta.url).href,
  sandstoneColor: new URL("../assets/district/sandstone-color.jpg", import.meta.url).href,
  sandstoneNormal: new URL("../assets/district/sandstone-normal.jpg", import.meta.url).href,
  brickColor: new URL("../assets/district/brick-color.jpg", import.meta.url).href,
  brickNormal: new URL("../assets/district/brick-normal.jpg", import.meta.url).href,
  paversColor: new URL("../assets/district/pavers-color.jpg", import.meta.url).href,
  paversNormal: new URL("../assets/district/pavers-normal.jpg", import.meta.url).href,
} as const;

export interface DistrictSceneController {
  sampleTerrainY: (x: number, z: number) => number;
  sampleWalkFloorY: (x: number, z: number) => number;
  resolveWalkCollision: (x: number, z: number, prevX: number, prevZ: number) => [number, number];
  isInsideBuilding: (pos: THREE.Vector3) => string | null;
  pickInteriorEquipmentAtRay: (raycaster: THREE.Raycaster) => "pv" | "fea" | "hvac" | "elevator" | null;
  pickBuildingAtRay: (raycaster: THREE.Raycaster) => BuildingFootprint | null;
  enterBuildingInterior: (
    b: BuildingFootprint,
    level?: BuildingInteriorLevel
  ) => { pos: THREE.Vector3; look: THREE.Vector3; label: string; level: BuildingInteriorLevel } | null;
  getActiveBuildingInteriorLevel: () => BuildingInteriorLevel | null;
  setShaderDetailMode: (lowGpuFast: boolean) => void;
  isLowGpuFastMode: () => boolean;
  setTideOffsetM: (offsetM: number) => void;
  getBayWaterY: () => number;
  exitBuildingInterior: () => { pos: THREE.Vector3; look: THREE.Vector3 } | null;
  getActiveBuildingInterior: () => BuildingFootprint | null;
  getDefaultWalkStart: () => { pos: THREE.Vector3; look: THREE.Vector3 };
  getWalkSplinePose: (u: number, outPos: THREE.Vector3, outLook: THREE.Vector3) => void;
  getWaypointPose: (idx: number) => { pos: THREE.Vector3; look: THREE.Vector3; waypoint: WalkWaypoint } | null;
  getStationClickables: () => Array<{ mesh: THREE.Object3D; station: InspectableStation }>;
  getNearestStation: (pos: THREE.Vector3, maxDist?: number) => InspectableStation | null;
  getNearestEnterableBuilding: (pos: THREE.Vector3, maxEdgeDist?: number) => BuildingFootprint | null;
  getBuildingDoorPose: (b: BuildingFootprint) => { pos: THREE.Vector3; look: THREE.Vector3 } | null;
  getVehicleExitPose: () => { pos: THREE.Vector3; look: THREE.Vector3 };
  updateDriveVehicle: (params: {
    dt: number;
    throttle: number;
    brake: number;
    steer: number;
    handbrake: boolean;
    weather: "clear" | "rain" | "fog" | "dust" | "snow";
    sunHour: number;
    cameraView: "chase" | "hood";
    headlightsOn: boolean;
    camera: THREE.PerspectiveCamera;
    controls: { target: THREE.Vector3 };
  }) => VehicleTelemetry;
  getVehicleTelemetry: (active: boolean) => VehicleTelemetry;
  triggerHorn: () => void;
  setAudioEnabled: (on: boolean) => void;
  triggerFootstep: (wet: boolean) => void;
  getAudioSummary: () => string;
  getCpuComputeSummary: () => string;
  update: (params: {
    t: number;
    dt: number;
    sunHour: number;
    weather: "clear" | "rain" | "fog" | "dust" | "snow";
    weatherEnabled: boolean;
    windSpeedMs: number;
    camera: THREE.PerspectiveCamera;
    sunLight: THREE.DirectionalLight;
    hemiLight: THREE.HemisphereLight;
    rimLight: THREE.DirectionalLight;
    activeResult: PackRunResult | null;
    selectedStationId: string | null;
    renderer?: THREE.WebGLRenderer;
  }) => void;
  dispose: () => void;
}

/** Normalize geometry attributes so BufferGeometryUtils.mergeGeometries never fails. */
function normalizeForMerge(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = raw.index ? raw.toNonIndexed() : raw.clone();
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const count = geo.attributes.position.count;
  if (!geo.attributes.uv) {
    geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  for (const attr of Object.keys(geo.attributes)) {
    if (attr !== "position" && attr !== "normal" && attr !== "uv") {
      geo.deleteAttribute(attr);
    }
  }
  return geo;
}

/** Normalize raw geometry first (stripping non-merged attrs), then assign uniform vertex colors for 1-DC merged batches. */
function pushColoredGeo(bucket: THREE.BufferGeometry[], raw: THREE.BufferGeometry, hex: number): void {
  const norm = normalizeForMerge(raw);
  raw.dispose();
  const count = norm.attributes.position.count;
  const cols = new Float32Array(count * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < count; i++) {
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  norm.setAttribute("color", new THREE.BufferAttribute(cols, 3));
  bucket.push(norm);
}

/** Apply distortion-free world-meter UVs even on angled San Francisco diagonal walls. */
function applyWorldWallUVs(geo: THREE.BufferGeometry, tileW: number, tileH: number, baseY: number): void {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  if (!pos || !norm || !uv) return;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    if (Math.abs(ny) > 0.72) {
      uv.setXY(i, px / tileW, pz / tileW);
    } else {
      const horizLen = Math.hypot(nx, nz) || 1.0;
      const tx = -nz / horizLen;
      const tz = nx / horizLen;
      const u = (px * tx + pz * tz) / tileW;
      const v = (py - baseY) / tileH;
      uv.setXY(i, u, v);
    }
  }
  uv.needsUpdate = true;
}

/** Monocrystalline rooftop solar PV module grid texture (dark silicon cells + silver busbars + aluminum frame). */
function createRooftopPvTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#b8c2cc";
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = "#112442";
  ctx.fillRect(6, 6, 244, 244);
  ctx.strokeStyle = "#48688e";
  ctx.lineWidth = 2;
  for (let i = 1; i < 6; i++) {
    const x = 6 + (244 * i) / 6;
    ctx.beginPath();
    ctx.moveTo(x, 6);
    ctx.lineTo(x, 250);
    ctx.stroke();
  }
  for (let j = 1; j < 4; j++) {
    const y = 6 + (244 * j) / 4;
    ctx.beginPath();
    ctx.moveTo(6, y);
    ctx.lineTo(250, y);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Iconic San Francisco Ferry Building 22-foot Roman-numeral clock dial texture. */
function createFerryClockDialTexture(): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const cx = S / 2;
  const cy = S / 2;

  ctx.clearRect(0, 0, S, S);
  // Outer carved stone ring shadow
  ctx.beginPath();
  ctx.arc(cx, cy, 242, 0, Math.PI * 2);
  ctx.fillStyle = "#5a564c";
  ctx.fill();

  // Bright ivory-white chapter ring
  ctx.beginPath();
  ctx.arc(cx, cy, 232, 0, Math.PI * 2);
  ctx.fillStyle = "#f4f1e6";
  ctx.fill();

  // Inner pale slate-green glass center dial
  ctx.beginPath();
  ctx.arc(cx, cy, 148, 0, Math.PI * 2);
  ctx.fillStyle = "#cfd6d1";
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "#3a3833";
  ctx.stroke();

  // Minute tick marks
  for (let i = 0; i < 60; i++) {
    const a = (i / 60) * Math.PI * 2 - Math.PI / 2;
    const r0 = i % 5 === 0 ? 210 : 219;
    const r1 = 228;
    ctx.strokeStyle = "#2b2926";
    ctx.lineWidth = i % 5 === 0 ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.stroke();
  }

  // Roman numerals
  const numerals = ["XII", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI"];
  ctx.fillStyle = "#23211e";
  ctx.font = "bold 40px Georgia, serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  numerals.forEach((num, idx) => {
    const a = (idx / 12) * Math.PI * 2 - Math.PI / 2;
    const tx = cx + Math.cos(a) * 182;
    const ty = cy + Math.sin(a) * 182;
    ctx.save();
    ctx.translate(tx, ty);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillText(num, 0, 0);
    ctx.restore();
  });

  // Center rosette
  ctx.beginPath();
  ctx.arc(cx, cy, 18, 0, Math.PI * 2);
  ctx.fillStyle = "#2f2d29";
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Checkered Harry Bridges Plaza paving pattern matching real Ferry Plaza reference. */
function createHarryBridgesPlazaTexture(): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const cells = 8;
  const step = S / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const dark = (x + y) % 2 === 0;
      ctx.fillStyle = dark ? "#8e9192" : "#c6c4bc";
      ctx.fillRect(x * step, y * step, step, step);
      ctx.strokeStyle = "rgba(45,45,45,0.28)";
      ctx.lineWidth = 2;
      ctx.strokeRect(x * step, y * step, step, step);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9, 7);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Polished diamond marble terrazzo concourse floor with brass divider strips for Ferry Building Grand Nave. */
function createTerrazzoFloorTexture(): THREE.CanvasTexture {
  const S = 512;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#dbd4c4";
  ctx.fillRect(0, 0, S, S);
  const step = S / 4;
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? "#e2dccd" : "#cfc7b6";
      ctx.fillRect(x * step, y * step, step, step);
      ctx.fillStyle = (x + y) % 2 === 0 ? "#9e9788" : "#bdb5a4";
      ctx.beginPath();
      ctx.moveTo(x * step + step * 0.5, y * step + 14);
      ctx.lineTo(x * step + step - 14, y * step + step * 0.5);
      ctx.lineTo(x * step + step * 0.5, y * step + step - 14);
      ctx.lineTo(x * step + 14, y * step + step * 0.5);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.strokeStyle = "rgba(182, 138, 62, 0.72)";
  ctx.lineWidth = 3;
  for (let i = 0; i <= 4; i++) {
    ctx.beginPath();
    ctx.moveTo(i * step, 0);
    ctx.lineTo(i * step, S);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i * step);
    ctx.lineTo(S, i * step);
    ctx.stroke();
  }
  for (let i = 0; i < 650; i++) {
    const px = (i * 97) % S;
    const py = (i * 193) % S;
    ctx.fillStyle = i % 3 === 0 ? "rgba(90,82,70,0.18)" : "rgba(255,252,245,0.28)";
    ctx.fillRect(px, py, 2, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(14, 7);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural moving water normal map for San Francisco Bay. */
function createWaterNormalTexture(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement("canvas");
  c.width = S;
  c.height = S;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = (x / S) * Math.PI * 2;
      const v = (y / S) * Math.PI * 2;
      const dx = Math.cos(u * 4 + v * 2) * 0.35 + Math.cos(u * 9 - v * 5) * 0.2;
      const dy = Math.sin(v * 5 - u * 2) * 0.35 + Math.sin(u * 6 + v * 8) * 0.2;
      const idx = (y * S + x) * 4;
      img.data[idx] = Math.round((dx * 0.5 + 0.5) * 255);
      img.data[idx + 1] = Math.round((dy * 0.5 + 0.5) * 255);
      img.data[idx + 2] = 240;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(22, 22);
  return tex;
}

/** Create procedural solar cell texture for Ferry Plaza microgrid canopy. */
function createDistrictSolarTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#0b2244";
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = "rgba(130, 200, 255, 0.55)";
  ctx.lineWidth = 2;
  for (let x = 0; x <= 512; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }
  for (let y = 0; y <= 256; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(512, y);
    ctx.stroke();
  }
  ctx.strokeStyle = "#cbd5e1";
  ctx.lineWidth = 7;
  ctx.strokeRect(4, 4, 504, 248);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Build a ribbon mesh along a polyline at specified half-width and Y offset above terrain. */
function buildRoadRibbonGeometry(
  pts: number[][],
  halfWidth: number,
  yOffset: number,
  sampleY: (x: number, z: number) => number,
  uvRepeatMeters = 8.0
): THREE.BufferGeometry | null {
  if (pts.length < 2) return null;
  const positions: number[] = [];
  const uvs: number[] = [];
  let accumDist = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, z0] = pts[i];
    const [x1, z1] = pts[i + 1];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.25) continue;
    const nx = (-dz / len) * halfWidth;
    const nz = (dx / len) * halfWidth;
    const y0 = sampleY(x0, z0) + yOffset;
    const y1 = sampleY(x1, z1) + yOffset;
    const v0 = accumDist / uvRepeatMeters;
    const v1 = (accumDist + len) / uvRepeatMeters;
    accumDist += len;

    // Two triangles per road quad segment
    const ax = x0 + nx, az = z0 + nz;
    const bx = x0 - nx, bz = z0 - nz;
    const cx = x1 + nx, cz = z1 + nz;
    const dxp = x1 - nx, dzp = z1 - nz;

    positions.push(
      ax, y0, az, bx, y0, bz, cx, y1, cz,
      bx, y0, bz, dxp, y1, dzp, cx, y1, cz
    );
    uvs.push(
      0, v0, 1, v0, 0, v1,
      1, v0, 1, v1, 0, v1
    );
  }
  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

/** Point-in-polygon check for collision avoidance against real OSM footprints. */
function pointInPolygon2D(x: number, z: number, poly: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Minimum 2D Euclidean distance from point (x, z) to polygon boundary segments (0 if inside). */
function minDistanceToPolygonEdges2D(x: number, z: number, poly: number[][]): number {
  if (!poly || poly.length < 3) return Infinity;
  if (pointInPolygon2D(x, z, poly)) return 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x0, z0] = poly[i];
    const [x1, z1] = poly[(i + 1) % poly.length];
    const vx = x1 - x0;
    const vz = z1 - z0;
    const lenSq = vx * vx + vz * vz;
    const t = lenSq > 1e-6 ? THREE.MathUtils.clamp(((x - x0) * vx + (z - z0) * vz) / lenSq, 0, 1) : 0;
    const px = x0 + vx * t;
    const pz = z0 + vz * t;
    const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (d2 < bestDistSq) bestDistSq = d2;
  }
  return Math.sqrt(bestDistSq);
}

/** Minimum inscribed perpendicular half-extent inside an OSM footprint polygon. */
function computeInscribedHalfExtent(poly: number[][], cx: number, cz: number, areaM2: number): number {
  if (!poly || poly.length < 3) {
    return Math.sqrt(Math.max(48, areaM2)) * 0.42;
  }
  let minEdgeDist = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [x0, z0] = poly[i];
    const [x1, z1] = poly[(i + 1) % poly.length];
    const vx = x1 - x0;
    const vz = z1 - z0;
    const segLen = Math.hypot(vx, vz);
    if (segLen < 0.25) continue;
    const t = THREE.MathUtils.clamp(((cx - x0) * vx + (cz - z0) * vz) / (segLen * segLen), 0, 1);
    const px = x0 + vx * t;
    const pz = z0 + vz * t;
    const d = Math.hypot(cx - px, cz - pz);
    if (d < minEdgeDist) minEdgeDist = d;
  }
  return Number.isFinite(minEdgeDist) && minEdgeDist > 1.2
    ? minEdgeDist
    : Math.sqrt(Math.max(48, areaM2)) * 0.42;
}

/**
 * Create the complete 1:1 meter Real-World District Twin scene (default: San Francisco Embarcadero & Ferry Building).
 * Works seamlessly both for our flagship real-OSM+DEM district AND for any searched GPS coordinates on Earth.
 */
export function createRealDistrictScene(
  scene: THREE.Scene,
  twin: RealEarthSiteTwin,
  anisotropy: number,
  initialLowGpuFast = false
): DistrictSceneController {
  const isSF = twin.district_id === "sf_embarcadero";
  const isLondon = twin.district_id === "london_southbank";
  const isTokyo = twin.district_id === "tokyo_shibuya";
  const isLagos = twin.district_id === "lagos_victoria_island";
  const isSydney = twin.district_id === "sydney_harbour";
  const isSaoPaulo = twin.district_id === "saopaulo_paulista";
  const londonPavCenter: [number, number] =
    (isLondon && twin.inspectable_stations?.find((s) => s.id === "station_london_microgrid")?.pos_m) || [14.0, 12.0];
  const sydneyPavCenter: [number, number] =
    (isSydney && twin.inspectable_stations?.find((s) => s.id === "station_sydney_microgrid")?.pos_m) || [0.0, 30.0];
  const spPavCenter: [number, number] =
    (isSaoPaulo && twin.inspectable_stations?.find((s) => s.id === "station_sp_microgrid")?.pos_m) || [42.0, 0.0];
  const FB_CX = 50.8;
  const FB_CZ = -16.2;
  const FB_ROT_Y = -0.939;
  const fbCos = Math.cos(FB_ROT_Y);
  const fbSin = Math.sin(FB_ROT_Y);
  const worldToFerryLocal = (wx: number, wz: number): [number, number] => [
    (wx - FB_CX) * fbCos - (wz - FB_CZ) * fbSin,
    (wx - FB_CX) * fbSin + (wz - FB_CZ) * fbCos,
  ];
  const ferryLocalToWorld = (lx: number, lz: number): [number, number] => [
    FB_CX + lx * fbCos + lz * fbSin,
    FB_CZ - lx * fbSin + lz * fbCos,
  ];
  const root = new THREE.Group();
  root.name = isSF ? "SF_Embarcadero_Real_District" : "Real_Earth_District";
  scene.add(root);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const textures: THREE.Texture[] = [];
  const instancedMeshes: THREE.InstancedMesh[] = [];
  const texLoader = new THREE.TextureLoader();

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };
  const loadPbrTex = (url: string, isColor: boolean, repeat = 1): THREE.Texture => {
    const t = texLoader.load(url);
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
    t.anisotropy = anisotropy;
    textures.push(t);
    return t;
  };
  const pbrToggleMats: Array<{
    mat: THREE.MeshStandardMaterial;
    fullNormal: THREE.Texture | null;
    fullRough: THREE.Texture | null;
    fullRoughness: number;
    fastRoughness: number;
  }> = [];
  const registerPbrToggleMat = (mat: THREE.MeshStandardMaterial, fastRoughness: number): void => {
    pbrToggleMats.push({
      mat,
      fullNormal: mat.normalMap,
      fullRough: mat.roughnessMap,
      fullRoughness: mat.roughness,
      fastRoughness,
    });
  };
  let lowGpuFastActive = Boolean(initialLowGpuFast);
  let lampPoleArmMesh: THREE.InstancedMesh | null = null;

  // --- 1. Real Copernicus DEM Terrain Height Sampler ---
  // In SF Embarcadero, the seawall/plaza sits cleanly at 0.0m local datum, gently rising west into Financial District
  // and dropping below Bay water level east of the Embarcadero seawall line.
  const dem = twin.dem;
  const sampleTerrainY = (x: number, z: number): number => {
    if (isSF) {
      // Signed distance east of the Embarcadero seawall line passing through (78, -28) with bay normal (+0.807, -0.591)
      const distEastOfSeawall = (x - 86.0) * 0.807 + (z + 24.0) * -0.591;
      if (distEastOfSeawall > 32.0) {
        return -2.4;
      }
      if (distEastOfSeawall > 24.0) {
        const f = (distEastOfSeawall - 24.0) / 8.0;
        return -2.4 * f;
      }
      // Gentle real topographic rise west of Market St & Embarcadero Plaza from Copernicus DEM
      if (dem && dem.elevation_m.length === dem.grid_n) {
        const u = THREE.MathUtils.clamp((x - (dem.center_m[0] - dem.width_m * 0.5)) / dem.width_m, 0, 1);
        const v = THREE.MathUtils.clamp((z - (dem.center_m[1] - dem.depth_m * 0.5)) / dem.depth_m, 0, 1);
        const gx = u * (dem.grid_n - 1);
        const gz = v * (dem.grid_n - 1);
        const x0 = Math.floor(gx), z0 = Math.floor(gz);
        const x1 = Math.min(dem.grid_n - 1, x0 + 1), z1 = Math.min(dem.grid_n - 1, z0 + 1);
        const fx = gx - x0, fz = gz - z0;
        const e00 = dem.elevation_m[z0][x0];
        const e10 = dem.elevation_m[z0][x1];
        const e01 = dem.elevation_m[z1][x0];
        const e11 = dem.elevation_m[z1][x1];
        const elev = (e00 * (1 - fx) + e10 * fx) * (1 - fz) + (e01 * (1 - fx) + e11 * fx) * fz;
        // Keep the flat reclaimed Embarcadero corridor (within 110m of seawall) smooth at ~0m, rise smoothly westward
        const distWest = Math.max(0, -distEastOfSeawall - 95.0);
        const blend = THREE.MathUtils.clamp(distWest / 140.0, 0, 1);
        return Math.max(0, (elev - 4.0) * 0.42 * blend);
      }
      return 0.0;
    }
    if (dem && dem.elevation_m.length === dem.grid_n) {
      const centerElev = dem.elevation_m[Math.floor(dem.grid_n / 2)][Math.floor(dem.grid_n / 2)];
      const u = THREE.MathUtils.clamp((x - (dem.center_m[0] - dem.width_m * 0.5)) / dem.width_m, 0, 1);
      const v = THREE.MathUtils.clamp((z - (dem.center_m[1] - dem.depth_m * 0.5)) / dem.depth_m, 0, 1);
      const gx = u * (dem.grid_n - 1);
      const gz = v * (dem.grid_n - 1);
      const x0 = Math.floor(gx), z0 = Math.floor(gz);
      const x1 = Math.min(dem.grid_n - 1, x0 + 1), z1 = Math.min(dem.grid_n - 1, z0 + 1);
      const fx = gx - x0, fz = gz - z0;
      const elev =
        (dem.elevation_m[z0][x0] * (1 - fx) + dem.elevation_m[z0][x1] * fx) * (1 - fz) +
        (dem.elevation_m[z1][x0] * (1 - fx) + dem.elevation_m[z1][x1] * fx) * fz;
      return THREE.MathUtils.clamp((elev - centerElev) * 0.35, -8.0, 18.0);
    }
    return 0.0;
  };

  // --- 2. Physically-Inspired Dynamic Sky Dome (Sunrise / Daylight / Golden Hour / Night Stars / Overcast) ---
  const skyUniforms = {
    uZenith: { value: new THREE.Color(0x2867a8) },
    uHorizon: { value: new THREE.Color(0xaecbe0) },
    uSunDir: { value: new THREE.Vector3(-0.4, 0.7, 0.4).normalize() },
    uSunColor: { value: new THREE.Color(0xfff0cc) },
    uNightFactor: { value: 0.0 },
    uOvercast: { value: 0.0 },
    uTime: { value: 0.0 },
  };
  const skyMat = trackMat(
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: skyUniforms,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uNightFactor;
        uniform float uOvercast;
        uniform float uTime;
        varying vec3 vWorldDir;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float noise2D(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
        }

        float fbmCloud(vec2 p) {
          float sum = 0.65 * noise2D(p);
          sum += 0.35 * noise2D(p * 2.15 + vec2(13.7, 7.3));
          return sum;
        }

        float hash31(vec3 p) {
          p = fract(p * 0.1031);
          p += dot(p, p.yzx + 33.33);
          return fract((p.x + p.y) * p.z);
        }

        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uZenith, pow(h, 0.55));
          // Mie solar scattering & visible solar disc
          float sunDot = max(dot(d, normalize(uSunDir)), 0.0);
          float halo = pow(sunDot, 12.0) * 0.32 * (1.0 - uOvercast * 0.85) * (1.0 - uNightFactor);
          float disc = smoothstep(0.9985, 0.9996, sunDot) * 2.2 * (1.0 - uOvercast * 0.9) * (1.0 - uNightFactor);
          col += uSunColor * (halo + disc);

          // Procedural wind-driven cumulus/stratus cloud deck (+0 DC)
          float cloudAlpha = 0.0;
          if (d.y > 0.03) {
            vec2 cloudUv = d.xz / (d.y + 0.16) * 0.62 + vec2(uTime * 0.42, uTime * 0.16);
            float cVal = fbmCloud(cloudUv);
            vec2 sunOffsetDir = normalize(uSunDir.xz + vec2(0.0001));
            float cSun = noise2D(cloudUv + sunOffsetDir * 0.14);
            float cLow = mix(0.55, 0.27, uOvercast);
            float cHigh = mix(0.80, 0.60, uOvercast);
            float horizonFade = smoothstep(0.03, 0.22, d.y);
            cloudAlpha = smoothstep(cLow, cHigh, cVal) * horizonFade * mix(0.76, 0.94, uOvercast);
            float puffLight = clamp((cVal - cSun) * 1.65 + 0.62, 0.22, 1.0);
            vec3 cloudLit = mix(vec3(0.95, 0.96, 0.98), uSunColor * 1.12, 0.26 + 0.44 * pow(sunDot, 3.0));
            vec3 cloudShade = mix(uHorizon * 0.84, vec3(0.52, 0.58, 0.68), 0.42 + uOvercast * 0.35);
            vec3 cloudCol = mix(cloudShade, cloudLit, puffLight) * mix(1.0, 0.12, uNightFactor);
            col = mix(col, cloudCol, cloudAlpha);
          }

          // Crisp pinpoint night stars in upper hemisphere
          if (uNightFactor > 0.15 && d.y > 0.08 && uOvercast < 0.7) {
            vec3 sp = d * 360.0;
            vec3 cell = floor(sp);
            vec3 f = fract(sp) - 0.5;
            float rnd = hash31(cell);
            if (rnd > 0.9968 && length(f) < 0.24) {
              float starBright = smoothstep(0.9968, 0.9996, rnd) * uNightFactor * (1.0 - uOvercast) * smoothstep(0.08, 0.32, d.y) * (1.0 - cloudAlpha * 0.9);
              col += vec3(0.88, 0.94, 1.0) * starBright * 1.15;
            }
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    })
  );
  const skyDome = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(560, 28, 20)), skyMat);
  skyDome.renderOrder = 999;
  skyDome.userData.excludeFromGlb = true;
  root.add(skyDome);

  // --- 3. Displaced Copernicus DEM Ground + Exact-Aligned ESRI World Imagery Context ---
  const concreteColor = loadPbrTex(DISTRICT_ASSETS.concreteColor, true, 48);
  const concreteNormal = loadPbrTex(DISTRICT_ASSETS.concreteNormal, false, 48);
  const asphaltColor = loadPbrTex(DISTRICT_ASSETS.asphaltColor, true, 1);
  const asphaltNormal = loadPbrTex(DISTRICT_ASSETS.asphaltNormal, false, 1);
  const sandstoneColor = loadPbrTex(DISTRICT_ASSETS.sandstoneColor, true, 1);
  const sandstoneNormal = loadPbrTex(DISTRICT_ASSETS.sandstoneNormal, false, 1);
  const brickColor = loadPbrTex(DISTRICT_ASSETS.brickColor, true, 1);
  const brickNormal = loadPbrTex(DISTRICT_ASSETS.brickNormal, false, 1);
  const paversColor = loadPbrTex(DISTRICT_ASSETS.paversColor, true, 14);
  const paversNormal = loadPbrTex(DISTRICT_ASSETS.paversNormal, false, 14);

  const terrainSpan = 740;
  const terrainGeo = trackGeo(new THREE.PlaneGeometry(terrainSpan, terrainSpan, 46, 46));
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position;
  for (let i = 0; i < tPos.count; i++) {
    const x = tPos.getX(i);
    const z = tPos.getZ(i);
    tPos.setY(i, sampleTerrainY(x, z));
  }
  terrainGeo.computeVertexNormals();
  const terrainMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9b988f,
      map: concreteColor,
      normalMap: concreteNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.88,
      metalness: 0.04,
    })
  );
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  root.add(terrainMesh);
  registerPbrToggleMat(terrainMat, 0.88);

  // Exact Web-Mercator-aligned ESRI World Imagery aerial tile blended subtly across the ground context
  let disposed = false;
  texLoader.load(
    api.satelliteTileUrl(twin.lat, twin.lon, twin.tile_zoom || 16),
    (satTex) => {
      if (disposed) {
        satTex.dispose();
        return;
      }
      satTex.colorSpace = THREE.SRGBColorSpace;
      satTex.anisotropy = anisotropy;
      textures.push(satTex);
      const span = Math.max(260, Math.min(720, twin.tile_span_m || 480));
      const offX = twin.tile_offset_m?.[0] ?? 0;
      const offZ = twin.tile_offset_m?.[1] ?? 0;
      const satGeo = trackGeo(new THREE.PlaneGeometry(span, span, 24, 24));
      satGeo.rotateX(-Math.PI / 2);
      const sp = satGeo.attributes.position;
      for (let i = 0; i < sp.count; i++) {
        const wx = sp.getX(i) + offX;
        const wz = sp.getZ(i) + offZ;
        sp.setY(i, sampleTerrainY(wx, wz) + 0.025);
      }
      satGeo.computeVertexNormals();
      const satMat = trackMat(
        new THREE.MeshStandardMaterial({
          map: satTex,
          roughness: 0.92,
          metalness: 0.02,
          transparent: true,
          opacity: isSF ? 0.58 : 0.85,
          polygonOffset: true,
          polygonOffsetFactor: -1,
        })
      );
      const satMesh = new THREE.Mesh(satGeo, satMat);
      satMesh.position.set(offX, 0, offZ);
      satMesh.receiveShadow = true;
      root.add(satMesh);
    },
    undefined,
    () => {
      /* Offline clean concrete/paver fallback */
    }
  );

  // --- 4. Animated Waterfronts, Piers & Global OSM Rivers / Canals ---
  const waterNormal = createWaterNormalTexture();
  textures.push(waterNormal);
  let bayWaterMat: THREE.MeshStandardMaterial | null = null;
  let sfBayMesh: THREE.Mesh | null = null;
  let sfTideOffsetM = 0;
  let ferryBoatGroup: THREE.Group | null = null;
  const nightEmissiveMats: Array<{ mat: THREE.MeshStandardMaterial; base: number; nightPeak: number }> = [];

  const hasMappedWater = (twin.water_polygons?.length || 0) > 0 || (twin.waterways?.length || 0) > 0;
  if (isSF || hasMappedWater) {
    bayWaterMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a5a76,
        normalMap: waterNormal,
        normalScale: new THREE.Vector2(0.65, 0.65),
        roughness: 0.14,
        metalness: 0.58,
      })
    );
    registerPbrToggleMat(bayWaterMat, 0.22);
  }

  if (hasMappedWater && bayWaterMat) {
    const waterGeos: THREE.BufferGeometry[] = [];
    (twin.water_polygons || []).forEach((poly) => {
      if (!poly || poly.length < 3) return;
      const sh = new THREE.Shape();
      let cx = 0;
      let cz = 0;
      poly.forEach(([px, pz], idx) => {
        cx += px;
        cz += pz;
        if (idx === 0) sh.moveTo(px, -pz);
        else sh.lineTo(px, -pz);
      });
      sh.closePath();
      cx /= poly.length;
      cz /= poly.length;
      const wg = new THREE.ShapeGeometry(sh);
      wg.rotateX(-Math.PI / 2);
      const wy = sampleTerrainY(cx, cz) + 0.052;
      wg.translate(0, wy, 0);
      const posAttr = wg.attributes.position;
      const uvArr = new Float32Array(posAttr.count * 2);
      for (let i = 0; i < posAttr.count; i++) {
        uvArr[i * 2] = posAttr.getX(i) / 16.0;
        uvArr[i * 2 + 1] = posAttr.getZ(i) / 16.0;
      }
      wg.setAttribute("uv", new THREE.BufferAttribute(uvArr, 2));
      waterGeos.push(normalizeForMerge(wg));
      wg.dispose();
    });
    (twin.waterways || []).forEach((ww) => {
      if (!ww?.points_m || ww.points_m.length < 2) return;
      const rg = buildRoadRibbonGeometry(ww.points_m, Math.max(2.0, ww.width_m * 0.5), 0.056, sampleTerrainY, 14.0);
      if (rg) waterGeos.push(normalizeForMerge(rg));
    });
    if (waterGeos.length > 0) {
      const mergedWater = trackGeo(mergeGeometries(waterGeos, false));
      waterGeos.forEach((g) => g.dispose());
      const waterMesh = new THREE.Mesh(mergedWater, bayWaterMat);
      waterMesh.receiveShadow = true;
      root.add(waterMesh);
    }
  }

  if ((twin.green_polygons?.length || 0) > 0) {
    const greenGeos: THREE.BufferGeometry[] = [];
    (twin.green_polygons || []).forEach((poly) => {
      if (!poly || poly.length < 3) return;
      const sh = new THREE.Shape();
      let cx = 0;
      let cz = 0;
      poly.forEach(([px, pz], idx) => {
        cx += px;
        cz += pz;
        if (idx === 0) sh.moveTo(px, -pz);
        else sh.lineTo(px, -pz);
      });
      sh.closePath();
      cx /= poly.length;
      cz /= poly.length;
      const gg = new THREE.ShapeGeometry(sh);
      gg.rotateX(-Math.PI / 2);
      gg.translate(0, sampleTerrainY(cx, cz) + 0.030, 0);
      greenGeos.push(normalizeForMerge(gg));
      gg.dispose();
    });
    if (greenGeos.length > 0) {
      const mergedGreen = trackGeo(mergeGeometries(greenGeos, false));
      greenGeos.forEach((g) => g.dispose());
      const greenMesh = new THREE.Mesh(
        mergedGreen,
        trackMat(new THREE.MeshStandardMaterial({ color: 0x466d3c, roughness: 0.94, metalness: 0.02 }))
      );
      greenMesh.receiveShadow = true;
      root.add(greenMesh);
    }
  }

  if (isSF && bayWaterMat) {
    const bayGeo = trackGeo(new THREE.PlaneGeometry(920, 1200));
    bayGeo.rotateX(-Math.PI / 2);
    const bayMesh = new THREE.Mesh(bayGeo, bayWaterMat);
    // Align water edge along seawall diagonal
    bayMesh.position.set(390, -1.55 + sfTideOffsetM, -210);
    bayMesh.rotation.y = -0.939;
    bayMesh.receiveShadow = true;
    sfBayMesh = bayMesh;
    root.add(bayMesh);

    // Real OSM Waterfront Piers (Pier 1, Ferry Building Gates C/D/E, Pier 14)
    const pierGeos: THREE.BufferGeometry[] = [];
    (twin.piers || []).forEach((pier) => {
      if (pier.polygon_m.length < 3) return;
      const sh = new THREE.Shape();
      sh.moveTo(pier.polygon_m[0][0], -pier.polygon_m[0][1]);
      for (let i = 1; i < pier.polygon_m.length; i++) {
        sh.lineTo(pier.polygon_m[i][0], -pier.polygon_m[i][1]);
      }
      sh.closePath();
      const g = closedExtrusion(sh,1.85);
      g.rotateX(-Math.PI / 2);
      g.translate(0, -1.65, 0);
      applyWorldWallUVs(g, 8, 4, -1.65);
      pierGeos.push(normalizeForMerge(g));
      g.dispose();
    });
    if (pierGeos.length > 0) {
      const mergedPiers = trackGeo(mergeGeometries(pierGeos, false));
      pierGeos.forEach((g) => g.dispose());
      const pierMat = trackMat(
        new THREE.MeshStandardMaterial({
          color: 0xa29d91,
          map: concreteColor,
          normalMap: concreteNormal,
          roughness: 0.85,
        })
      );
      const pierMesh = new THREE.Mesh(mergedPiers, pierMat);
      pierMesh.receiveShadow = true;
      pierMesh.castShadow = true;
      root.add(pierMesh);
      registerPbrToggleMat(pierMat, 0.85);
    }

    // Harry Bridges Plaza Checkered Paver Apron + Embarcadero Promenade (Herb Caen Way)
    const plazaTex = createHarryBridgesPlazaTexture();
    textures.push(plazaTex);
    const plazaMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: plazaTex,
        normalMap: paversNormal,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughness: 0.82,
        metalness: 0.04,
      })
    );
    registerPbrToggleMat(plazaMat, 0.82);
    // Main checkered Harry Bridges Plaza apron sitting cleanly at y=0.045 so Embarcadero asphalt lanes (y=0.075) & zebra crosswalk (y=0.135) cut crisply across the boulevard!
    const hbPlaza = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(92, 74)), plazaMat);
    hbPlaza.rotation.order = "YXZ";
    hbPlaza.rotation.y = -0.939;
    hbPlaza.rotation.x = -Math.PI / 2;
    hbPlaza.position.set(14.0, 0.045, 11.5);
    hbPlaza.receiveShadow = true;
    root.add(hbPlaza);

    // Wide waterfront promenade walkway running right along the Ferry Building arcade & seawall (east of asphalt lanes)
    const promMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc5c1b6,
        map: paversColor,
        normalMap: paversNormal,
        normalScale: new THREE.Vector2(0.52, 0.52),
        roughness: 0.84,
        metalness: 0.04,
      })
    );
    registerPbrToggleMat(promMat, 0.84);
    const promMesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(340, 22)), promMat);
    promMesh.rotation.order = "YXZ";
    promMesh.rotation.y = -0.939;
    promMesh.rotation.x = -Math.PI / 2;
    promMesh.position.set(66.0, 0.11, 14.0);
    promMesh.receiveShadow = true;
    root.add(promMesh);

    // Lush green lawn beds for Embarcadero Plaza & Sue Bierman Park (merged into 1 draw call)
    const lawnMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x507241, roughness: 0.92, metalness: 0.02 }));
    const lawnGeos: THREE.BufferGeometry[] = [];
    [
      [-58, 32, 26, 18],
      [-74, -22, 34, 24],
      [-18, 92, 24, 14],
    ].forEach(([lx, lz, lw, ld]) => {
      const lg = new THREE.PlaneGeometry(lw, ld);
      lg.rotateX(-Math.PI / 2);
      lg.rotateY(-0.939);
      lg.translate(lx, sampleTerrainY(lx, lz) + 0.13, lz);
      lawnGeos.push(normalizeForMerge(lg));
      lg.dispose();
    });
    const lawnMesh = new THREE.Mesh(trackGeo(mergeGeometries(lawnGeos, false)), lawnMat);
    lawnGeos.forEach((g) => g.dispose());
    lawnMesh.receiveShadow = true;
    root.add(lawnMesh);

    // Distant San Francisco-Oakland Bay Bridge Western Suspension Span Silhouette across eastern Bay!
    const bridgeGroup = new THREE.Group();
    bridgeGroup.position.set(365, -1.5, 45);
    bridgeGroup.rotation.y = 0.28;
    const steelMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb6bec4, metalness: 0.62, roughness: 0.42 }));
    const deckMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c6670, metalness: 0.4, roughness: 0.65 }));
    const deck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16, 4.5, 760)), deckMat);
    deck.position.y = 32;
    bridgeGroup.add(deck);
    const bridgeSteelGeos: THREE.BufferGeometry[] = [];
    [-190, 0, 190].forEach((tz) => {
      // Twin Art-Deco suspension tower legs + cross braces merged into 1 draw call
      [-8.5, 8.5].forEach((lx) => {
        const leg = new THREE.BoxGeometry(3.5, 118, 5.5);
        leg.translate(lx, 59, tz);
        bridgeSteelGeos.push(normalizeForMerge(leg));
        leg.dispose();
      });
      [108, 78].forEach((by) => {
        const brace = new THREE.BoxGeometry(20, 4.5, 4.5);
        brace.translate(0, by, tz);
        bridgeSteelGeos.push(normalizeForMerge(brace));
        brace.dispose();
      });
    });
    const bridgeSteelMesh = new THREE.Mesh(trackGeo(mergeGeometries(bridgeSteelGeos, false)), steelMat);
    bridgeSteelGeos.forEach((g) => g.dispose());
    bridgeGroup.add(bridgeSteelMesh);
    // Sweeping catenary main suspension cables (merged into 1 LineSegments draw call)
    const cablePts: THREE.Vector3[] = [];
    [-8.5, 8.5].forEach((cx) => {
      for (let i = 0; i < 40; i++) {
        const z0 = -380 + (i / 40) * 760;
        const z1 = -380 + ((i + 1) / 40) * 760;
        const s0 = ((z0 + 380) % 190) / 190 - 0.5;
        const s1 = ((z1 + 380) % 190) / 190 - 0.5;
        cablePts.push(
          new THREE.Vector3(cx, 114 - 72 * (1 - 4 * s0 * s0), z0),
          new THREE.Vector3(cx, 114 - 72 * (1 - 4 * s1 * s1), z1)
        );
      }
    });
    const cables = new THREE.LineSegments(
      trackGeo(new THREE.BufferGeometry().setFromPoints(cablePts)),
      trackMat(new THREE.LineBasicMaterial({ color: 0xd0d7de }))
    );
    bridgeGroup.add(cables);
    // Bridge deck night lights strip
    const bridgeLightsMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xffd27d, emissive: 0xffb347, emissiveIntensity: 0.1 })
    );
    nightEmissiveMats.push({ mat: bridgeLightsMat, base: 0.05, nightPeak: 2.2 });
    const lightStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.2, 1.0, 740)), bridgeLightsMat);
    lightStrip.position.set(-8.2, 35, 0);
    bridgeGroup.add(lightStrip);
    root.add(bridgeGroup);

    // Gliding San Francisco Bay Passenger Ferry Boat (merged hull/cabin/bridge 1 DC + wake 1 DC = 2 DC)
    ferryBoatGroup = new THREE.Group();
    const boatParts: THREE.BufferGeometry[] = [];
    const pushBoatBox = (
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      hex: number
    ) => {
      const box = new THREE.BoxGeometry(w, h, d);
      box.translate(x, y, z);
      const norm = normalizeForMerge(box);
      box.dispose();
      const vCount = norm.attributes.position.count;
      const cols = new Float32Array(vCount * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < vCount; i++) {
        cols[i * 3] = c.r;
        cols[i * 3 + 1] = c.g;
        cols[i * 3 + 2] = c.b;
      }
      norm.setAttribute("color", new THREE.BufferAttribute(cols, 3));
      boatParts.push(norm);
    };
    pushBoatBox(28, 3.2, 9.2, 0, 1.1, 0, 0x1d4e78);
    pushBoatBox(21, 3.6, 7.6, -1.0, 4.3, 0, 0xf2f4f7);
    pushBoatBox(9.5, 2.2, 6.2, 2.5, 6.8, 0, 0xdbeafe);
    const mergedBoatGeo = trackGeo(mergeGeometries(boatParts, false));
    boatParts.forEach((g) => g.dispose());
    const boatMesh = new THREE.Mesh(
      mergedBoatGeo,
      trackMat(new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.18, vertexColors: true }))
    );
    const wake = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(24, 7.5)),
      trackMat(new THREE.MeshBasicMaterial({ color: 0xeef8ff, transparent: true, opacity: 0.32, side: THREE.DoubleSide }))
    );
    wake.rotation.x = -Math.PI / 2;
    wake.position.set(-24, 0.08, 0);
    ferryBoatGroup.add(boatMesh, wake);
    ferryBoatGroup.position.set(225, -1.5, -120);
    root.add(ferryBoatGroup);
  }

  // --- 5. Real OSM Textured Asphalt Roadways, Cobblestone Pedestrian Ways & Steel F-Market Streetcar Rails ---
  const roadGeos: THREE.BufferGeometry[] = [];
  const pedestrianGeos: THREE.BufferGeometry[] = [];
  const laneMarkGeos: THREE.BufferGeometry[] = [];
  const PEDESTRIAN_WAYS = new Set(["pedestrian", "footway", "steps", "path"]);
  (twin.roads_typed || []).forEach((rd) => {
    const hw = rd.width_m * 0.5;
    if (PEDESTRIAN_WAYS.has(rd.highway)) {
      const pg = buildRoadRibbonGeometry(rd.points_m, hw, 0.085, sampleTerrainY, 5.0);
      if (pg) pedestrianGeos.push(normalizeForMerge(pg));
    } else {
      const g = buildRoadRibbonGeometry(rd.points_m, hw, 0.08, sampleTerrainY, 7.0);
      if (g) roadGeos.push(normalizeForMerge(g));
      if (
        rd.highway === "primary" ||
        rd.highway === "secondary" ||
        rd.highway === "tertiary" ||
        rd.highway === "trunk"
      ) {
        const pushLaneStrip = (cx: number, cz: number, width: number, len: number, yaw: number, hex: number) => {
          const box = new THREE.BoxGeometry(width, 0.02, len);
          box.rotateY(yaw);
          box.translate(cx, sampleTerrainY(cx, cz) + 0.105, cz);
          pushColoredGeo(laneMarkGeos, box, hex);
        };
        for (let idx = 0; idx < rd.points_m.length - 1; idx++) {
          const [x0, z0] = rd.points_m[idx];
          const [x1, z1] = rd.points_m[idx + 1];
          const dx = x1 - x0;
          const dz = z1 - z0;
          const segLen = Math.hypot(dx, dz);
          if (segLen < 4.5) continue;
          const fx = dx / segLen;
          const fz = dz / segLen;
          const rx = -fz;
          const rz = fx;
          const yaw = Math.atan2(dx, dz);

          if ((rd.highway === "primary" || rd.highway === "trunk") && rd.width_m >= 8.5) {
            const usableLen = segLen - 0.6;
            const nChunks = Math.max(1, Math.ceil(usableLen / 10.0));
            const chunkLen = usableLen / nChunks;
            for (let ci = 0; ci < nChunks; ci++) {
              const s = 0.3 + (ci + 0.5) * chunkLen;
              const bx = x0 + fx * s;
              const bz = z0 + fz * s;
              pushLaneStrip(bx - rx * 0.16, bz - rz * 0.16, 0.13, chunkLen, yaw, 0xe6be4c);
              pushLaneStrip(bx + rx * 0.16, bz + rz * 0.16, 0.13, chunkLen, yaw, 0xe6be4c);
            }
            if (rd.width_m >= 12.0) {
              const laneOff = rd.width_m * 0.24;
              for (let s = 2.0; s <= segLen - 2.0; s += 7.2) {
                const bx = x0 + fx * s;
                const bz = z0 + fz * s;
                pushLaneStrip(bx - rx * laneOff, bz - rz * laneOff, 0.12, 3.0, yaw, 0xebeae4);
                pushLaneStrip(bx + rx * laneOff, bz + rz * laneOff, 0.12, 3.0, yaw, 0xebeae4);
              }
            }
          } else {
            const centerHex = rd.highway === "tertiary" ? 0xebeae4 : 0xe6be4c;
            for (let s = 2.0; s <= segLen - 2.0; s += 7.0) {
              pushLaneStrip(x0 + fx * s, z0 + fz * s, 0.14, 3.2, yaw, centerHex);
            }
          }
        }
      }
    }
  });

  const asphaltMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5c5d5e,
      map: asphaltColor,
      normalMap: asphaltNormal,
      normalScale: new THREE.Vector2(0.65, 0.65),
      roughness: 0.86,
      metalness: 0.05,
    })
  );
  if (roadGeos.length > 0) {
    const mergedRoads = trackGeo(mergeGeometries(roadGeos, false));
    roadGeos.forEach((g) => g.dispose());
    const roadMesh = new THREE.Mesh(mergedRoads, asphaltMat);
    roadMesh.receiveShadow = true;
    root.add(roadMesh);
    registerPbrToggleMat(asphaltMat, 0.86);
  }

  if (pedestrianGeos.length > 0) {
    const mergedPed = trackGeo(mergeGeometries(pedestrianGeos, false));
    pedestrianGeos.forEach((g) => g.dispose());
    const pedMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xc8c1b4,
        map: paversColor,
        normalMap: paversNormal,
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.84,
        metalness: 0.04,
      })
    );
    const pedMesh = new THREE.Mesh(mergedPed, pedMat);
    pedMesh.receiveShadow = true;
    root.add(pedMesh);
    registerPbrToggleMat(pedMat, 0.84);
  }

  if (laneMarkGeos.length > 0) {
    const mergedMarks = trackGeo(mergeGeometries(laneMarkGeos, false));
    laneMarkGeos.forEach((g) => g.dispose());
    const markMesh = new THREE.Mesh(
      mergedMarks,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, vertexColors: true }))
    );
    markMesh.receiveShadow = true;
    root.add(markMesh);
  }

  // Bold white zebra crosswalk across The Embarcadero right at Harry Bridges Plaza -> Ferry Building (merged 1 DC)
  if (isSF) {
    const cwMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xf1f0ea, roughness: 0.72 }));
    const cwGeos: THREE.BufferGeometry[] = [];
    for (let i = -14; i <= 14; i++) {
      const s = new THREE.BoxGeometry(0.65, 0.025, 4.4);
      s.translate(i * 1.55, 0.135, 0);
      cwGeos.push(normalizeForMerge(s));
      s.dispose();
    }
    const mergedCw = trackGeo(mergeGeometries(cwGeos, false));
    cwGeos.forEach((g) => g.dispose());
    const cwMesh = new THREE.Mesh(mergedCw, cwMat);
    cwMesh.position.set(17.5, 0, 8.2);
    cwMesh.rotation.y = -0.939 + Math.PI / 2;
    root.add(cwMesh);

    // Curved glass F-Market & Wharves Ferry Plaza streetcar transit shelter (matched to ref_ferry_from_hyatt.jpg!)
    const shelter = new THREE.Group();
    shelter.position.set(27.5, 0.12, 23.0);
    shelter.rotation.y = -0.939;
    const canopyGeo = trackGeo(new THREE.CylinderGeometry(3.2, 3.2, 18.0, 12, 1, true, -Math.PI * 0.32, Math.PI * 0.64));
    canopyGeo.rotateZ(Math.PI / 2);
    const canopyMesh = new THREE.Mesh(
      canopyGeo,
      trackMat(
        new THREE.MeshPhysicalMaterial({
          color: 0x9ec5d6,
          transparent: true,
          opacity: 0.52,
          roughness: 0.14,
          metalness: 0.35,
          side: THREE.DoubleSide,
        })
      )
    );
    canopyMesh.position.y = 2.6;
    shelter.add(canopyMesh);
    const postMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x455056, metalness: 0.7, roughness: 0.35 }));
    const postGeos: THREE.BufferGeometry[] = [];
    for (let p = -7; p <= 7; p += 3.5) {
      const post = new THREE.CylinderGeometry(0.09, 0.1, 3.6, 8);
      post.translate(p, 1.8, 0);
      postGeos.push(normalizeForMerge(post));
      post.dispose();
    }
    const postsMesh = new THREE.Mesh(trackGeo(mergeGeometries(postGeos, false)), postMat);
    postGeos.forEach((g) => g.dispose());
    shelter.add(postsMesh);
    root.add(shelter);
  }

  // Real OSM F-Market Streetcar Dual Steel Rails
  const railGeos: THREE.BufferGeometry[] = [];
  (twin.trams || []).forEach((tr) => {
    const gL = buildRoadRibbonGeometry(tr.points_m, 0.11, 0.105, sampleTerrainY, 4.0);
    if (gL) railGeos.push(normalizeForMerge(gL));
  });
  if (railGeos.length > 0) {
    const mergedRails = trackGeo(mergeGeometries(railGeos, false));
    railGeos.forEach((g) => g.dispose());
    const railMesh = new THREE.Mesh(
      mergedRails,
      trackMat(new THREE.MeshStandardMaterial({ color: 0x9aa4ae, metalness: 0.88, roughness: 0.24 }))
    );
    root.add(railMesh);
  }

  // --- 6. Real OSM 3D Buildings & CPU-Prebaked Urban Radiosity + Coupled PBR Atlases ---
  const occluderGrid = buildOccluderGrid(twin.buildings || [], sampleTerrainY);
  let cpuGiTotalVerts = 0;
  let cpuGiTotalMs = 0;

  const ferryAtlas = getCachedFacadePbrAtlas("ferry_arcade", anisotropy);
  const modernAtlas = getCachedFacadePbrAtlas("modern_grid", anisotropy);
  const glassAtlas = getCachedFacadePbrAtlas("glass_tower", anisotropy);
  const hyattAtlas = getCachedFacadePbrAtlas("hyatt_ribs", anisotropy);
  const brickAtlas = getCachedFacadePbrAtlas("brick_windows", anisotropy);
  const civicAtlas = getCachedFacadePbrAtlas("civic", anisotropy);
  const storefrontAtlas = getCachedFacadePbrAtlas("storefront", anisotropy);
  const roofPvTex = createRooftopPvTexture();
  textures.push(roofPvTex);

  const archetypeMats: Record<string, THREE.MeshStandardMaterial> = {
    ferry_nave: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6e1d5,
        map: ferryAtlas.map,
        roughnessMap: ferryAtlas.roughnessMap,
        normalMap: ferryAtlas.normalMap,
        normalScale: new THREE.Vector2(0.54, 0.54),
        emissive: new THREE.Color(0xffd28c),
        emissiveMap: ferryAtlas.emissiveMap,
        emissiveIntensity: 0.04,
        roughness: 1.0,
        metalness: 0.05,
        vertexColors: true,
      })
    ),
    ferry_tower: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe8e4da,
        normalMap: sandstoneNormal,
        normalScale: new THREE.Vector2(0.28, 0.28),
        roughness: 0.68,
        metalness: 0.04,
        vertexColors: true,
      })
    ),
    hyatt_stepped: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdad3c6,
        map: hyattAtlas.map,
        roughnessMap: hyattAtlas.roughnessMap,
        normalMap: hyattAtlas.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        emissive: new THREE.Color(0xffcb80),
        emissiveMap: hyattAtlas.emissiveMap,
        emissiveIntensity: 0.04,
        roughness: 1.0,
        metalness: 0.08,
        vertexColors: true,
      })
    ),
    modern_grid_tower: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6e4dc,
        map: modernAtlas.map,
        roughnessMap: modernAtlas.roughnessMap,
        normalMap: modernAtlas.normalMap,
        normalScale: new THREE.Vector2(0.48, 0.48),
        emissive: new THREE.Color(0xffe1aa),
        emissiveMap: modernAtlas.emissiveMap,
        emissiveIntensity: 0.04,
        roughness: 1.0,
        metalness: 0.22,
        vertexColors: true,
      })
    ),
    glass_tower: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb2cadb,
        map: glassAtlas.map,
        roughnessMap: glassAtlas.roughnessMap,
        normalMap: glassAtlas.normalMap,
        normalScale: new THREE.Vector2(0.48, 0.48),
        emissive: new THREE.Color(0xcceeff),
        emissiveMap: glassAtlas.emissiveMap,
        emissiveIntensity: 0.04,
        roughness: 1.0,
        metalness: 0.58,
        vertexColors: true,
      })
    ),
    historic_brick: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd8a898,
        map: brickAtlas.map,
        roughnessMap: brickAtlas.roughnessMap,
        normalMap: brickAtlas.normalMap,
        normalScale: new THREE.Vector2(0.58, 0.58),
        emissive: new THREE.Color(0xffc97a),
        emissiveMap: brickAtlas.emissiveMap,
        emissiveIntensity: 0.04,
        roughness: 1.0,
        metalness: 0.04,
        vertexColors: true,
      })
    ),
    waterfront_pier: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xb8bec2,
        map: concreteColor,
        normalMap: concreteNormal,
        normalScale: new THREE.Vector2(0.32, 0.32),
        roughness: 0.74,
        metalness: 0.22,
        vertexColors: true,
      })
    ),
    civic_midrise: trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd5cec2,
        map: civicAtlas.map,
        roughnessMap: civicAtlas.roughnessMap,
        normalMap: civicAtlas.normalMap,
        normalScale: new THREE.Vector2(0.50, 0.50),
        emissive: new THREE.Color(0xffd28c),
        emissiveMap: civicAtlas.emissiveMap,
        emissiveIntensity: 0.04,
        roughness: 1.0,
        metalness: 0.08,
        vertexColors: true,
      })
    ),
  };

  const archFastRoughness: Record<string, number> = {
    ferry_nave: 0.66,
    ferry_tower: 0.68,
    hyatt_stepped: 0.64,
    modern_grid_tower: 0.48,
    glass_tower: 0.24,
    historic_brick: 0.74,
    waterfront_pier: 0.74,
    civic_midrise: 0.62,
  };
  Object.entries(archetypeMats).forEach(([k, mat]) => {
    registerPbrToggleMat(mat, archFastRoughness[k] ?? 0.64);
    if (k !== "ferry_tower" && k !== "waterfront_pier") {
      nightEmissiveMats.push({ mat, base: 0.03, nightPeak: 1.05 });
    }
  });

  const bucketGeos: Record<string, THREE.BufferGeometry[]> = {};
  const storefrontGeos: THREE.BufferGeometry[] = [];
  const roofCapGeos: THREE.BufferGeometry[] = [];
  const roofBeaconGeos: THREE.BufferGeometry[] = [];
  let roofBeaconMat: THREE.MeshBasicMaterial | null = null;
  const mansardGeos: THREE.BufferGeometry[] = [];
  const pitchedRoofGeos: THREE.BufferGeometry[] = [];
  const pvPlacements: Array<{ x: number; y: number; z: number; yaw: number; scale: number }> = [];
  const buildingMeshes: THREE.Mesh[] = [];
  let ferryNaveFootprint: BuildingFootprint | null = null;
  const collisionFootprints: Array<{ minX: number; maxX: number; minZ: number; maxZ: number; poly: number[][] }> = [];

  const ARCH_UV_SCALE: Record<string, [number, number]> = {
    ferry_nave: [24, 16.1],
    ferry_tower: [10, 10],
    hyatt_stepped: [22, 26],
    modern_grid_tower: [22, 28],
    glass_tower: [22, 28],
    historic_brick: [18, 15],
    waterfront_pier: [18, 12],
    civic_midrise: [18, 18],
  };

  (twin.buildings || []).forEach((b: BuildingFootprint) => {
    const poly = b.polygon_m || [];
    if (poly.length < 3) return;
    if (isSF && b.archetype === "ferry_nave") {
      ferryNaveFootprint = b;
      return;
    }
    const rawMinH = b.min_height_m ?? 0;
    const minH = isSF && b.archetype === "ferry_tower" ? Math.max(rawMinH, 16.1) : rawMinH;
    const totalH = Math.max(2.5, b.height_m);
    const extrudeH = Math.max(1.2, totalH - minH);
    const groundY = sampleTerrainY(b.center_m[0], b.center_m[1]);
    const foundationDrop = minH === 0 ? computeTerrainAnchoredFoundationDrop(poly, groundY, sampleTerrainY) : 0;

    // Store low-level footprint for smooth pedestrian collision sliding
    if (minH < 2.2) {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const [px, pz] of poly) {
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (pz < minZ) minZ = pz;
        if (pz > maxZ) maxZ = pz;
      }
      collisionFootprints.push({ minX, maxX, minZ, maxZ, poly });
    }

    const shape = new THREE.Shape();
    shape.moveTo(poly[0][0], -poly[0][1]);
    for (let i = 1; i < poly.length; i++) {
      shape.lineTo(poly[i][0], -poly[i][1]);
    }
    shape.closePath();

    const g = closedExtrusion(shape, extrudeH + foundationDrop);
    g.rotateX(-Math.PI / 2);
    g.translate(0, groundY + minH - foundationDrop, 0);

    const arch = b.archetype && archetypeMats[b.archetype] ? b.archetype : "civic_midrise";
    const [tw, th] = ARCH_UV_SCALE[arch] || [18, 18];
    applyWorldWallUVs(g, tw, th, groundY + minH);

    bucketGeos[arch] = bucketGeos[arch] || [];
    bucketGeos[arch].push(normalizeForMerge(g));
    g.dispose();

    // Warm street-level glazed retail/lobby storefront band (0..3.45m) across urban ground-floor blocks
    if (
      minH === 0 &&
      totalH >= 7.0 &&
      b.footprint_m2 >= 75 &&
      arch !== "ferry_tower" &&
      arch !== "ferry_nave" &&
      arch !== "waterfront_pier"
    ) {
      const sfShape = new THREE.Shape();
      poly.forEach(([px, pz], idx) => {
        const dx = px - b.center_m[0];
        const dz = pz - b.center_m[1];
        const dist = Math.hypot(dx, dz) || 1;
        const pad = Math.min(0.16, Math.max(0.06, dist * 0.008));
        const ox = px + (dx / dist) * pad;
        const oz = pz + (dz / dist) * pad;
        if (idx === 0) sfShape.moveTo(ox, -oz);
        else sfShape.lineTo(ox, -oz);
      });
      sfShape.closePath();
      const sfGeo = closedExtrusion(sfShape, 3.45 + foundationDrop);
      sfGeo.rotateX(-Math.PI / 2);
      sfGeo.translate(0, groundY - foundationDrop, 0);
      applyWorldWallUVs(sfGeo, 14, 3.6, groundY);
      storefrontGeos.push(normalizeForMerge(sfGeo));
      sfGeo.dispose();
    }

    // Dark slate mansard roof for historic Victorian buildings (e.g. The Audiffred Building!)
    if (b.roof_shape === "mansard") {
      const mGeo = new THREE.ExtrudeGeometry(shape, {
        depth: 3.4,
        bevelEnabled: true,
        bevelThickness: 1.4,
        bevelSize: -1.6,
        bevelSegments: 2,
      });
      mGeo.rotateX(-Math.PI / 2);
      mGeo.translate(0, groundY + totalH, 0);
      mansardGeos.push(normalizeForMerge(mGeo));
      mGeo.dispose();
    } else if (
      b.roof_shape === "gabled" ||
      b.roof_shape === "hipped" ||
      b.roof_shape === "pyramidal"
    ) {
      const pGeo = new THREE.ExtrudeGeometry(shape, {
        depth: 1.6,
        bevelEnabled: true,
        bevelThickness: 1.8,
        bevelSize: -2.2,
        bevelSegments: 2,
      });
      pGeo.rotateX(-Math.PI / 2);
      pGeo.translate(0, groundY + totalH, 0);
      pitchedRoofGeos.push(normalizeForMerge(pGeo));
      pGeo.dispose();
    } else if (arch !== "ferry_tower" && b.footprint_m2 > 140) {
      // Multi-tone rooftop mechanical penthouse, twin HVAC chiller drums + grilles, helipad & solar PV array
      const capSpan = Math.min(14, Math.sqrt(b.footprint_m2) * 0.28);
      const pentH = Math.min(1.80, Math.max(0.95, totalH * 0.036));
      const pentW = capSpan * 0.72;
      const pentD = capSpan * 0.50;
      const pentCx = -capSpan * 0.30;
      const pentCz = -capSpan * 0.28;
      const roofTopY = groundY + totalH;
      const addRoofPart = (raw: THREE.BufferGeometry, dx: number, yCenter: number, dz: number, hex: number) => {
        raw.translate(b.center_m[0] + dx, yCenter, b.center_m[1] + dz);
        pushColoredGeo(roofCapGeos, raw, hex);
      };
      // Slate penthouse enclosure + recessed side louver intake grilles (top <= totalH + 1.80 m)
      addRoofPart(new THREE.BoxGeometry(pentW, pentH, pentD), pentCx, roofTopY + pentH * 0.5, pentCz, 0x6f777f);
      addRoofPart(
        new THREE.BoxGeometry(pentW + 0.06, pentH * 0.40, pentD * 0.78),
        pentCx,
        roofTopY + pentH * 0.54,
        pentCz,
        0x21272e
      );
      // Twin brushed-steel cylindrical HVAC drums + dark top fan-intake grilles (top <= totalH + 2.34 m < 2.6 m Sky-Lobby floor)
      const drumR = Math.min(0.92, Math.max(0.36, capSpan * 0.12));
      const drumH = 0.46;
      for (const side of [-1, 1] as const) {
        const dx = pentCx + side * pentW * 0.24;
        addRoofPart(
          new THREE.CylinderGeometry(drumR, drumR, drumH, 10),
          dx,
          roofTopY + pentH + drumH * 0.5,
          pentCz,
          0x9aa4ae
        );
        addRoofPart(
          new THREE.CylinderGeometry(drumR * 0.78, drumR * 0.78, 0.08, 10),
          dx,
          roofTopY + pentH + drumH + 0.04,
          pentCz,
          0x21272e
        );
      }
      // Concrete rooftop helipad pad + crisp yellow H inlay on qualified high-rise towers
      if (totalH >= 42 && b.footprint_m2 >= 450) {
        const heliR = Math.min(4.6, Math.max(2.3, Math.sqrt(b.footprint_m2) * 0.10));
        const hx = -capSpan * 0.34;
        const hz = capSpan * 0.38;
        addRoofPart(new THREE.CylinderGeometry(heliR, heliR * 1.04, 0.18, 12), hx, roofTopY + 0.09, hz, 0x5d646b);
        const barW = heliR * 0.18;
        const barLen = heliR * 0.96;
        const crossY = roofTopY + 0.21;
        addRoofPart(new THREE.BoxGeometry(barW, 0.06, barLen), hx - heliR * 0.28, crossY, hz, 0xdcb03c);
        addRoofPart(new THREE.BoxGeometry(barW, 0.06, barLen), hx + heliR * 0.28, crossY, hz, 0xdcb03c);
        addRoofPart(new THREE.BoxGeometry(heliR * 0.56, 0.06, barW), hx, crossY, hz, 0xdcb03c);
        for (const bx of [-1, 1] as const) {
          for (const bz of [-1, 1] as const) {
            const pad = new THREE.BoxGeometry(0.36, 0.08, 0.36);
            pad.translate(b.center_m[0] + hx + bx * heliR * 0.70, roofTopY + 0.20, b.center_m[1] + hz + bz * heliR * 0.70);
            pushColoredGeo(roofBeaconGeos, pad, 0x34f585);
          }
        }
      }
      if (totalH >= 38 && arch !== "waterfront_pier") {
        for (const side of [-1, 1] as const) {
          const beacon = new THREE.BoxGeometry(0.34, 0.34, 0.34);
          beacon.translate(
            b.center_m[0] + pentCx + side * pentW * 0.36,
            roofTopY + pentH + 0.17,
            b.center_m[1] + pentCz - pentD * 0.32
          );
          pushColoredGeo(roofBeaconGeos, beacon, 0xff2b2b);
        }
      }
      if (
        totalH >= 9 &&
        arch !== "waterfront_pier" &&
        poly.length >= 3 &&
        Math.hypot(b.center_m[0], b.center_m[1]) <= 220
      ) {
        const parapetSegs = computeBuildingParapetSegments(poly, 2.0);
        for (const { cx, cz, len, yaw } of parapetSegs) {
          const pBox = new THREE.BoxGeometry(0.36, 0.46, len);
          pBox.rotateY(yaw);
          pBox.translate(cx, roofTopY + 0.23, cz);
          pushColoredGeo(roofCapGeos, pBox, 0x8c9298);
        }
      }

      if (b.footprint_m2 >= 180 && arch !== "waterfront_pier" && poly.length >= 2) {
        let bestLen = 0;
        let bestYaw = 0;
        for (let i = 0; i < poly.length; i++) {
          const p0 = poly[i];
          const p1 = poly[(i + 1) % poly.length];
          const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          if (len > bestLen) {
            bestLen = len;
            bestYaw = -Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
          }
        }
        const pvScale = Math.min(1.55, Math.max(0.75, Math.sqrt(b.footprint_m2) * 0.042));
        pvPlacements.push({
          x: b.center_m[0] + capSpan * 0.35,
          y: groundY + totalH + 0.42,
          z: b.center_m[1] + capSpan * 0.32,
          yaw: bestYaw,
          scale: pvScale,
        });
      }
    }
  });

  Object.entries(bucketGeos).forEach(([arch, list]) => {
    if (list.length === 0) return;
    const merged = trackGeo(mergeGeometries(list, false));
    list.forEach((g) => g.dispose());
    const bakeStat = bakeUrbanRadiosityVertexColors(merged, occluderGrid, sampleTerrainY);
    cpuGiTotalVerts += bakeStat.vertexCount;
    cpuGiTotalMs += bakeStat.bakeMs;
    const mesh = new THREE.Mesh(merged, archetypeMats[arch]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
    buildingMeshes.push(mesh);
  });

  if (mansardGeos.length > 0) {
    const mergedMansard = trackGeo(mergeGeometries(mansardGeos, false));
    mansardGeos.forEach((g) => g.dispose());
    const bakeStat = bakeUrbanRadiosityVertexColors(mergedMansard, occluderGrid, sampleTerrainY);
    cpuGiTotalVerts += bakeStat.vertexCount;
    cpuGiTotalMs += bakeStat.bakeMs;
    const mansardMesh = new THREE.Mesh(
      mergedMansard,
      trackMat(new THREE.MeshStandardMaterial({ color: 0x3b4a59, roughness: 0.62, metalness: 0.25, vertexColors: true }))
    );
    mansardMesh.castShadow = true;
    root.add(mansardMesh);
  }

  if (pitchedRoofGeos.length > 0) {
    const mergedPitched = trackGeo(mergeGeometries(pitchedRoofGeos, false));
    pitchedRoofGeos.forEach((g) => g.dispose());
    const bakeStat = bakeUrbanRadiosityVertexColors(mergedPitched, occluderGrid, sampleTerrainY);
    cpuGiTotalVerts += bakeStat.vertexCount;
    cpuGiTotalMs += bakeStat.bakeMs;
    const pitchedMesh = new THREE.Mesh(
      mergedPitched,
      trackMat(new THREE.MeshStandardMaterial({ color: 0x8e4b3a, roughness: 0.72, metalness: 0.08, vertexColors: true }))
    );
    pitchedMesh.castShadow = true;
    root.add(pitchedMesh);
  }

  if (roofCapGeos.length > 0) {
    const mergedCaps = trackGeo(mergeGeometries(roofCapGeos, false));
    roofCapGeos.forEach((g) => g.dispose());
    const bakeStat = bakeUrbanRadiosityVertexColors(mergedCaps, occluderGrid, sampleTerrainY, undefined, true);
    cpuGiTotalVerts += bakeStat.vertexCount;
    cpuGiTotalMs += bakeStat.bakeMs;
    const capMesh = new THREE.Mesh(
      mergedCaps,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0.18, vertexColors: true }))
    );
    capMesh.castShadow = true;
    capMesh.receiveShadow = true;
    root.add(capMesh);
  }

  if (roofBeaconGeos.length > 0) {
    const mergedBeacons = trackGeo(mergeGeometries(roofBeaconGeos, false));
    roofBeaconGeos.forEach((g) => g.dispose());
    roofBeaconMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x383838, vertexColors: true }));
    const beaconMesh = new THREE.Mesh(mergedBeacons, roofBeaconMat);
    beaconMesh.castShadow = false;
    root.add(beaconMesh);
  }

  if (storefrontGeos.length > 0) {
    const mergedStorefronts = trackGeo(mergeGeometries(storefrontGeos, false));
    storefrontGeos.forEach((g) => g.dispose());
    const bakeStat = bakeUrbanRadiosityVertexColors(mergedStorefronts, occluderGrid, sampleTerrainY);
    cpuGiTotalVerts += bakeStat.vertexCount;
    cpuGiTotalMs += bakeStat.bakeMs;
    const storefrontMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd9d4ca,
        map: storefrontAtlas.map,
        roughnessMap: storefrontAtlas.roughnessMap,
        normalMap: storefrontAtlas.normalMap,
        normalScale: new THREE.Vector2(0.55, 0.55),
        emissive: new THREE.Color(0xffcf88),
        emissiveMap: storefrontAtlas.emissiveMap,
        emissiveIntensity: 0.09,
        roughness: 1.0,
        metalness: 0.58,
        vertexColors: true,
      })
    );
    nightEmissiveMats.push({ mat: storefrontMat, base: 0.09, nightPeak: 1.45 });
    registerPbrToggleMat(storefrontMat, 0.34);
    const storefrontMesh = new THREE.Mesh(mergedStorefronts, storefrontMat);
    storefrontMesh.receiveShadow = true;
    root.add(storefrontMesh);
    buildingMeshes.push(storefrontMesh);
  }

  if (pvPlacements.length > 0) {
    const pvGeo = trackGeo(new THREE.BoxGeometry(3.8, 0.12, 2.2));
    pvGeo.rotateX(0.31);
    const pvMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: roofPvTex,
        metalness: 0.65,
        roughness: 0.24,
      })
    );
    const pvInst = new THREE.InstancedMesh(pvGeo, pvMat, pvPlacements.length);
    pvInst.castShadow = true;
    const pvDummy = new THREE.Object3D();
    pvPlacements.forEach((p, idx) => {
      pvDummy.position.set(p.x, p.y, p.z);
      pvDummy.rotation.set(0, p.yaw, 0);
      pvDummy.scale.setScalar(p.scale);
      pvDummy.updateMatrix();
      pvInst.setMatrixAt(idx, pvDummy.matrix);
    });
    pvInst.instanceMatrix.needsUpdate = true;
    root.add(pvInst);
  }

  // --- 7. San Francisco Ferry Building Hero Architectural Landmarks (Clock Dials, Live Hands, Arcade, Sign, Flagpole) ---
  let hourHandPivot: THREE.Group | null = null;
  let minuteHandPivot: THREE.Group | null = null;
  let ferryFlagMesh: THREE.Mesh | null = null;
  let ferryInteriorLight: THREE.PointLight | null = null;
  let pavInteriorLight: THREE.PointLight | null = null;
  const dummy = new THREE.Object3D();

  if (isSF) {
    const fbGroup = new THREE.Group();
    // Anchored at exact OSM Clock Tower base center (50.8, 0, -16.2), aligned with wall angle -53.80 deg
    fbGroup.position.set(FB_CX, sampleTerrainY(FB_CX, FB_CZ), FB_CZ);
    fbGroup.rotation.y = FB_ROT_Y;
    root.add(fbGroup);

    const dialTex = createFerryClockDialTexture();
    textures.push(dialTex);
    const dialMat = trackMat(
      new THREE.MeshStandardMaterial({
        map: dialTex,
        transparent: true,
        emissive: new THREE.Color(0xfff0cc),
        emissiveMap: dialTex,
        emissiveIntensity: 0.15,
        roughness: 0.35,
      })
    );
    nightEmissiveMats.push({ mat: dialMat, base: 0.12, nightPeak: 1.35 });

    // Four iconic 6.7m Roman-numeral clock faces at y=35.5m (merged into 1 draw call)
    const dialGeos: THREE.BufferGeometry[] = [];
    const dialMounts: Array<[number, number, number, number]> = [
      [0, 35.5, 5.82, 0],            // Plaza / Market St face
      [0, 35.5, -5.82, Math.PI],     // San Francisco Bay face
      [6.22, 35.5, 0, Math.PI / 2],  // South Embarcadero face
      [-6.22, 35.5, 0, -Math.PI / 2],// North Embarcadero face
    ];
    dialMounts.forEach(([x, y, z, ry]) => {
      const dg = new THREE.CircleGeometry(3.45, 32);
      dg.rotateY(ry);
      dg.translate(x, y, z);
      dialGeos.push(normalizeForMerge(dg));
      dg.dispose();
    });
    const dialMesh = new THREE.Mesh(trackGeo(mergeGeometries(dialGeos, false)), dialMat);
    dialGeos.forEach((g) => g.dispose());
    fbGroup.add(dialMesh);

    // Live animated hour & minute hands on the iconic plaza-facing clock dial
    const handMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x1b1916 }));
    hourHandPivot = new THREE.Group();
    hourHandPivot.position.set(0, 35.5, 5.90);
    const hHand = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.28, 1.95, 0.08)), handMat);
    hHand.position.y = 0.85;
    hourHandPivot.add(hHand);
    minuteHandPivot = new THREE.Group();
    minuteHandPivot.position.set(0, 35.5, 5.94);
    const mHand = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.20, 2.75, 0.08)), handMat);
    mHand.position.y = 1.2;
    minuteHandPivot.add(mHand);
    fbGroup.add(hourHandPivot, minuteHandPivot);

    // Classical horizontal cornice moldings & open colonnaded belfry columns (merged into 1 draw call)
    const stoneTrimMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xeee9dc, roughness: 0.65 }));
    const darkShadowMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x20252b, roughness: 0.85 }));
    const towerTrimGeos: THREE.BufferGeometry[] = [];
    [42.5, 44.2, 50.6, 54.4, 60.6].forEach((cy, idx) => {
      const sz = [12.8, 12.6, 11.4, 9.6, 7.6][idx];
      const ledge = new THREE.BoxGeometry(sz, 0.7, sz);
      ledge.translate(0, cy, 0);
      towerTrimGeos.push(normalizeForMerge(ledge));
      ledge.dispose();
    });
    // Dark recessed belfry gallery core + pale classical perimeter columns
    const belfryCore = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(9.2, 5.4, 9.2)), darkShadowMat);
    belfryCore.position.y = 47.4;
    fbGroup.add(belfryCore);
    for (let s = -3.8; s <= 3.8; s += 1.9) {
      [
        [s, 47.4, 5.1], [s, 47.4, -5.1], [5.1, 47.4, s], [-5.1, 47.4, s],
      ].forEach(([cx, cy, cz]) => {
        const col = new THREE.CylinderGeometry(0.26, 0.28, 5.5, 8);
        col.translate(cx, cy, cz);
        towerTrimGeos.push(normalizeForMerge(col));
        col.dispose();
      });
    }
    const towerTrimMesh = new THREE.Mesh(trackGeo(mergeGeometries(towerTrimGeos, false)), stoneTrimMat);
    towerTrimGeos.forEach((g) => g.dispose());
    towerTrimMesh.castShadow = true;
    fbGroup.add(towerTrimMesh);

    // Domed lantern cupola + tall iconic flagpole + gently waving pennant at 70m–83m
    const dome = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(2.6, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x9aa49e, metalness: 0.52, roughness: 0.36 }))
    );
    dome.position.y = 68.4;
    const pole = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.09, 0.16, 12.5, 8)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe6e6e2, metalness: 0.7, roughness: 0.25 }))
    );
    pole.position.y = 76.5;
    ferryFlagMesh = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(3.4, 1.9, 6, 1)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xd9a032, side: THREE.DoubleSide, roughness: 0.75 }))
    );
    ferryFlagMesh.position.set(1.75, 80.5, 0);
    fbGroup.add(dome, pole, ferryFlagMesh);

    // --- Enterable 1898 Ferry Building Grand Nave (Solid Wings, Open Front & Bayfront Archways, Terrazzo, Skylight & Market Stalls) ---
    const fbSandstoneGeos: THREE.BufferGeometry[] = [];
    const fbTrimGeos: THREE.BufferGeometry[] = [];
    const fbSteelGeos: THREE.BufferGeometry[] = [];

    const pushNormBox = (
      target: THREE.BufferGeometry[],
      w: number,
      h: number,
      d: number,
      cx: number,
      cy: number,
      cz: number,
      uvW = 24,
      uvH = 16.1
    ) => {
      const box = new THREE.BoxGeometry(w, h, d);
      box.translate(cx, cy, cz);
      applyWorldWallUVs(box, uvW, uvH, 0);
      target.push(normalizeForMerge(box));
      box.dispose();
    };

    // 1) Solid flanking north & south wings matching exact OSM wing span (lx [-99.1..-56.0] & [+56.0..+102.5])
    pushNormBox(fbSandstoneGeos, 43.1, 16.1, 47.3, -77.55, 8.05, -19.75);
    pushNormBox(fbSandstoneGeos, 46.5, 16.1, 47.3, 79.25, 8.05, -19.75);

    // 2) Embarcadero front flanking arcade walls (lz = +2.9, leaving center portico lx [-20.7..+22.6] hollow)
    pushNormBox(fbSandstoneGeos, 35.3, 16.1, 2.0, -38.35, 8.05, 2.9);
    pushNormBox(fbSandstoneGeos, 33.4, 16.1, 2.0, 39.3, 8.05, 2.9);

    // 3) Central Entrance Portico (lz [+3.9..+12.7]) with 3 REAL OPEN WALKABLE ARCHWAYS (6.4m wide x 8.8m tall)
    pushNormBox(fbSandstoneGeos, 2.0, 16.1, 8.8, -19.7, 8.05, 8.3);
    pushNormBox(fbSandstoneGeos, 2.0, 16.1, 8.8, 21.6, 8.05, 8.3);
    pushNormBox(fbSandstoneGeos, 8.0, 16.1, 2.2, -16.7, 8.05, 11.6);
    pushNormBox(fbSandstoneGeos, 3.1, 16.1, 2.2, -4.75, 8.05, 11.6);
    pushNormBox(fbSandstoneGeos, 3.1, 16.1, 2.2, 4.75, 8.05, 11.6);
    pushNormBox(fbSandstoneGeos, 9.9, 16.1, 2.2, 17.65, 8.05, 11.6);
    pushNormBox(fbSandstoneGeos, 43.3, 7.3, 2.2, 0.95, 12.45, 11.6);

    // 4) Bayfront waterfront wall (lz = -42.4) with 3 REAL OPEN BAYFRONT ARCHWAYS looking directly at San Francisco Bay
    pushNormBox(fbSandstoneGeos, 43.3, 16.1, 2.0, -34.35, 8.05, -42.4);
    pushNormBox(fbSandstoneGeos, 3.1, 16.1, 2.0, -4.75, 8.05, -42.4);
    pushNormBox(fbSandstoneGeos, 3.1, 16.1, 2.0, 4.75, 8.05, -42.4);
    pushNormBox(fbSandstoneGeos, 43.3, 16.1, 2.0, 34.35, 8.05, -42.4);
    pushNormBox(fbSandstoneGeos, 31.0, 7.3, 2.0, 0.0, 12.45, -42.4);

    // 5) Stone archivolts, portico roof, nave flanking roof decks, mezzanine galleries & interior pilasters
    [-9.5, 0, 9.5].forEach((ax) => {
      [11.6, -42.4].forEach((az) => {
        const arc = new THREE.TorusGeometry(3.25, 0.28, 7, 16, Math.PI);
        arc.translate(ax, 8.8, az);
        fbTrimGeos.push(normalizeForMerge(arc));
        arc.dispose();
      });
    });
    pushNormBox(fbTrimGeos, 43.3, 0.5, 8.8, 0.95, 15.85, 8.3, 10, 10);
    pushNormBox(fbTrimGeos, 112.0, 0.5, 14.4, 0.0, 15.85, -36.2, 10, 10);
    pushNormBox(fbTrimGeos, 112.0, 0.5, 8.9, 0.0, 15.85, -0.55, 10, 10);
    // Split Grand Nave mezzanine balconies into North & South wing galleries so central 31m rotunda & arches open full 15.8m height!
    pushNormBox(fbTrimGeos, 38.5, 0.45, 7.0, -34.75, 6.2, -37.5, 10, 10);
    pushNormBox(fbTrimGeos, 38.5, 0.45, 7.0, 34.75, 6.2, -37.5, 10, 10);
    pushNormBox(fbTrimGeos, 38.5, 0.45, 7.0, -34.75, 6.2, -1.5, 10, 10);
    pushNormBox(fbTrimGeos, 38.5, 0.45, 7.0, 34.75, 6.2, -1.5, 10, 10);
    for (let px = -48; px <= 48; px += 12) {
      if (px === 0) continue;
      pushNormBox(fbTrimGeos, 0.9, 15.4, 0.7, px, 7.8, -41.05, 8, 8);
      pushNormBox(fbTrimGeos, 0.9, 15.4, 0.7, px, 7.8, 1.55, 8, 8);
    }

    // 6) Exposed riveted bowstring steel skylight trusses & split mezzanine guardrails
    for (let tx = -48; tx <= 48; tx += 12) {
      pushNormBox(fbSteelGeos, 0.34, 0.34, 24.0, tx, 15.7, -17.0, 4, 4);
      pushNormBox(fbSteelGeos, 0.24, 3.85, 0.26, tx, 17.65, -17.0, 4, 4);
      [-6.0, 6.0].forEach((sz) => {
        pushNormBox(fbSteelGeos, 0.22, 1.95, 0.22, tx, 16.7, -17.0 + sz, 4, 4);
      });
      const rafterN = new THREE.BoxGeometry(0.30, 0.28, 12.6);
      rafterN.rotateX(-0.306);
      rafterN.translate(tx, 17.7, -23.0);
      fbSteelGeos.push(normalizeForMerge(rafterN));
      rafterN.dispose();
      const rafterS = new THREE.BoxGeometry(0.30, 0.28, 12.6);
      rafterS.rotateX(0.306);
      rafterS.translate(tx, 17.7, -11.0);
      fbSteelGeos.push(normalizeForMerge(rafterS));
      rafterS.dispose();
    }
    pushNormBox(fbSteelGeos, 38.5, 1.05, 0.14, -34.75, 6.95, -34.0, 4, 4);
    pushNormBox(fbSteelGeos, 38.5, 1.05, 0.14, 34.75, 6.95, -34.0, 4, 4);
    pushNormBox(fbSteelGeos, 38.5, 1.05, 0.14, -34.75, 6.95, -5.0, 4, 4);
    pushNormBox(fbSteelGeos, 38.5, 1.05, 0.14, 34.75, 6.95, -5.0, 4, 4);

    const fbSandGeo = trackGeo(mergeGeometries(fbSandstoneGeos, false));
    fbSandstoneGeos.forEach((g) => g.dispose());
    const fbBakeStat = bakeUrbanRadiosityVertexColors(fbSandGeo, occluderGrid, sampleTerrainY, {
      offsetX: FB_CX,
      offsetY: sampleTerrainY(FB_CX, FB_CZ),
      offsetZ: FB_CZ,
      rotY: FB_ROT_Y,
    });
    cpuGiTotalVerts += fbBakeStat.vertexCount;
    cpuGiTotalMs += fbBakeStat.bakeMs;
    const fbSandMesh = new THREE.Mesh(fbSandGeo, archetypeMats.ferry_nave);
    fbSandMesh.castShadow = true;
    fbSandMesh.receiveShadow = true;
    fbSandMesh.userData.ferryBuilding = true;
    fbGroup.add(fbSandMesh);
    buildingMeshes.push(fbSandMesh);

    const fbTrimMesh = new THREE.Mesh(trackGeo(mergeGeometries(fbTrimGeos, false)), stoneTrimMat);
    fbTrimGeos.forEach((g) => g.dispose());
    fbTrimMesh.castShadow = true;
    fbTrimMesh.receiveShadow = true;
    fbTrimMesh.userData.ferryBuilding = true;
    fbGroup.add(fbTrimMesh);
    buildingMeshes.push(fbTrimMesh);

    const fbSteelMesh = new THREE.Mesh(
      trackGeo(mergeGeometries(fbSteelGeos, false)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0x26323d, metalness: 0.78, roughness: 0.34 }))
    );
    fbSteelGeos.forEach((g) => g.dispose());
    fbGroup.add(fbSteelMesh);

    // Pitched daylight clerestory skylight glazing spanning the Grand Nave (merged 1 DC)
    const skylightMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x9ecae0,
        transparent: true,
        opacity: 0.32,
        roughness: 0.12,
        metalness: 0.18,
        side: THREE.DoubleSide,
      })
    );
    const skyN = new THREE.PlaneGeometry(112.0, 12.65);
    skyN.rotateX(-Math.PI / 2 - 0.306);
    skyN.translate(0, 17.75, -23.0);
    const skyS = new THREE.PlaneGeometry(112.0, 12.65);
    skyS.rotateX(-Math.PI / 2 + 0.306);
    skyS.translate(0, 17.75, -11.0);
    const mergedSkyPanes = trackGeo(mergeGeometries([normalizeForMerge(skyN), normalizeForMerge(skyS)], false));
    skyN.dispose();
    skyS.dispose();
    fbGroup.add(new THREE.Mesh(mergedSkyPanes, skylightMat));

    // Polished diamond marble terrazzo concourse floor & central brass compass medallion
    const terrazzoTex = createTerrazzoFloorTexture();
    terrazzoTex.anisotropy = anisotropy;
    textures.push(terrazzoTex);
    const terrazzoFloor = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(111.0, 54.9)),
      trackMat(new THREE.MeshStandardMaterial({ map: terrazzoTex, roughness: 0.34, metalness: 0.08 }))
    );
    terrazzoFloor.rotation.x = -Math.PI / 2;
    terrazzoFloor.position.set(0, 0.145, -15.05);
    terrazzoFloor.receiveShadow = true;
    fbGroup.add(terrazzoFloor);

    const brassMedallion = new THREE.Mesh(
      trackGeo(new THREE.RingGeometry(2.9, 3.45, 36)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.78, roughness: 0.25, side: THREE.DoubleSide }))
    );
    brassMedallion.rotation.x = -Math.PI / 2;
    brassMedallion.position.set(0, 0.162, -16.0);
    const marbleCenter = new THREE.Mesh(
      trackGeo(new THREE.CircleGeometry(2.9, 32)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe6e0d2, roughness: 0.28, metalness: 0.06 }))
    );
    marbleCenter.rotation.x = -Math.PI / 2;
    marbleCenter.position.set(0, 0.16, -16.0);
    fbGroup.add(brassMedallion, marbleCenter);

    // Artisan marketplace stalls along side concourse bays (central entry-to-bayfront axis stays open)
    const stallSlots: Array<[number, number, number]> = [
      [-46, -36.5, 0], [-34, -36.5, 0], [-22, -36.5, 0],
      [22, -36.5, 0], [34, -36.5, 0], [46, -36.5, 0],
      [-46, 0.2, Math.PI], [-34, 0.2, Math.PI], [-22, 0.2, Math.PI],
      [22, 0.2, Math.PI], [34, 0.2, Math.PI], [46, 0.2, Math.PI],
    ];
    const stallCounterGeo = trackGeo(new THREE.BoxGeometry(6.4, 1.08, 2.4));
    stallCounterGeo.translate(0, 0.68, 0);
    const stallAwningGeo = trackGeo(new THREE.BoxGeometry(6.6, 0.14, 2.8));
    stallAwningGeo.translate(0, 3.15, 0);
    const stallCounters = new THREE.InstancedMesh(
      stallCounterGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0x7c5338, roughness: 0.72 })),
      stallSlots.length
    );
    const stallAwnings = new THREE.InstancedMesh(
      stallAwningGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65 })),
      stallSlots.length
    );
    const stallPalette = [0xc85a32, 0x2f5d50, 0x2b4560, 0xa67c37];
    stallSlots.forEach(([sx, sz, srot], idx) => {
      dummy.position.set(sx, 0, sz);
      dummy.rotation.set(0, srot, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      stallCounters.setMatrixAt(idx, dummy.matrix);
      stallAwnings.setMatrixAt(idx, dummy.matrix);
      stallAwnings.setColorAt(idx, new THREE.Color(stallPalette[idx % stallPalette.length]));
    });
    stallCounters.castShadow = true;
    fbGroup.add(stallCounters, stallAwnings);
    instancedMeshes.push(stallCounters, stallAwnings);

    // 9 Hanging Brass Chandeliers down the Grand Nave centerline + 1 lightweight interior warm PointLight
    const stemGeo = trackGeo(new THREE.CylinderGeometry(0.05, 0.05, 4.4, 6));
    stemGeo.translate(0, 2.2, 0);
    const chandelierGlobeGeo = trackGeo(new THREE.SphereGeometry(0.46, 12, 10));
    const brassChandelierMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb98a3b, metalness: 0.82, roughness: 0.26 }));
    const chandelierGlobeMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xfff3d6, emissive: 0xffd280, emissiveIntensity: 0.55, roughness: 0.22 })
    );
    nightEmissiveMats.push({ mat: chandelierGlobeMat, base: 0.45, nightPeak: 2.2 });
    const chanStems = new THREE.InstancedMesh(stemGeo, brassChandelierMat, 9);
    const chanGlobes = new THREE.InstancedMesh(chandelierGlobeGeo, chandelierGlobeMat, 9);
    for (let i = 0; i < 9; i++) {
      const lx = -48 + i * 12;
      dummy.position.set(lx, 11.4, -17.0);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      chanStems.setMatrixAt(i, dummy.matrix);
      chanGlobes.setMatrixAt(i, dummy.matrix);
    }
    fbGroup.add(chanStems, chanGlobes);
    instancedMeshes.push(chanStems, chanGlobes);

    ferryInteriorLight = new THREE.PointLight(0xffdca8, 14.0, 68, 1.4);
    ferryInteriorLight.position.set(0, 10.6, -16.0);
    fbGroup.add(ferryInteriorLight);

    // Gabled opaque wing ridge roofs ONLY over the solid North & South wings (merged 1 DC)
    const wingRidgeMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c686e, metalness: 0.48, roughness: 0.45 }));
    const wingRidgeGeos: THREE.BufferGeometry[] = [];
    [-77.5, 79.0].forEach((wx) => {
      const wr = new THREE.CylinderGeometry(3.8, 3.8, 42, 3);
      wr.rotateZ(Math.PI / 2);
      wr.scale(1, 0.55, 1.6);
      wr.translate(wx, 17.5, -17.0);
      wingRidgeGeos.push(normalizeForMerge(wr));
      wr.dispose();
    });
    fbGroup.add(new THREE.Mesh(trackGeo(mergeGeometries(wingRidgeGeos, false)), wingRidgeMat));
    wingRidgeGeos.forEach((g) => g.dispose());

    // Split rooftop sign "PORT OF" (left of clock tower) & "SAN FRANCISCO" (right) in 1 draw call
    {
      const sc = document.createElement("canvas");
      sc.width = 1024;
      sc.height = 128;
      const sctx = sc.getContext("2d")!;
      sctx.clearRect(0, 0, 1024, 128);
      sctx.fillStyle = "#f4f1e6";
      sctx.font = "700 44px Georgia, serif";
      sctx.textAlign = "center";
      sctx.textBaseline = "middle";
      sctx.fillText("PORT OF", 180, 68);
      sctx.fillText("SAN FRANCISCO", 760, 68);
      const stex = new THREE.CanvasTexture(sc);
      stex.colorSpace = THREE.SRGBColorSpace;
      textures.push(stex);
      const smat = trackMat(
        new THREE.MeshStandardMaterial({
          map: stex,
          transparent: true,
          side: THREE.DoubleSide,
          emissive: new THREE.Color(0xfff0c4),
          emissiveMap: stex,
          emissiveIntensity: 0.22,
        })
      );
      nightEmissiveMats.push({ mat: smat, base: 0.12, nightPeak: 1.45 });
      const smesh = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(88.0, 5.2)), smat);
      smesh.position.set(5.0, 19.8, 5.2);
      fbGroup.add(smesh);
    }

    // Rooftop solar PV strips along the Ferry Building bayside roof (merged into 1 draw call)
    const pvTex = createDistrictSolarTexture();
    textures.push(pvTex);
    const roofPvMat = trackMat(new THREE.MeshStandardMaterial({ map: pvTex, roughness: 0.24, metalness: 0.35 }));
    const fbPvGeos: THREE.BufferGeometry[] = [];
    for (let s = -76; s <= 76; s += 16) {
      if (Math.abs(s) < 18) continue;
      const pv = new THREE.BoxGeometry(11.5, 0.16, 4.8);
      pv.rotateX(0.22);
      pv.translate(s, 16.6, -4.5);
      fbPvGeos.push(normalizeForMerge(pv));
      pv.dispose();
    }
    if (fbPvGeos.length > 0) {
      fbGroup.add(new THREE.Mesh(trackGeo(mergeGeometries(fbPvGeos, false)), roofPvMat));
      fbPvGeos.forEach((g) => g.dispose());
    }

    // Two iconic flared fluted Embarcadero light towers flanking Harry Bridges Plaza (merged into 3 draw calls total)
    const towerBaseMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x999891, roughness: 0.82 }));
    const towerMetal = trackMat(new THREE.MeshStandardMaterial({ color: 0x777e84, metalness: 0.65, roughness: 0.38 }));
    const towerLampMat = trackMat(
      new THREE.MeshStandardMaterial({ color: 0xfff0cc, emissive: 0xffd27d, emissiveIntensity: 0.15 })
    );
    nightEmissiveMats.push({ mat: towerLampMat, base: 0.08, nightPeak: 2.8 });
    const ltBaseGeos: THREE.BufferGeometry[] = [];
    const ltMetalGeos: THREE.BufferGeometry[] = [];
    const ltLampGeos: THREE.BufferGeometry[] = [];
    [
      [-22.0, -8.0],
      [26.0, 46.0],
    ].forEach(([tx, tz]) => {
      const base = new THREE.CylinderGeometry(2.1, 2.7, 1.3, 8);
      base.translate(tx, 0.65, tz);
      ltBaseGeos.push(normalizeForMerge(base));
      base.dispose();
      const shaft = new THREE.CylinderGeometry(0.45, 0.68, 13.5, 10);
      shaft.translate(tx, 7.6, tz);
      ltMetalGeos.push(normalizeForMerge(shaft));
      shaft.dispose();
      const flare = new THREE.CylinderGeometry(2.4, 0.55, 2.8, 10);
      flare.translate(tx, 14.8, tz);
      ltMetalGeos.push(normalizeForMerge(flare));
      flare.dispose();
      const lamp = new THREE.CylinderGeometry(2.1, 1.6, 0.7, 10);
      lamp.translate(tx, 16.2, tz);
      ltLampGeos.push(normalizeForMerge(lamp));
      lamp.dispose();
    });
    root.add(
      new THREE.Mesh(trackGeo(mergeGeometries(ltBaseGeos, false)), towerBaseMat),
      new THREE.Mesh(trackGeo(mergeGeometries(ltMetalGeos, false)), towerMetal),
      new THREE.Mesh(trackGeo(mergeGeometries(ltLampGeos, false)), towerLampMat)
    );
    ltBaseGeos.forEach((g) => g.dispose());
    ltMetalGeos.forEach((g) => g.dispose());
    ltLampGeos.forEach((g) => g.dispose());
  }

  // --- 7B. Enterable Landmark Pavilions for Tokyo Shibuya & Lagos Victoria Island ---
  if (isTokyo) {
    const tGroup = new THREE.Group();
    const ty = sampleTerrainY(16.0, 8.0);
    tGroup.position.set(16.0, ty, 8.0);
    root.add(tGroup);

    const floorMesh = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(18.0, 14.0)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xc8c5bc, roughness: 0.42, metalness: 0.08 }))
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0.145;
    floorMesh.receiveShadow = true;
    const tactileLine = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(17.4, 0.65)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe6b422, roughness: 0.55 }))
    );
    tactileLine.rotation.x = -Math.PI / 2;
    tactileLine.position.set(0, 0.155, 0);
    tGroup.add(floorMesh, tactileLine);

    const colMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x333c46, metalness: 0.78, roughness: 0.3 }));
    const cedarMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x9c6e44, roughness: 0.68 }));
    const glassMat = trackMat(
      new THREE.MeshPhysicalMaterial({ color: 0x8fd2e8, transparent: true, opacity: 0.3, roughness: 0.1, metalness: 0.15, side: THREE.DoubleSide })
    );
    [
      [-8.7, -6.7], [-3.0, -6.7], [3.0, -6.7], [8.7, -6.7],
      [-8.7, 6.7], [-3.0, 6.7], [3.0, 6.7], [8.7, 6.7],
    ].forEach(([cx, cz]) => {
      const col = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.45, 7.2, 0.45)), colMat);
      col.position.set(cx, 3.6, cz);
      col.castShadow = true;
      tGroup.add(col);
    });
    // Translucent low-iron glass N/S walls + cedar fascia header & E/W portal side walls (leaving 6.4m wide West/East entries!)
    [-6.9, 6.9].forEach((wz) => {
      const glassWall = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(17.8, 6.4, 0.16)), glassMat);
      glassWall.position.set(0, 3.35, wz);
      tGroup.add(glassWall);
    });
    [-8.9, 8.9].forEach((wx) => {
      [-5.1, 5.1].forEach((wz) => {
        const wing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.45, 7.2, 3.8)), colMat);
        wing.position.set(wx, 3.6, wz);
        tGroup.add(wing);
      });
      const portalHeader = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.5, 2.2, 14.0)), cedarMat);
      portalHeader.position.set(wx, 6.1, 0);
      tGroup.add(portalHeader);
    });
    const roofDeck = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(18.8, 0.36, 14.8)), glassMat);
    roofDeck.position.set(0, 7.35, 0);
    tGroup.add(roofDeck);
    pavInteriorLight = new THREE.PointLight(0xfff0d4, 12.0, 28, 1.5);
    pavInteriorLight.position.set(0, 5.8, 0);
    tGroup.add(pavInteriorLight);
  }

  if (isLagos) {
    const lGroup = new THREE.Group();
    const ly = sampleTerrainY(-14.0, 16.0);
    lGroup.position.set(-14.0, ly, 16.0);
    root.add(lGroup);

    const floorMesh = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(16.0, 12.0)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xd8d0c0, roughness: 0.45, metalness: 0.06 }))
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0.145;
    floorMesh.receiveShadow = true;
    lGroup.add(floorMesh);

    const concMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xc9bfa8, roughness: 0.78 }));
    const louverMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x2f434a, metalness: 0.65, roughness: 0.35 }));
    const scadaMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x4fd1e0, emissive: 0x4fd1e0, emissiveIntensity: 0.9 }));
    [
      [-7.7, -5.7], [-2.5, -5.7], [2.5, -5.7], [7.7, -5.7],
      [-7.7, 5.7], [-2.5, 5.7], [2.5, 5.7], [7.7, 5.7],
    ].forEach(([cx, cz]) => {
      const col = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.48, 6.2, 0.48)), concMat);
      col.position.set(cx, 3.1, cz);
      col.castShadow = true;
      lGroup.add(col);
    });
    // Horizontal brise-soleil coastal louvers along N/S walls + SCADA wall displays + wide 6m E/W open portals
    [-5.85, 5.85].forEach((wz) => {
      for (let h = 1.6; h <= 5.4; h += 0.95) {
        const louver = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(15.6, 0.16, 0.42)), louverMat);
        louver.position.set(0, h, wz);
        lGroup.add(louver);
      }
      const scadaBar = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(5.2, 0.75, 0.12)), scadaMat);
      scadaBar.position.set(0, 2.3, wz > 0 ? wz - 0.35 : wz + 0.35);
      lGroup.add(scadaBar);
    });
    [-7.85, 7.85].forEach((wx) => {
      [-4.5, 4.5].forEach((wz) => {
        const wing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.45, 6.2, 3.0)), concMat);
        wing.position.set(wx, 3.1, wz);
        lGroup.add(wing);
      });
      const portalBeam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.48, 1.8, 12.0)), concMat);
      portalBeam.position.set(wx, 5.3, 0);
      lGroup.add(portalBeam);
    });
    const overhang = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(17.4, 0.35, 13.4)), louverMat);
    overhang.position.set(0, 6.35, 0);
    overhang.castShadow = true;
    lGroup.add(overhang);
    pavInteriorLight = new THREE.PointLight(0xffe6ba, 12.0, 26, 1.5);
    pavInteriorLight.position.set(0, 5.1, 0);
    lGroup.add(pavInteriorLight);
  }

  if (isLondon) {
    const [pcx, pcz] = londonPavCenter;
    const lonGroup = new THREE.Group();
    const ly = sampleTerrainY(pcx, pcz);
    lonGroup.position.set(pcx, ly, pcz);
    root.add(lonGroup);

    const floorMesh = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(16.0, 12.0)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xd9d3c7, roughness: 0.38, metalness: 0.08 }))
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0.145;
    floorMesh.receiveShadow = true;
    lonGroup.add(floorMesh);

    const portlandMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xded9cc, roughness: 0.68 }));
    const brassMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb98a3b, metalness: 0.8, roughness: 0.28 }));
    const lowIronGlass = trackMat(
      new THREE.MeshPhysicalMaterial({ color: 0xa6d2df, transparent: true, opacity: 0.3, roughness: 0.1, metalness: 0.15, side: THREE.DoubleSide })
    );
    [
      [-7.7, -5.7], [-2.5, -5.7], [2.5, -5.7], [7.7, -5.7],
      [-7.7, 5.7], [-2.5, 5.7], [2.5, 5.7], [7.7, 5.7],
    ].forEach(([cx, cz]) => {
      const col = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.26, 0.29, 6.4, 10)), portlandMat);
      col.position.set(cx, 3.2, cz);
      col.castShadow = true;
      lonGroup.add(col);
    });
    [-5.85, 5.85].forEach((wz) => {
      const gw = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(15.6, 5.4, 0.16)), lowIronGlass);
      gw.position.set(0, 2.85, wz);
      const trim = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.2, 0.45, 0.38)), brassMat);
      trim.position.set(0, 6.0, wz);
      lonGroup.add(gw, trim);
    });
    [-7.85, 7.85].forEach((wx) => {
      [-4.5, 4.5].forEach((wz) => {
        const wing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 6.4, 3.0)), portlandMat);
        wing.position.set(wx, 3.2, wz);
        lonGroup.add(wing);
      });
      const beam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.46, 1.7, 12.0)), portlandMat);
      beam.position.set(wx, 5.55, 0);
      lonGroup.add(beam);
    });
    const skyRoof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.8, 0.28, 12.8)), lowIronGlass);
    skyRoof.position.set(0, 6.5, 0);
    lonGroup.add(skyRoof);
    pavInteriorLight = new THREE.PointLight(0xffe6bd, 12.0, 28, 1.4);
    pavInteriorLight.position.set(0, 5.2, 0);
    lonGroup.add(pavInteriorLight);
  }

  if (isSydney) {
    const [pcx, pcz] = sydneyPavCenter;
    const sydGroup = new THREE.Group();
    sydGroup.position.set(pcx, sampleTerrainY(pcx, pcz), pcz);
    root.add(sydGroup);

    const floorMesh = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(16.0, 12.0)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe3d8c4, roughness: 0.42, metalness: 0.05 }))
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0.145;
    floorMesh.receiveShadow = true;
    sydGroup.add(floorMesh);

    const sydStoneMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd9bf94, roughness: 0.72 }));
    const timberMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x8f5b34, roughness: 0.58 }));
    const glassMat = trackMat(
      new THREE.MeshPhysicalMaterial({ color: 0x9bd4e2, transparent: true, opacity: 0.28, roughness: 0.1, metalness: 0.15, side: THREE.DoubleSide })
    );
    [
      [-7.7, -5.7], [-2.5, -5.7], [2.5, -5.7], [7.7, -5.7],
      [-7.7, 5.7], [-2.5, 5.7], [2.5, 5.7], [7.7, 5.7],
    ].forEach(([cx, cz]) => {
      const col = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.27, 0.3, 6.4, 10)), sydStoneMat);
      col.position.set(cx, 3.2, cz);
      col.castShadow = true;
      sydGroup.add(col);
    });
    [-5.85, 5.85].forEach((wz) => {
      const gw = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(15.6, 5.4, 0.16)), glassMat);
      gw.position.set(0, 2.85, wz);
      const beam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.2, 0.48, 0.4)), timberMat);
      beam.position.set(0, 6.0, wz);
      sydGroup.add(gw, beam);
    });
    [-7.85, 7.85].forEach((wx) => {
      [-4.5, 4.5].forEach((wz) => {
        const wing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.42, 6.4, 3.0)), sydStoneMat);
        wing.position.set(wx, 3.2, wz);
        sydGroup.add(wing);
      });
      const beam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.48, 1.7, 12.0)), timberMat);
      beam.position.set(wx, 5.55, 0);
      sydGroup.add(beam);
    });
    const skyRoof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.8, 0.28, 12.8)), glassMat);
    skyRoof.position.set(0, 6.5, 0);
    sydGroup.add(skyRoof);
    pavInteriorLight = new THREE.PointLight(0xffe8c2, 12.0, 28, 1.4);
    pavInteriorLight.position.set(0, 5.2, 0);
    sydGroup.add(pavInteriorLight);
  }

  if (isSaoPaulo) {
    const [pcx, pcz] = spPavCenter;
    const spGroup = new THREE.Group();
    spGroup.position.set(pcx, sampleTerrainY(pcx, pcz), pcz);
    root.add(spGroup);

    const floorMesh = new THREE.Mesh(
      trackGeo(new THREE.PlaneGeometry(16.0, 12.0)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xc9c6be, roughness: 0.44, metalness: 0.08 }))
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = 0.145;
    floorMesh.receiveShadow = true;
    spGroup.add(floorMesh);

    const concMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xaeb0b2, roughness: 0.78 }));
    const paulistaRedMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb92b27, metalness: 0.45, roughness: 0.36 }));
    const glassMat = trackMat(
      new THREE.MeshPhysicalMaterial({ color: 0x99d0df, transparent: true, opacity: 0.28, roughness: 0.1, metalness: 0.15, side: THREE.DoubleSide })
    );
    [
      [-7.7, -5.7], [-2.5, -5.7], [2.5, -5.7], [7.7, -5.7],
      [-7.7, 5.7], [-2.5, 5.7], [2.5, 5.7], [7.7, 5.7],
    ].forEach(([cx, cz]) => {
      const col = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.46, 6.4, 0.46)), concMat);
      col.position.set(cx, 3.2, cz);
      col.castShadow = true;
      spGroup.add(col);
    });
    [-5.85, 5.85].forEach((wz) => {
      const gw = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(15.6, 5.4, 0.16)), glassMat);
      gw.position.set(0, 2.85, wz);
      const beam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.4, 0.56, 0.44)), paulistaRedMat);
      beam.position.set(0, 6.05, wz);
      spGroup.add(gw, beam);
    });
    [-7.85, 7.85].forEach((wx) => {
      [-4.5, 4.5].forEach((wz) => {
        const wing = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.45, 6.4, 3.0)), concMat);
        wing.position.set(wx, 3.2, wz);
        spGroup.add(wing);
      });
      const beam = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.52, 1.75, 12.0)), paulistaRedMat);
      beam.position.set(wx, 5.55, 0);
      spGroup.add(beam);
    });
    const skyRoof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(16.8, 0.28, 12.8)), glassMat);
    skyRoof.position.set(0, 6.5, 0);
    spGroup.add(skyRoof);
    pavInteriorLight = new THREE.PointLight(0xffe6bd, 12.0, 28, 1.4);
    pavInteriorLight.position.set(0, 5.2, 0);
    spGroup.add(pavInteriorLight);
  }

  // --- 8. Real Mapped Street Trees (Instanced Canary Island Date Palms + Broad-Canopy Street Trees!) ---
  const mappedTrees = twin.trees && twin.trees.length > 0 ? twin.trees : [];
  const palms = mappedTrees.filter((tr) => tr.kind === "palm");
  const deciduous = mappedTrees.filter((tr) => tr.kind !== "palm");

  if (palms.length > 0) {
    // True-scale 10m Canary Island Date Palm (Phoenix canariensis) matching Embarcadero reference!
    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.15, 3.2, 0.04),
      new THREE.Vector3(0.32, 6.4, -0.06),
      new THREE.Vector3(0.42, 9.2, -0.10),
    ]);
    const palmTrunkGeo = trackGeo(new THREE.TubeGeometry(trunkCurve, 10, 0.34, 7, false));
    const crownPt = new THREE.Vector3(0.42, 9.2, -0.10);
    const verts: number[] = [];
    const cols: number[] = [];
    const across = new THREE.Vector3();
    for (let f = 0; f < 14; f++) {
      const ang = (f * Math.PI * 2) / 14;
      const lift = f % 3 === 0 ? 1.55 : f % 2 === 0 ? 0.65 : -0.1;
      const len = 3.1 + (f % 3) * 0.45;
      across.set(-Math.sin(ang), 0, Math.cos(ang));
      const pt = (u: number) =>
        new THREE.Vector3(
          crownPt.x + Math.cos(ang) * len * u,
          crownPt.y + Math.sin(u * Math.PI) * lift - u * u * 1.15,
          crownPt.z + Math.sin(ang) * len * u
        );
      for (let b = 0; b < 9; b++) {
        const u = 0.12 + b * 0.095;
        const r0 = pt(u);
        const r1 = pt(u + 0.11);
        const sz = (1 - u * 0.72) * 0.78;
        for (const side of [-1, 1]) {
          const tip = pt(u + 0.18).addScaledVector(across, side * sz);
          tip.y -= 0.25 + u * 0.35;
          for (const v of [r0, tip, r1]) verts.push(v.x, v.y, v.z);
          const col = new THREE.Color(f % 3 === 0 ? 0x567536 : 0x3b592c);
          for (let k = 0; k < 3; k++) cols.push(col.r, col.g, col.b);
        }
      }
    }
    const palmCrownGeo = trackGeo(new THREE.BufferGeometry());
    palmCrownGeo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    palmCrownGeo.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    palmCrownGeo.computeVertexNormals();

    const pTrunks = new THREE.InstancedMesh(
      palmTrunkGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0x6f6252, roughness: 0.92 })),
      palms.length
    );
    const pCrowns = new THREE.InstancedMesh(
      palmCrownGeo,
      trackMat(new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.80 })),
      palms.length
    );
    palms.forEach((tr, i) => {
      const y = sampleTerrainY(tr.x, tr.z);
      const sc = 0.86 + ((i * 19) % 7) * 0.045;
      dummy.position.set(tr.x, y, tr.z);
      dummy.rotation.set(0, i * 1.73, 0);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      pTrunks.setMatrixAt(i, dummy.matrix);
      pCrowns.setMatrixAt(i, dummy.matrix);
    });
    pTrunks.castShadow = true;
    pCrowns.castShadow = true;
    root.add(pTrunks, pCrowns);
    instancedMeshes.push(pTrunks, pCrowns);
  }

  if (deciduous.length > 0) {
    const dTrunkParts: THREE.BufferGeometry[] = [];
    const addTrunkLimb = (
      rTop: number,
      rBot: number,
      h: number,
      x: number,
      y: number,
      z: number,
      hex: number,
      rotZ = 0,
      rotY = 0
    ) => {
      const g = new THREE.CylinderGeometry(rTop, rBot, h, 7);
      if (rotZ !== 0) g.rotateZ(rotZ);
      if (rotY !== 0) g.rotateY(rotY);
      g.translate(x, y, z);
      pushColoredGeo(dTrunkParts, g, hex);
    };
    addTrunkLimb(0.24, 0.38, 0.72, 0, 0.36, 0, 0xd8d0c6);
    addTrunkLimb(0.16, 0.26, 3.6, 0, 2.15, 0, 0xffffff);
    addTrunkLimb(0.06, 0.11, 1.75, -0.46, 4.15, 0.12, 0xebe3d8, 0.48, 0);
    addTrunkLimb(0.06, 0.11, 1.65, 0.38, 4.05, 0.32, 0xe6ddd2, -0.46, 2.1);
    addTrunkLimb(0.055, 0.10, 1.55, 0.14, 4.0, -0.44, 0xf2eae0, 0.44, 4.2);
    const dTrunkGeo = trackGeo(mergeGeometries(dTrunkParts, false));
    dTrunkParts.forEach((g) => g.dispose());

    const dCrownParts: THREE.BufferGeometry[] = [];
    const addCrownLobe = (
      rad: number,
      sx: number,
      sy: number,
      sz: number,
      x: number,
      y: number,
      z: number,
      hex: number
    ) => {
      const lobe = new THREE.IcosahedronGeometry(rad, 1);
      lobe.scale(sx, sy, sz);
      lobe.translate(x, y, z);
      pushColoredGeo(dCrownParts, lobe, hex);
    };
    addCrownLobe(1.75, 1.12, 0.84, 1.05, 0, 6.45, 0, 0xffffff);
    addCrownLobe(1.55, 1.05, 0.82, 1.0, -1.28, 5.45, 0.55, 0xeaf5e2);
    addCrownLobe(1.50, 1.0, 0.80, 1.08, 1.22, 5.55, 0.62, 0xd4e8c9);
    addCrownLobe(1.48, 1.08, 0.85, 0.96, 0.25, 5.35, -1.25, 0xf2f8e6);
    addCrownLobe(1.42, 1.18, 0.65, 1.15, -0.32, 4.75, -0.18, 0xbfd7b4);
    const dCrownGeo = trackGeo(mergeGeometries(dCrownParts, false));
    dCrownParts.forEach((g) => g.dispose());

    const dTrunks = new THREE.InstancedMesh(
      dTrunkGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, vertexColors: true })),
      deciduous.length
    );
    const dCrowns = new THREE.InstancedMesh(
      dCrownGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.84, vertexColors: true })),
      deciduous.length
    );
    const barkPalette = [0x5c4c3e, 0x524234, 0x675647, 0x4b3d30];
    const leafPalette = [0x466d37, 0x3b5e2e, 0x537a41, 0x3f653b, 0x5d8242];
    deciduous.forEach((tr, i) => {
      const y = sampleTerrainY(tr.x, tr.z);
      const sc = 0.85 + ((i * 13) % 6) * 0.06;
      dummy.position.set(tr.x, y, tr.z);
      dummy.rotation.set(0, i * 2.1, 0);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      dTrunks.setMatrixAt(i, dummy.matrix);
      dCrowns.setMatrixAt(i, dummy.matrix);
      dTrunks.setColorAt(i, new THREE.Color(barkPalette[i % barkPalette.length]));
      dCrowns.setColorAt(i, new THREE.Color(leafPalette[i % leafPalette.length]));
    });
    if (dTrunks.instanceColor) dTrunks.instanceColor.needsUpdate = true;
    if (dCrowns.instanceColor) dCrowns.instanceColor.needsUpdate = true;
    dTrunks.castShadow = true;
    dCrowns.castShadow = true;
    root.add(dTrunks, dCrowns);
    instancedMeshes.push(dTrunks, dCrowns);
  }

  // --- 9. Vintage Embarcadero Streetlights, Plaza Benches & Seawall Bollards (InstancedMesh) ---
  const lampPositions: Array<[number, number]> = [];
  if (isSF) {
    // Line both sides of The Embarcadero promenade & Harry Bridges Plaza
    for (let s = -110; s <= 155; s += 24) {
      lampPositions.push([38 + s * 0.591, -7 + s * 0.807]);
      lampPositions.push([12 + s * 0.591, 12 + s * 0.807]);
    }
  } else {
    for (let s = -60; s <= 60; s += 24) {
      lampPositions.push([s, -18], [s, 18]);
    }
  }

  const poleGeo = trackGeo(new THREE.CylinderGeometry(0.08, 0.14, 5.8, 7));
  poleGeo.translate(0, 2.9, 0);
  const globeGeo = trackGeo(new THREE.SphereGeometry(0.32, 10, 8));
  globeGeo.translate(0, 6.0, 0);
  const lampGlobeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xfff5d8,
      emissive: 0xffc66e,
      emissiveIntensity: 0.1,
      roughness: 0.25,
    })
  );
  nightEmissiveMats.push({ mat: lampGlobeMat, base: 0.05, nightPeak: 3.2 });

  const lampPoles = new THREE.InstancedMesh(
    poleGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0x2d3a36, metalness: 0.72, roughness: 0.35 })),
    lampPositions.length
  );
  const lampGlobes = new THREE.InstancedMesh(globeGeo, lampGlobeMat, lampPositions.length);
  lampPositions.forEach(([lx, lz], i) => {
    const ly = sampleTerrainY(lx, lz) + 0.1;
    dummy.position.set(lx, ly, lz);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    lampPoles.setMatrixAt(i, dummy.matrix);
    lampGlobes.setMatrixAt(i, dummy.matrix);
  });
  root.add(lampPoles, lampGlobes);
  instancedMeshes.push(lampPoles, lampGlobes);

  // Subtle warm point light illuminating Ferry Plaza Microgrid Hub & Arcade at night (1 lightweight point light!)
  const plazaNightLight = new THREE.PointLight(0xffcb7a, 0.0, 58, 1.5);
  plazaNightLight.position.set(54, 8.5, 22);
  root.add(plazaNightLight);

  // --- 10. Inspectable Solver-Connected Infrastructure Stations Along the Route (Batched Geometry + 1-DC Instanced Beacons) ---
  const stationClickables: Array<{ mesh: THREE.Object3D; station: InspectableStation }> = [];
  const stationBeacons: Array<{ idx: number; station: InspectableStation; pos: THREE.Vector3; groundY: number }> = [];
  const bessLedMats: THREE.MeshStandardMaterial[] = [];
  let anemometerRotor: THREE.Group | null = null;
  const solarStationTex = createDistrictSolarTexture();
  textures.push(solarStationTex);

  const stConcreteGeos: THREE.BufferGeometry[] = [];
  const stSteelGeos: THREE.BufferGeometry[] = [];
  const stDarkGeos: THREE.BufferGeometry[] = [];
  const stAmberGeos: THREE.BufferGeometry[] = [];
  const stScreenGeos: THREE.BufferGeometry[] = [];
  const stLedGeos: THREE.BufferGeometry[] = [];

  const stConcreteMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x9b9991, roughness: 0.85 }));
  const stSteelMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x9aa4ae, metalness: 0.8, roughness: 0.26 }));
  const stDarkMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x222c38, metalness: 0.65, roughness: 0.34 }));
  const stAmberMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.65, roughness: 0.28 }));
  const stScreenMat = trackMat(new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
  const stLedMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 1.25, roughness: 0.2 })
  );
  bessLedMats.push(stLedMat);

  const stWorldMat4 = new THREE.Matrix4();
  const stLocalMat4 = new THREE.Matrix4();
  const stEuler = new THREE.Euler();
  const stQuat = new THREE.Quaternion();
  const stPosV = new THREE.Vector3();
  const stScaleV = new THREE.Vector3(1, 1, 1);

  const pushStationGeo = (
    bucket: THREE.BufferGeometry[],
    rawGeo: THREE.BufferGeometry,
    sx: number,
    sy: number,
    sz: number,
    stRotY: number,
    lx: number,
    ly: number,
    lz: number,
    rx = 0,
    ry = 0,
    rz = 0
  ) => {
    stEuler.set(rx, ry, rz);
    stQuat.setFromEuler(stEuler);
    stPosV.set(lx, ly, lz);
    stLocalMat4.compose(stPosV, stQuat, stScaleV);
    stEuler.set(0, stRotY, 0);
    stQuat.setFromEuler(stEuler);
    stPosV.set(sx, sy, sz);
    stWorldMat4.compose(stPosV, stQuat, stScaleV).multiply(stLocalMat4);
    rawGeo.applyMatrix4(stWorldMat4);
    bucket.push(normalizeForMerge(rawGeo));
    rawGeo.dispose();
  };

  (twin.inspectable_stations || []).forEach((st) => {
    const [sx, sz] = st.pos_m;
    const sy = sampleTerrainY(sx, sz) + 0.12;
    const isIndoorPavilionStation =
      st.id === "station_london_microgrid" ||
      st.id === "station_shibuya_microgrid" ||
      st.id === "station_lagos_microgrid" ||
      st.id === "station_sydney_microgrid" ||
      st.id === "station_sp_microgrid";
    const stRotY = isSF
      ? -0.939
      : st.pack_id === "energy_microgrid" &&
        (st.id === "station_london_microgrid" ||
          st.id === "station_sydney_microgrid" ||
          st.id === "station_sp_microgrid")
      ? -Math.PI / 2
      : 0;

    const stGroup = new THREE.Group();
    stGroup.position.set(sx, sy, sz);
    stGroup.rotation.y = stRotY;
    root.add(stGroup);

    // Hitbox proxy for effortless clicking from walking distance
    const hitbox = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(7.2, 4.6, 5.2)),
      trackMat(new THREE.MeshBasicMaterial({ visible: false }))
    );
    hitbox.position.y = 2.3;
    hitbox.userData.excludeFromGlb = true;
    stGroup.add(hitbox);
    stationClickables.push({ mesh: hitbox, station: st });

    // Track diegetic cyan-amber telemetry plinth ring for single-draw-call InstancedMesh batching
    stationBeacons.push({ idx: stationBeacons.length, station: st, pos: new THREE.Vector3(sx, sy + 1.4, sz), groundY: sy + 0.05 });

    if (st.pack_id === "energy_microgrid") {
      const pvMat = trackMat(new THREE.MeshStandardMaterial({ map: solarStationTex, roughness: 0.24, metalness: 0.35 }));
      if (!isIndoorPavilionStation) {
        [
          [-2.8, -1.6], [2.8, -1.6], [-2.8, 1.6], [2.8, 1.6],
        ].forEach(([px, pz]) => {
          pushStationGeo(stSteelGeos, new THREE.CylinderGeometry(0.11, 0.13, 3.4, 8), sx, sy, sz, stRotY, px, 1.7, pz);
        });
        const pvRoof = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.4, 0.14, 3.9)), [stSteelMat, stSteelMat, pvMat, stSteelMat, stSteelMat, stSteelMat]);
        pvRoof.position.set(0, 3.45, 0);
        pvRoof.rotation.x = 0.18;
        pvRoof.castShadow = true;
        stGroup.add(pvRoof);
      } else {
        pushStationGeo(stConcreteGeos, new THREE.BoxGeometry(5.8, 0.16, 2.8), sx, sy, sz, stRotY, 0.3, 0.08, 0);
      }
      pushStationGeo(stDarkGeos, new THREE.BoxGeometry(3.4, 2.05, 1.65), sx, sy, sz, stRotY, -0.9, 1.03, 0);
      for (let i = 0; i < 4; i++) {
        pushStationGeo(stLedGeos, new THREE.BoxGeometry(0.12, 0.65, 0.06), sx, sy, sz, stRotY, -2.05 + i * 0.76, 1.15, 0.85);
      }
      pushStationGeo(stAmberGeos, new THREE.BoxGeometry(1.15, 1.65, 0.95), sx, sy, sz, stRotY, 1.85, 0.83, 0.1);
      pushStationGeo(stScreenGeos, new THREE.PlaneGeometry(0.68, 0.42), sx, sy, sz, stRotY, 1.85, 1.18, 0.59);
    } else if (st.pack_id === "urban_grid_supply_chain") {
      pushStationGeo(stConcreteGeos, new THREE.BoxGeometry(4.4, 0.25, 3.2), sx, sy, sz, stRotY, 0, 0.12, 0);
      const txBody = new THREE.Mesh(
        trackGeo(new THREE.BoxGeometry(3.2, 2.15, 2.0)),
        trackMat(new THREE.MeshStandardMaterial({ color: 0x42564a, metalness: 0.55, roughness: 0.42 }))
      );
      txBody.position.y = 1.25;
      txBody.castShadow = true;
      stGroup.add(txBody);
      pushStationGeo(stAmberGeos, new THREE.BoxGeometry(0.45, 0.18, 0.08), sx, sy, sz, stRotY, 0, 1.85, 1.03);
    } else if (st.pack_id === "structural_fea_2d") {
      pushStationGeo(stDarkGeos, new THREE.BoxGeometry(4.4, 0.34, 2.2), sx, sy, sz, stRotY, 0, 0.17, 0);
      [-1.55, 1.55].forEach((ix) => {
        pushStationGeo(stDarkGeos, new THREE.CylinderGeometry(0.28, 0.3, 0.45, 12), sx, sy, sz, stRotY, ix, 0.56, 0);
      });
      pushStationGeo(stSteelGeos, new THREE.BoxGeometry(3.9, 0.14, 0.24), sx, sy, sz, stRotY, 0, 0.92, 0);
      const archGeo = new THREE.TorusGeometry(1.95, 0.085, 8, 18, Math.PI);
      archGeo.scale(1.0, 0.62, 1.0);
      pushStationGeo(stSteelGeos, archGeo, sx, sy, sz, stRotY, 0, 0.92, 0);
      [-1.1, -0.55, 0, 0.55, 1.1].forEach((px) => {
        const normX = px / 1.95;
        const archH = Math.sqrt(Math.max(0, 1 - normX * normX)) * 1.21;
        pushStationGeo(stLedGeos, new THREE.BoxGeometry(0.08, Math.max(0.25, archH), 0.14), sx, sy, sz, stRotY, px, 0.92 + archH * 0.5, 0);
      });
      pushStationGeo(stAmberGeos, new THREE.BoxGeometry(0.95, 1.45, 0.55), sx, sy, sz, stRotY, 0, 0.72, 1.32);
      pushStationGeo(stScreenGeos, new THREE.PlaneGeometry(0.72, 0.44), sx, sy, sz, stRotY, 0, 1.05, 1.61);
    } else if (st.pack_id === "electromagnetics") {
      pushStationGeo(stConcreteGeos, new THREE.BoxGeometry(2.8, 0.28, 2.2), sx, sy, sz, stRotY, 0, 0.14, 0);
      pushStationGeo(stSteelGeos, new THREE.CylinderGeometry(0.11, 0.18, 5.8, 10), sx, sy, sz, stRotY, 0, 3.0, 0);
      const antMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.38 }));
      const panelGeos: THREE.BufferGeometry[] = [];
      [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3].forEach((a) => {
        const panel = new THREE.BoxGeometry(0.32, 1.15, 0.16);
        panel.rotateY(a);
        panel.translate(Math.sin(a) * 0.42, 5.3, Math.cos(a) * 0.42);
        panelGeos.push(normalizeForMerge(panel));
        panel.dispose();
      });
      stGroup.add(new THREE.Mesh(trackGeo(mergeGeometries(panelGeos, false)), antMat));
      panelGeos.forEach((g) => g.dispose());
      pushStationGeo(stLedGeos, new THREE.TorusGeometry(0.65, 0.04, 8, 20), sx, sy, sz, stRotY, 0, 5.3, 0, Math.PI / 2, 0, 0);
      pushStationGeo(stDarkGeos, new THREE.BoxGeometry(1.1, 1.4, 0.7), sx, sy, sz, stRotY, 0.85, 0.85, 0);
    } else if (st.pack_id === "human_physiology_cardio") {
      pushStationGeo(stDarkGeos, new THREE.CylinderGeometry(1.5, 1.65, 0.24, 18), sx, sy, sz, stRotY, 0, 0.12, 0);
      const kiosk = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.55, 0.65, 2.1, 14)),
        trackMat(new THREE.MeshStandardMaterial({ color: 0xdbe2e8, metalness: 0.45, roughness: 0.3 }))
      );
      kiosk.position.y = 1.2;
      kiosk.castShadow = true;
      stGroup.add(kiosk);
      pushStationGeo(stLedGeos, new THREE.BoxGeometry(0.9, 0.45, 0.1), sx, sy, sz, stRotY, 0, 1.55, 0.56);
      pushStationGeo(stSteelGeos, new THREE.CylinderGeometry(0.05, 0.05, 0.9, 8), sx, sy, sz, stRotY, 0, 2.65, 0);
      pushStationGeo(stDarkGeos, new THREE.SphereGeometry(0.22, 12, 10), sx, sy, sz, stRotY, 0, 3.15, 0);
    } else if (st.pack_id === "aerodynamics_thermo") {
      pushStationGeo(stDarkGeos, new THREE.BoxGeometry(3.8, 0.24, 2.4), sx, sy, sz, stRotY, 0, 0.12, 0);
      [-1.1, 1.1].forEach((px) => {
        pushStationGeo(stSteelGeos, new THREE.CylinderGeometry(0.1, 0.13, 2.35, 10), sx, sy, sz, stRotY, px, 1.3, 0);
      });
      const wingShape = new THREE.Shape();
      wingShape.moveTo(-0.85, 0.0);
      wingShape.quadraticCurveTo(-0.25, 0.22, 0.85, 0.04);
      wingShape.quadraticCurveTo(0.15, -0.08, -0.85, 0.0);
      const wingGeo = trackGeo(closedExtrusion(wingShape,3.1));
      wingGeo.center();
      wingGeo.rotateY(Math.PI / 2);
      const wing = new THREE.Mesh(
        wingGeo,
        trackMat(new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.72, roughness: 0.2 }))
      );
      wing.position.set(0, 2.55, 0);
      wing.rotation.x = -0.1;
      wing.castShadow = true;
      const nacelle = new THREE.Mesh(
        trackGeo(new THREE.CylinderGeometry(0.42, 0.48, 1.15, 16, 1, true)),
        trackMat(new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.72, roughness: 0.28, side: THREE.DoubleSide }))
      );
      nacelle.rotation.x = Math.PI / 2;
      nacelle.position.set(0, 1.45, 0.2);
      stGroup.add(wing, nacelle);
      pushStationGeo(stScreenGeos, new THREE.BoxGeometry(2.6, 0.07, 0.12), sx, sy, sz, stRotY, 0, 2.66, 0);
    } else {
      pushStationGeo(stConcreteGeos, new THREE.CylinderGeometry(0.65, 0.85, 0.55, 8), sx, sy, sz, stRotY, 0, 0.28, 0);
      pushStationGeo(stSteelGeos, new THREE.CylinderGeometry(0.1, 0.18, 6.2, 10), sx, sy, sz, stRotY, 0, 3.3, 0);
      pushStationGeo(stSteelGeos, new THREE.BoxGeometry(2.1, 0.1, 0.1), sx, sy, sz, stRotY, 0, 5.4, 0);

      anemometerRotor = new THREE.Group();
      anemometerRotor.position.set(0, 6.45, 0);
      const armGeos: THREE.BufferGeometry[] = [];
      const cupGeos: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 3; i++) {
        const ang = (i * Math.PI * 2) / 3;
        const arm = new THREE.BoxGeometry(0.85, 0.05, 0.05);
        arm.rotateY(-ang);
        arm.translate(Math.cos(ang) * 0.42, 0, Math.sin(ang) * 0.42);
        armGeos.push(normalizeForMerge(arm));
        arm.dispose();
        const cup = new THREE.SphereGeometry(0.15, 10, 8);
        cup.translate(Math.cos(ang) * 0.85, 0, Math.sin(ang) * 0.85);
        cupGeos.push(normalizeForMerge(cup));
        cup.dispose();
      }
      anemometerRotor.add(
        new THREE.Mesh(trackGeo(mergeGeometries(armGeos, false)), stSteelMat),
        new THREE.Mesh(trackGeo(mergeGeometries(cupGeos, false)), stAmberMat)
      );
      armGeos.forEach((g) => g.dispose());
      cupGeos.forEach((g) => g.dispose());
      stGroup.add(anemometerRotor);
    }
  });

  const emitStationBatch = (geos: THREE.BufferGeometry[], mat: THREE.Material, castShadow: boolean, receiveShadow = false) => {
    if (geos.length === 0) return;
    const merged = trackGeo(mergeGeometries(geos, false));
    geos.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    root.add(mesh);
  };
  emitStationBatch(stConcreteGeos, stConcreteMat, false, true);
  emitStationBatch(stSteelGeos, stSteelMat, true);
  emitStationBatch(stDarkGeos, stDarkMat, true, true);
  emitStationBatch(stAmberGeos, stAmberMat, true);
  emitStationBatch(stScreenGeos, stScreenMat, false);
  emitStationBatch(stLedGeos, stLedMat, false);

  let stationBeaconInstMesh: THREE.InstancedMesh | null = null;
  const beaconBaseColor = new THREE.Color(0x4fd1e0);
  const beaconSelColor = new THREE.Color(0xd48a28);
  if (stationBeacons.length > 0) {
    const ringGeo = trackGeo(new THREE.RingGeometry(3.4, 3.85, 24));
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = trackMat(
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.65 })
    );
    stationBeaconInstMesh = new THREE.InstancedMesh(ringGeo, ringMat, stationBeacons.length);
    stationBeacons.forEach((b) => {
      dummy.position.set(b.pos.x, b.groundY, b.pos.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      stationBeaconInstMesh!.setMatrixAt(b.idx, dummy.matrix);
      stationBeaconInstMesh!.setColorAt(b.idx, beaconBaseColor);
    });
    stationBeaconInstMesh.instanceMatrix.needsUpdate = true;
    if (stationBeaconInstMesh.instanceColor) stationBeaconInstMesh.instanceColor.needsUpdate = true;
    root.add(stationBeaconInstMesh);
    instancedMeshes.push(stationBeaconInstMesh);
  }

  // --- 11. Believable Live Street Activity (Embarcadero Traffic + Historic F-Market PCC Streetcars + Pedestrians!) ---
  interface LaneAgent {
    start: THREE.Vector2;
    end: THREE.Vector2;
    phase: number;
    speed: number;
    kind: "sedan" | "bus" | "van";
    color: number;
  }

  const carAgents: LaneAgent[] = [];
  const vehicleColors = [0xd8dde3, 0x2a394a, 0x8e2e2b, 0x3b444c, 0xc79a38, 0xe8e4da, 0x2c5c6e, 0x525a62];
  if (isSF) {
    // True OSM Embarcadero northbound & southbound lanes (passing right in front of Ferry Building!)
    for (let i = 0; i < 10; i++) {
      carAgents.push({
        start: new THREE.Vector2(-85, -138),
        end: new THREE.Vector2(148, 178),
        phase: i / 10,
        speed: 9.5 + (i % 3) * 1.4,
        kind: i % 5 === 0 ? "bus" : i % 3 === 0 ? "van" : "sedan",
        color: i % 5 === 0 ? 0xd9e1e6 : vehicleColors[i % vehicleColors.length],
      });
    }
    for (let i = 0; i < 10; i++) {
      carAgents.push({
        start: new THREE.Vector2(158, 168),
        end: new THREE.Vector2(-75, -148),
        phase: (i + 0.35) / 10,
        speed: 9.2 + (i % 3) * 1.3,
        kind: i % 6 === 0 ? "bus" : "sedan",
        color: i % 6 === 0 ? 0xd9e1e6 : vehicleColors[(i + 3) % vehicleColors.length],
      });
    }
  } else {
    const drivableRoads = (twin.roads_typed || [])
      .filter((r) =>
        ["primary", "secondary", "tertiary", "trunk", "residential", "unclassified"].includes(r.highway) &&
        r.points_m.length >= 2
      )
      .map((r) => {
        const pStart = r.points_m[0];
        const pEnd = r.points_m[r.points_m.length - 1];
        const len = Math.hypot(pEnd[0] - pStart[0], pEnd[1] - pStart[1]);
        return { pStart, pEnd, len };
      })
      .filter((s) => s.len >= 28)
      .sort((a, b) => b.len - a.len);

    if (drivableRoads.length > 0) {
      for (let i = 0; i < 12; i++) {
        const seg = drivableRoads[i % drivableRoads.length];
        const rev = i % 2 === 1;
        carAgents.push({
          start: new THREE.Vector2(rev ? seg.pEnd[0] : seg.pStart[0], rev ? seg.pEnd[1] : seg.pStart[1]),
          end: new THREE.Vector2(rev ? seg.pStart[0] : seg.pEnd[0], rev ? seg.pStart[1] : seg.pEnd[1]),
          phase: (i * 0.23) % 1,
          speed: 8.5 + (i % 3) * 1.4,
          kind: i % 5 === 0 ? "bus" : i % 3 === 0 ? "van" : "sedan",
          color: vehicleColors[i % vehicleColors.length],
        });
      }
    } else {
      for (let i = 0; i < 10; i++) {
        carAgents.push({
          start: new THREE.Vector2(-85, -24 + (i % 2) * 46),
          end: new THREE.Vector2(85, -24 + (i % 2) * 46),
          phase: i / 10,
          speed: 8.5,
          kind: "sedan",
          color: vehicleColors[i % vehicleColors.length],
        });
      }
    }
  }

  const carBodyParts: THREE.BufferGeometry[] = [];
  const pushCarPart = (
    raw: THREE.BufferGeometry,
    x: number,
    y: number,
    z: number,
    hex: number,
    rotZ = 0
  ) => {
    if (rotZ !== 0) raw.rotateZ(rotZ);
    raw.translate(x, y, z);
    pushColoredGeo(carBodyParts, raw, hex);
  };
  // Painted chassis + upper hood/trunk deck tinted per-instance by carBodies.setColorAt
  pushCarPart(new THREE.BoxGeometry(1.88, 0.56, 4.36), 0, 0.56, 0, 0xffffff);
  pushCarPart(new THREE.BoxGeometry(1.78, 0.24, 4.02), 0, 0.90, 0.04, 0xf2f2f2);
  // Charcoal bumpers & front grille (dark vertex colors stay deep charcoal under instanceColor multiply)
  pushCarPart(new THREE.BoxGeometry(1.92, 0.22, 0.22), 0, 0.34, 2.18, 0x22262b);
  pushCarPart(new THREE.BoxGeometry(1.92, 0.22, 0.22), 0, 0.34, -2.18, 0x22262b);
  pushCarPart(new THREE.BoxGeometry(1.16, 0.24, 0.10), 0, 0.58, 2.19, 0x1b1f24);
  // 4 Fitted Rubber Tires + Alloy Rims
  for (const wx of [-0.925, 0.925]) {
    for (const wz of [-1.35, 1.35]) {
      pushCarPart(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 10), wx, 0.34, wz, 0x1a1d21, Math.PI / 2);
      pushCarPart(new THREE.CylinderGeometry(0.18, 0.18, 0.26, 8), wx, 0.34, wz, 0xb8c2cc, Math.PI / 2);
    }
  }
  const carBodyGeo = trackGeo(mergeGeometries(carBodyParts, false));
  carBodyParts.forEach((g) => g.dispose());

  const carCabinParts: THREE.BufferGeometry[] = [];
  const pushCabinPart = (raw: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
    raw.translate(x, y, z);
    pushColoredGeo(carCabinParts, raw, hex);
  };
  pushCabinPart(new THREE.BoxGeometry(1.64, 0.50, 2.28), 0, 1.24, -0.18, 0x1c2a35);
  pushCabinPart(new THREE.BoxGeometry(1.56, 0.08, 2.02), 0, 1.52, -0.22, 0xd0d8e0);
  pushCabinPart(new THREE.BoxGeometry(1.66, 0.08, 2.32), 0, 1.00, -0.18, 0x252d36);
  const carCabinGeo = trackGeo(mergeGeometries(carCabinParts, false));
  carCabinParts.forEach((g) => g.dispose());

  const makeTwinLampGeo = (y: number, z: number): THREE.BufferGeometry => {
    const lamps: THREE.BufferGeometry[] = [];
    for (const lx of [-0.62, 0.62]) {
      const box = new THREE.BoxGeometry(0.38, 0.14, 0.12);
      box.translate(lx, y, z);
      lamps.push(normalizeForMerge(box));
      box.dispose();
    }
    const merged = trackGeo(mergeGeometries(lamps, false));
    lamps.forEach((g) => g.dispose());
    return merged;
  };
  const headGeo = makeTwinLampGeo(0.66, 2.21);
  const tailGeo = makeTwinLampGeo(0.68, -2.21);

  const carBodies = new THREE.InstancedMesh(
    carBodyGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.45, vertexColors: true })),
    carAgents.length
  );
  const carCabins = new THREE.InstancedMesh(
    carCabinGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.16, metalness: 0.68, vertexColors: true })),
    carAgents.length
  );
  const headLightMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xfff8e6, emissive: 0xfff0c0, emissiveIntensity: 0.5 })
  );
  const tailLightMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xff3b30, emissive: 0xff2820, emissiveIntensity: 0.6 })
  );
  nightEmissiveMats.push({ mat: headLightMat, base: 0.45, nightPeak: 3.5 });
  nightEmissiveMats.push({ mat: tailLightMat, base: 0.5, nightPeak: 3.0 });

  const carHeads = new THREE.InstancedMesh(headGeo, headLightMat, carAgents.length);
  const carTails = new THREE.InstancedMesh(tailGeo, tailLightMat, carAgents.length);
  carAgents.forEach((a, i) => carBodies.setColorAt(i, new THREE.Color(a.color)));
  if (carBodies.instanceColor) carBodies.instanceColor.needsUpdate = true;
  carBodies.castShadow = false;
  root.add(carBodies, carCabins, carHeads, carTails);
  instancedMeshes.push(carBodies, carCabins, carHeads, carTails);

  const carLiveState = carAgents.map((a) => ({
    u: a.phase,
    x: THREE.MathUtils.lerp(a.start.x, a.end.x, a.phase),
    z: THREE.MathUtils.lerp(a.start.y, a.end.y, a.phase),
    heading: Math.atan2(a.end.x - a.start.x, a.end.y - a.start.y),
    speedMult: 1.0,
  }));
  let evHornCooldown = 0;

  // Historic San Francisco F-Market & Wharves Vintage PCC Streetcars (4 InstancedMesh draw calls total!)
  const tramSpecs: Array<{ phase: number; dir: 1 | -1 }> = [];
  let tramLowersInst: THREE.InstancedMesh | null = null;
  let tramUppersInst: THREE.InstancedMesh | null = null;
  let tramWindowsInst: THREE.InstancedMesh | null = null;
  let tramLightsInst: THREE.InstancedMesh | null = null;
  if (isSF) {
    const tramLiveries: Array<[number, number]> = [
      [0x2b6b4f, 0xf2ead5], // Classic Muni Green & Cream
      [0xc75b17, 0xf5ebd2], // Classic Milan/SF Orange & Cream
      [0xb5342a, 0xf4ede0], // Classic Pacific Electric Red & Cream
    ];
    const tLowParts: THREE.BufferGeometry[] = [];
    const pushTramLowPart = (
      raw: THREE.BufferGeometry,
      x: number,
      y: number,
      z: number,
      hex: number,
      rotZ = 0
    ) => {
      if (rotZ !== 0) raw.rotateZ(rotZ);
      raw.translate(x, y, z);
      pushColoredGeo(tLowParts, raw, hex);
    };
    pushTramLowPart(new THREE.BoxGeometry(2.58, 1.38, 13.4), 0, 1.18, 0, 0xffffff);
    pushTramLowPart(new THREE.BoxGeometry(2.62, 0.24, 0.32), 0, 0.56, 6.76, 0x252b31);
    pushTramLowPart(new THREE.BoxGeometry(2.62, 0.24, 0.32), 0, 0.56, -6.76, 0x252b31);
    pushTramLowPart(new THREE.BoxGeometry(2.22, 0.36, 11.4), 0, 0.34, 0, 0x1f242a);
    for (const wz of [-4.45, -3.15, 3.15, 4.45]) {
      pushTramLowPart(new THREE.CylinderGeometry(0.32, 0.32, 2.38, 10), 0, 0.32, wz, 0x2c333b, Math.PI / 2);
    }
    const tLowGeo = trackGeo(mergeGeometries(tLowParts, false));
    tLowParts.forEach((g) => g.dispose());

    const tUpParts: THREE.BufferGeometry[] = [];
    const pushTramUpPart = (
      raw: THREE.BufferGeometry,
      x: number,
      y: number,
      z: number,
      hex: number,
      rotX = 0
    ) => {
      if (rotX !== 0) raw.rotateX(rotX);
      raw.translate(x, y, z);
      pushColoredGeo(tUpParts, raw, hex);
    };
    pushTramUpPart(new THREE.BoxGeometry(2.48, 0.96, 12.6), 0, 2.38, 0, 0xffffff);
    pushTramUpPart(new THREE.BoxGeometry(2.26, 0.22, 12.1), 0, 2.94, 0, 0xe6e0d4);
    pushTramUpPart(new THREE.BoxGeometry(1.05, 0.24, 4.6), 0, 3.16, -0.4, 0x636a70);
    pushTramUpPart(new THREE.CylinderGeometry(0.032, 0.042, 4.2, 6), 0, 3.85, -2.55, 0x8c6d42, -0.42);
    const tUpGeo = trackGeo(mergeGeometries(tUpParts, false));
    tUpParts.forEach((g) => g.dispose());

    const tWinGeo = trackGeo(new THREE.BoxGeometry(2.56, 0.78, 11.4));
    tWinGeo.translate(0, 2.22, 0);
    const tCycGeo = trackGeo(new THREE.CircleGeometry(0.28, 12));
    tCycGeo.translate(0, 1.35, 6.84);

    tramLowersInst = new THREE.InstancedMesh(
      tLowGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.34, metalness: 0.32, vertexColors: true })),
      tramLiveries.length
    );
    tramUppersInst = new THREE.InstancedMesh(
      tUpGeo,
      trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.38, vertexColors: true })),
      tramLiveries.length
    );
    tramWindowsInst = new THREE.InstancedMesh(
      tWinGeo,
      trackMat(
        new THREE.MeshStandardMaterial({
          color: 0x263440,
          emissive: 0xffd796,
          emissiveIntensity: 0.25,
          roughness: 0.16,
          metalness: 0.55,
        })
      ),
      tramLiveries.length
    );
    tramLightsInst = new THREE.InstancedMesh(tCycGeo, headLightMat, tramLiveries.length);
    tramLiveries.forEach(([bodyCol, roofCol], idx) => {
      tramLowersInst!.setColorAt(idx, new THREE.Color(bodyCol));
      tramUppersInst!.setColorAt(idx, new THREE.Color(roofCol));
      tramSpecs.push({ phase: idx / 3, dir: idx % 2 === 0 ? 1 : -1 });
    });
    if (tramLowersInst.instanceColor) tramLowersInst.instanceColor.needsUpdate = true;
    if (tramUppersInst.instanceColor) tramUppersInst.instanceColor.needsUpdate = true;
    tramLowersInst.frustumCulled = false;
    tramUppersInst.frustumCulled = false;
    tramWindowsInst.frustumCulled = false;
    tramLightsInst.frustumCulled = false;
    root.add(tramLowersInst, tramUppersInst, tramWindowsInst, tramLightsInst);
    instancedMeshes.push(tramLowersInst, tramUppersInst, tramWindowsInst, tramLightsInst);
  }

  // Animated Walking Pedestrians strolling along Herb Caen Way promenade & Harry Bridges Plaza!
  interface PedAgent {
    p0: THREE.Vector2;
    p1: THREE.Vector2;
    phase: number;
    speed: number;
    dir: 1 | -1;
    coatColor: number;
  }
  const pedAgents: PedAgent[] = [];
  const pedPalette = [0x2b4156, 0x7c3b2f, 0x3b5946, 0x4b4a52, 0xc28a3a, 0x2a2f36, 0x627382, 0x8f6b4f];
  const roadSegmentsForPeds = !isSF
    ? (twin.roads_typed || [])
        .filter((r) => r.points_m.length >= 2)
        .map((r) => {
          const pA = r.points_m[0];
          const pB = r.points_m[r.points_m.length - 1];
          const dx = pB[0] - pA[0];
          const dz = pB[1] - pA[1];
          const len = Math.hypot(dx, dz);
          return { pA, pB, dx, dz, len, widthM: r.width_m || 7.0 };
        })
        .filter((s) => s.len >= 20)
        .sort((a, b) => b.len - a.len)
    : [];

  for (let i = 0; i < 34; i++) {
    let p0: THREE.Vector2;
    let p1: THREE.Vector2;
    if (isSF) {
      if (i < 16) {
        // Ferry Building waterfront promenade (Herb Caen Way)
        const latOff = ((i % 4) - 1.5) * 3.2;
        p0 = new THREE.Vector2(20 + latOff * -0.807, -30 + latOff * 0.591);
        p1 = new THREE.Vector2(106 + latOff * -0.807, 86 + latOff * 0.591);
      } else if (i < 26) {
        // Crossing Harry Bridges Plaza & Embarcadero crosswalk toward Ferry Building arches
        const sideOff = ((i % 5) - 2) * 3.8;
        p0 = new THREE.Vector2(-34 + sideOff * 0.591, 46 + sideOff * 0.807);
        p1 = new THREE.Vector2(38 + sideOff * 0.591, -6 + sideOff * 0.807);
      } else {
        // South Ferry Plaza near Microgrid & Overlook
        const sideOff = ((i % 4) - 1.5) * 3.0;
        p0 = new THREE.Vector2(45 + sideOff, 15);
        p1 = new THREE.Vector2(115 + sideOff, 86);
      }
    } else if (roadSegmentsForPeds.length > 0) {
      const seg = roadSegmentsForPeds[i % roadSegmentsForPeds.length];
      const side = i % 2 === 0 ? 1 : -1;
      const offsetDist = Math.min(4.8, seg.widthM * 0.45 + 0.9);
      const nx = (-seg.dz / seg.len) * side * offsetDist;
      const nz = (seg.dx / seg.len) * side * offsetDist;
      p0 = new THREE.Vector2(seg.pA[0] + nx, seg.pA[1] + nz);
      p1 = new THREE.Vector2(seg.pB[0] + nx, seg.pB[1] + nz);
    } else {
      p0 = new THREE.Vector2(-40 + (i % 6) * 14, -20);
      p1 = new THREE.Vector2(-40 + (i % 6) * 14, 30);
    }
    pedAgents.push({
      p0,
      p1,
      phase: (i * 0.137) % 1,
      speed: 1.25 + (i % 4) * 0.18,
      dir: i % 2 === 0 ? 1 : -1,
      coatColor: pedPalette[i % pedPalette.length],
    });
  }

  // Add 6 walking marketplace pedestrians inside the enterable SF Ferry Building Grand Nave!
  if (isSF) {
    const interiorPaths: Array<[[number, number], [number, number], number]> = [
      [[-42, -19], [42, -19], 1.28],
      [[40, -12], [-38, -12], 1.35],
      [[-26, -24], [30, -24], 1.18],
      [[0, 15], [0, -45], 1.42],
      [[-9.5, 16], [-9.5, -28], 1.30],
      [[18, -15], [-24, -17], 1.22],
    ];
    interiorPaths.forEach(([l0, l1, spd], idx) => {
      const [w0x, w0z] = ferryLocalToWorld(l0[0], l0[1]);
      const [w1x, w1z] = ferryLocalToWorld(l1[0], l1[1]);
      pedAgents.push({
        p0: new THREE.Vector2(w0x, w0z),
        p1: new THREE.Vector2(w1x, w1z),
        phase: (idx * 0.19) % 1,
        speed: spd,
        dir: idx % 2 === 0 ? 1 : -1,
        coatColor: pedPalette[(idx + 2) % pedPalette.length],
      });
    });
  }

  const pedTorsoParts: THREE.BufferGeometry[] = [];
  const pushPedTorsoPart = (raw: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
    raw.translate(x, y, z);
    pushColoredGeo(pedTorsoParts, raw, hex);
  };
  pushPedTorsoPart(new THREE.CylinderGeometry(0.185, 0.145, 0.64, 8), 0, 1.15, 0, 0xffffff);
  pushPedTorsoPart(new THREE.BoxGeometry(0.42, 0.13, 0.20), 0, 1.40, 0, 0xf2f2f2);
  pushPedTorsoPart(new THREE.CylinderGeometry(0.155, 0.155, 0.07, 8), 0, 0.84, 0, 0x282b30);
  pushPedTorsoPart(new THREE.CylinderGeometry(0.085, 0.10, 0.08, 7), 0, 1.47, 0.02, 0xdedbd4);
  const pedTorsoGeo = trackGeo(mergeGeometries(pedTorsoParts, false));
  pedTorsoParts.forEach((g) => g.dispose());

  const pedHeadParts: THREE.BufferGeometry[] = [];
  {
    const neck = new THREE.CylinderGeometry(0.055, 0.065, 0.11, 7);
    neck.translate(0, 1.52, 0);
    pushColoredGeo(pedHeadParts, neck, 0xf2f2f2);

    const cranium = new THREE.SphereGeometry(0.125, 10, 8);
    cranium.scale(0.92, 1.06, 0.96);
    cranium.translate(0, 1.66, 0);
    pushColoredGeo(pedHeadParts, cranium, 0xffffff);

    const hair = new THREE.SphereGeometry(0.132, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.56);
    hair.scale(0.95, 1.02, 1.0);
    hair.translate(0, 1.68, -0.015);
    pushColoredGeo(pedHeadParts, hair, 0x26211e);
  }
  const pedHeadGeo = trackGeo(mergeGeometries(pedHeadParts, false));
  pedHeadParts.forEach((g) => g.dispose());

  // Pivot leg cleanly at the HIP (local y=0) hanging downward to -0.78m (trouser + shoe + sole trim)
  const pedLegParts: THREE.BufferGeometry[] = [];
  const pushPedLegPart = (raw: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
    raw.translate(x, y, z);
    pushColoredGeo(pedLegParts, raw, hex);
  };
  pushPedLegPart(new THREE.CylinderGeometry(0.070, 0.052, 0.69, 6), 0, -0.345, 0, 0xffffff);
  pushPedLegPart(new THREE.BoxGeometry(0.10, 0.085, 0.22), 0, -0.735, 0.045, 0x26282c);
  pushPedLegPart(new THREE.BoxGeometry(0.104, 0.025, 0.225), 0, -0.77, 0.045, 0xd4d6d8);
  const pedLegGeo = trackGeo(mergeGeometries(pedLegParts, false));
  pedLegParts.forEach((g) => g.dispose());

  // Pivot arm cleanly at shoulder (local y=0) hanging downward to -0.56m (sleeve + hand)
  const pedArmParts: THREE.BufferGeometry[] = [];
  const pushPedArmPart = (raw: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
    raw.translate(x, y, z);
    pushColoredGeo(pedArmParts, raw, hex);
  };
  pushPedArmPart(new THREE.CylinderGeometry(0.056, 0.044, 0.46, 6), 0, -0.23, 0, 0xffffff);
  pushPedArmPart(new THREE.SphereGeometry(0.042, 6, 6), 0, -0.50, 0.01, 0xd8b498);
  const pedArmGeo = trackGeo(mergeGeometries(pedArmParts, false));
  pedArmParts.forEach((g) => g.dispose());

  const pedTorsos = new THREE.InstancedMesh(
    pedTorsoGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, vertexColors: true })),
    pedAgents.length
  );
  const pedHeads = new THREE.InstancedMesh(
    pedHeadGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.65, vertexColors: true })),
    pedAgents.length
  );
  const pedLegsL = new THREE.InstancedMesh(
    pedLegGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, vertexColors: true })),
    pedAgents.length
  );
  const pedLegsR = new THREE.InstancedMesh(
    pedLegGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, vertexColors: true })),
    pedAgents.length
  );
  const pedArmsL = new THREE.InstancedMesh(
    pedArmGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, vertexColors: true })),
    pedAgents.length
  );
  const pedArmsR = new THREE.InstancedMesh(
    pedArmGeo,
    trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, vertexColors: true })),
    pedAgents.length
  );
  const skinPalette = [0xf1c7a6, 0xd8a37c, 0xb67a52, 0x8d5736, 0xe8b994, 0x6c4229];
  const trouserPalette = [0x242b35, 0x323b48, 0x453d34, 0x1e2228, 0x3b4856];
  pedAgents.forEach((p, i) => {
    const coat = new THREE.Color(p.coatColor);
    const skin = new THREE.Color(skinPalette[i % skinPalette.length]);
    const trouser = new THREE.Color(trouserPalette[i % trouserPalette.length]);
    pedTorsos.setColorAt(i, coat);
    pedHeads.setColorAt(i, skin);
    pedLegsL.setColorAt(i, trouser);
    pedLegsR.setColorAt(i, trouser);
    pedArmsL.setColorAt(i, coat);
    pedArmsR.setColorAt(i, coat);
  });
  [pedTorsos, pedHeads, pedLegsL, pedLegsR, pedArmsL, pedArmsR].forEach((im) => {
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  });
  pedTorsos.castShadow = false;
  root.add(pedTorsos, pedHeads, pedLegsL, pedLegsR, pedArmsL, pedArmsR);
  instancedMeshes.push(pedTorsos, pedHeads, pedLegsL, pedLegsR, pedArmsL, pedArmsR);

  // 1-Draw-Call Instanced Soft Contact Shadows for All Moving Vehicles, Pedestrians & Player EV
  const evShadowSlotIdx = carAgents.length + pedAgents.length;
  const contactShadowCount = evShadowSlotIdx + 1;
  const contactShadowGeo = trackGeo(new THREE.PlaneGeometry(1, 1));
  contactShadowGeo.rotateX(-Math.PI / 2);
  const contactShadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: getCachedContactShadowTexture(),
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    })
  );
  const contactShadowMesh = new THREE.InstancedMesh(contactShadowGeo, contactShadowMat, contactShadowCount);
  contactShadowMesh.frustumCulled = false;
  root.add(contactShadowMesh);
  instancedMeshes.push(contactShadowMesh);
  const setEvContactShadow = (x: number, y: number, z: number, heading: number) => {
    dummy.position.set(x, y + 0.045, z);
    dummy.rotation.set(0, heading, 0);
    dummy.scale.set(2.35, 1, 5.1);
    dummy.updateMatrix();
    contactShadowMesh.setMatrixAt(evShadowSlotIdx, dummy.matrix);
    contactShadowMesh.instanceMatrix.needsUpdate = true;
  };

  // --- 12. Camera-Following Weather Volume (Crisp Angled 3D Rain Streaks + Soft Snow/Dust/Fog Particles) ---
  const WEATHER_COUNT = 520;
  const rainLineGeo = trackGeo(new THREE.BufferGeometry());
  const rainArr = new Float32Array(WEATHER_COUNT * 6);
  for (let i = 0; i < WEATHER_COUNT; i++) {
    const rx = (Math.random() - 0.5) * 42;
    const ry = Math.random() * 22;
    const rz = (Math.random() - 0.5) * 42;
    rainArr[i * 6] = rx;
    rainArr[i * 6 + 1] = ry;
    rainArr[i * 6 + 2] = rz;
    rainArr[i * 6 + 3] = rx + 0.14;
    rainArr[i * 6 + 4] = ry - 1.15;
    rainArr[i * 6 + 5] = rz + 0.05;
  }
  rainLineGeo.setAttribute("position", new THREE.BufferAttribute(rainArr, 3));
  const rainLines = new THREE.LineSegments(
    rainLineGeo,
    trackMat(new THREE.LineBasicMaterial({ color: 0xc8e8ff, transparent: true, opacity: 0.44, depthWrite: false }))
  );
  rainLines.frustumCulled = false;
  rainLines.visible = false;
  rainLines.userData.excludeFromGlb = true;
  root.add(rainLines);

  const wGeo = trackGeo(new THREE.BufferGeometry());
  const wArr = new Float32Array(WEATHER_COUNT * 3);
  for (let i = 0; i < WEATHER_COUNT; i++) {
    wArr[i * 3] = (Math.random() - 0.5) * 44;
    wArr[i * 3 + 1] = Math.random() * 22;
    wArr[i * 3 + 2] = (Math.random() - 0.5) * 44;
  }
  wGeo.setAttribute("position", new THREE.BufferAttribute(wArr, 3));
  const wMat = trackMat(
    new THREE.PointsMaterial({
      color: 0xf4fbff,
      size: 0.14,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    })
  );
  const weatherCloud = new THREE.Points(wGeo, wMat);
  weatherCloud.frustumCulled = false;
  weatherCloud.userData.excludeFromGlb = true;
  root.add(weatherCloud);

  // --- 13. Curated Continuous Eye-Level Walkthrough Spline ---
  const routeWps: WalkWaypoint[] =
    twin.walk_route && twin.walk_route.length >= 2
      ? twin.walk_route
      : [
          { id: "wp0", label: "District Start", pos_m: [-22, 38], look_m: [51, -16], note: "Entry" },
          { id: "wp1", label: "Center Plaza", pos_m: [16, 12], look_m: [51, -16], note: "Plaza" },
        ];
  const outdoorRouteWps = routeWps.filter((wp) => !wp.id.endsWith("_interior"));
  const splineWps = outdoorRouteWps.length >= 2 ? outdoorRouteWps : routeWps;

  // --- 13B. Physics-Coupled Drivable Fastback EV (Matched to EVVehiclePack 1840kg / 280kW / Cd=0.22 / 75kWh) ---
  const evInitPos = isSF
    ? { x: 16.0, z: 6.0, heading: 0.635 }
    : isLondon
    ? { x: londonPavCenter[0] - 11.5, z: londonPavCenter[1], heading: 1.57 }
    : isTokyo
    ? { x: -14.0, z: 20.0, heading: 0.55 }
    : isLagos
    ? { x: -32.0, z: 24.0, heading: 1.2 }
    : { x: 0.0, z: 12.0, heading: 0.0 };

  const playerEvGroup = new THREE.Group();
  let evWheelSpinAngle = 0;
  let updateEvWheels: (steerRad: number, spinRad: number) => void = () => {};
  const evBrakeMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0xff2d20, emissive: 0xff2216, emissiveIntensity: 0.9, roughness: 0.2 })
  );
  const evHeadlight = new THREE.SpotLight(0xfff4dd, 0.0, 62, Math.PI / 5.5, 0.45, 1.3);
  const evHeadTarget = new THREE.Object3D();
  {
    const evProfile = new THREE.Shape();
    evProfile.moveTo(-2.15, 0.22);
    evProfile.lineTo(-2.22, 0.68);
    evProfile.quadraticCurveTo(-1.35, 1.28, -0.15, 1.34);
    evProfile.quadraticCurveTo(0.85, 1.32, 1.35, 0.86);
    evProfile.quadraticCurveTo(2.12, 0.78, 2.24, 0.48);
    evProfile.lineTo(2.15, 0.22);
    evProfile.closePath();

    const evBodyGeo = trackGeo(
      new THREE.ExtrudeGeometry(evProfile, {
        depth: 1.66,
        bevelEnabled: true,
        bevelSegments: 3,
        steps: 1,
        bevelSize: 0.1,
        bevelThickness: 0.1,
      })
    );
    evBodyGeo.center();
    evBodyGeo.rotateY(-Math.PI / 2); // Nose maps cleanly onto local +Z!
    const evBodyMesh = new THREE.Mesh(
      evBodyGeo,
      trackMat(
        new THREE.MeshPhysicalMaterial({
          color: 0xdbe5f0,
          roughness: 0.14,
          metalness: 0.65,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
        })
      )
    );
    evBodyMesh.position.y = 0.76;
    evBodyMesh.castShadow = false;
    playerEvGroup.add(evBodyMesh);

    const canopyGlass = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(1.52, 0.42, 2.2)),
      trackMat(new THREE.MeshPhysicalMaterial({ color: 0x15232e, roughness: 0.08, metalness: 0.4, clearcoat: 1.0 }))
    );
    canopyGlass.position.set(0, 1.15, -0.2);
    playerEvGroup.add(canopyGlass);

    const headStrip = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(1.48, 0.1, 0.08)),
      trackMat(new THREE.MeshStandardMaterial({ color: 0xe6fbff, emissive: 0x4fd1e0, emissiveIntensity: 1.4 }))
    );
    headStrip.position.set(0, 0.62, 2.37);
    const tailStrip = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(1.56, 0.1, 0.08)), evBrakeMat);
    tailStrip.position.set(0, 0.78, -2.37);
    playerEvGroup.add(headStrip, tailStrip);

    const tireMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x1b1e23, roughness: 0.75 }));
    const rimMat = trackMat(new THREE.MeshStandardMaterial({ color: 0xb6bec6, metalness: 0.85, roughness: 0.22 }));
    const tireGeo = trackGeo(new THREE.CylinderGeometry(0.34, 0.34, 0.24, 16));
    tireGeo.rotateZ(Math.PI / 2);
    const rimGeo = new THREE.CylinderGeometry(0.21, 0.21, 0.25, 12);
    rimGeo.rotateZ(Math.PI / 2);
    const spokeGeo = new THREE.BoxGeometry(0.26, 0.06, 0.38);
    const wheelTrimGeo = trackGeo(mergeGeometries([normalizeForMerge(rimGeo), normalizeForMerge(spokeGeo)], false));
    rimGeo.dispose();
    spokeGeo.dispose();

    const evTiresInst = new THREE.InstancedMesh(tireGeo, tireMat, 4);
    const evTrimsInst = new THREE.InstancedMesh(wheelTrimGeo, rimMat, 4);
    const evWheelCoords: Array<[number, number, number, boolean]> = [
      [0.92, 0.34, 1.38, true],
      [-0.92, 0.34, 1.38, true],
      [0.92, 0.34, -1.38, false],
      [-0.92, 0.34, -1.38, false],
    ];
    updateEvWheels = (steerRad: number, spinRad: number) => {
      dummy.rotation.order = "YXZ";
      dummy.scale.setScalar(1);
      for (let wi = 0; wi < 4; wi++) {
        const [wx, wy, wz, isFront] = evWheelCoords[wi];
        dummy.position.set(wx, wy, wz);
        dummy.rotation.set(spinRad, isFront ? steerRad : 0, 0);
        dummy.updateMatrix();
        evTiresInst.setMatrixAt(wi, dummy.matrix);
        evTrimsInst.setMatrixAt(wi, dummy.matrix);
      }
      evTiresInst.instanceMatrix.needsUpdate = true;
      evTrimsInst.instanceMatrix.needsUpdate = true;
    };
    updateEvWheels(0, 0);
    playerEvGroup.add(evTiresInst, evTrimsInst);
    instancedMeshes.push(evTiresInst, evTrimsInst);
    evHeadlight.position.set(0, 0.68, 2.35);
    evHeadTarget.position.set(0, 0.22, 22.0);
    evHeadlight.target = evHeadTarget;
    playerEvGroup.add(evHeadlight, evHeadTarget);

    const initEvY = sampleTerrainY(evInitPos.x, evInitPos.z);
    playerEvGroup.position.set(evInitPos.x, initEvY + 0.08, evInitPos.z);
    playerEvGroup.rotation.y = evInitPos.heading;
    setEvContactShadow(evInitPos.x, initEvY, evInitPos.z, evInitPos.heading);
    root.add(playerEvGroup);
  }

  let evX = evInitPos.x;
  let evZ = evInitPos.z;
  let evHeading = evInitPos.heading;
  let evSpeedMs = 0;
  let evSteerRad = 0;
  let evSocPct = 82.0;
  let evTripKm = 0.0;
  let evPowerKw = 0.0;
  let evGradePct = 0.0;
  let evRegenActive = false;
  let evTotalKwhUsed = 0.0;
  let evDriveAudioActive = false;
  let evHeadlightRequested = false;
  const evCamDesired = new THREE.Vector3();
  const evLookDesired = new THREE.Vector3();

  const posCurve = new THREE.CatmullRomCurve3(
    splineWps.map((wp) => new THREE.Vector3(wp.pos_m[0], sampleTerrainY(wp.pos_m[0], wp.pos_m[1]) + 1.77, wp.pos_m[1]))
  );
  const lookCurve = new THREE.CatmullRomCurve3(
    splineWps.map((wp) => new THREE.Vector3(wp.look_m[0], sampleTerrainY(wp.look_m[0], wp.look_m[1]) + (isSF && wp.id === "wp_ferry_arch" ? 26.0 : wp.id === "wp_plaza_start" ? 16.0 : 4.2), wp.look_m[1]))
  );

  // --- 14. Spatial 3D HRTF Audio Engine ---
  const soundscape = new DistrictSoundscape();
  const tmpForward = new THREE.Vector3();
  const closestTramPos = new THREE.Vector3(24, 1.5, 6);
  const bessWorldPos = new THREE.Vector3(
    twin.inspectable_stations?.[0]?.pos_m[0] ?? 60,
    1.8,
    twin.inspectable_stations?.[0]?.pos_m[1] ?? 26
  );
  const bayWorldPos = new THREE.Vector3(145, 1.5, 18);
  const trafficWorldPos = new THREE.Vector3(20, 1.2, 8);
  const clockTowerWorldPos = new THREE.Vector3(50.8, 42, -16.2);

  // Sky / Fog working colors
  const cZenithDay = new THREE.Color(0x2867a8);
  const cZenithDusk = new THREE.Color(0x2d3561);
  const cZenithNight = new THREE.Color(0x060b18);
  const cZenithOvercast = new THREE.Color(0x637380);

  const cHorizonDay = new THREE.Color(0xb8d4e6);
  const cHorizonDusk = new THREE.Color(0xe6955a);
  const cHorizonNight = new THREE.Color(0x141f35);
  const cHorizonFog = new THREE.Color(0xc5d2d8);
  const cHorizonRain = new THREE.Color(0x6c7c88);
  const cHorizonDust = new THREE.Color(0xcfa87a);

  const tmpZ = new THREE.Color();
  const tmpH = new THREE.Color();
  const cWaterDay = new THREE.Color(0x1b5c78);
  const cWaterDusk = new THREE.Color(0x2c4760);
  const cWaterRain = new THREE.Color(0x1e3f52);
  const cWaterNight = new THREE.Color(0x0d2130);
  const tmpWaterCol = new THREE.Color();
  const carPosWork = new THREE.Vector3();
  const pedPosWork = new THREE.Vector3();
  const allBuildings = twin.buildings || [];

  const isInOpenArchway = (lx: number): boolean =>
    Math.abs(lx + 9.5) < 2.65 || Math.abs(lx) < 2.65 || Math.abs(lx - 9.5) < 2.65;

  const isWalkBlocked = (wx: number, wz: number): boolean => {
    if (isSF) {
      const distBay = (wx - 86.0) * 0.807 + (wz + 24.0) * -0.591;
      if (distBay > 21.0) return true;

      const [lx, lz] = worldToFerryLocal(wx, wz);
      if (lx >= -100.0 && lx <= 103.5 && lz >= -44.2 && lz <= 13.6) {
        if (lx < -55.2 && lz < 4.7) return true;
        if (lx > 55.2 && lz < 4.7) return true;
        if (lz >= 1.6 && lz <= 4.7 && (lx < -20.2 || lx > 22.1)) return true;
        if (lz >= 3.5 && lz <= 13.2 && ((lx >= -21.3 && lx <= -18.3) || (lx >= 20.2 && lx <= 23.2))) return true;
        if (lz >= 10.1 && lz <= 13.1 && !isInOpenArchway(lx)) return true;
        if (lz >= -43.8 && lz <= -41.0 && !isInOpenArchway(lx)) return true;
        if (Math.abs(lz + 36.5) < 1.6 || Math.abs(lz - 0.2) < 1.6) {
          for (const slx of [-46, -34, -22, 22, 34, 46]) {
            if (Math.abs(lx - slx) < 3.5) return true;
          }
        }
      }
    }
    if (isTokyo && wx >= 6.4 && wx <= 25.6 && wz >= 0.4 && wz <= 15.6) {
      if (Math.abs(wz - 1.1) < 0.65 || Math.abs(wz - 14.9) < 0.65) return true;
      if ((Math.abs(wx - 7.1) < 0.65 || Math.abs(wx - 24.9) < 0.65) && Math.abs(wz - 8.0) > 3.1) return true;
    }
    if (isLagos && wx >= -22.5 && wx <= -5.5 && wz >= 9.5 && wz <= 22.5) {
      if (Math.abs(wz - 10.15) < 0.65 || Math.abs(wz - 21.85) < 0.65) return true;
      if ((Math.abs(wx + 21.85) < 0.65 || Math.abs(wx + 6.15) < 0.65) && Math.abs(wz - 16.0) > 2.9) return true;
    }
    if (isLondon) {
      const [pcx, pcz] = londonPavCenter;
      if (wx >= pcx - 8.5 && wx <= pcx + 8.5 && wz >= pcz - 6.5 && wz <= pcz + 6.5) {
        if (Math.abs(wz - (pcz - 5.85)) < 0.65 || Math.abs(wz - (pcz + 5.85)) < 0.65) return true;
        if ((Math.abs(wx - (pcx - 7.85)) < 0.65 || Math.abs(wx - (pcx + 7.85)) < 0.65) && Math.abs(wz - pcz) > 2.9) return true;
      }
    }
    if (isSydney) {
      const [pcx, pcz] = sydneyPavCenter;
      if (wx >= pcx - 8.5 && wx <= pcx + 8.5 && wz >= pcz - 6.5 && wz <= pcz + 6.5) {
        if (Math.abs(wz - (pcz - 5.85)) < 0.65 || Math.abs(wz - (pcz + 5.85)) < 0.65) return true;
        if ((Math.abs(wx - (pcx - 7.85)) < 0.65 || Math.abs(wx - (pcx + 7.85)) < 0.65) && Math.abs(wz - pcz) > 2.9) return true;
      }
    }
    if (isSaoPaulo) {
      const [pcx, pcz] = spPavCenter;
      if (wx >= pcx - 8.5 && wx <= pcx + 8.5 && wz >= pcz - 6.5 && wz <= pcz + 6.5) {
        if (Math.abs(wz - (pcz - 5.85)) < 0.65 || Math.abs(wz - (pcz + 5.85)) < 0.65) return true;
        if ((Math.abs(wx - (pcx - 7.85)) < 0.65 || Math.abs(wx - (pcx + 7.85)) < 0.65) && Math.abs(wz - pcz) > 2.9) return true;
      }
    }
    for (const fp of collisionFootprints) {
      if (
        wx >= fp.minX - 0.8 &&
        wx <= fp.maxX + 0.8 &&
        wz >= fp.minZ - 0.8 &&
        wz <= fp.maxZ + 0.8
      ) {
        if (pointInPolygon2D(wx, wz, fp.poly)) {
          return true;
        }
      }
    }
    return false;
  };

  // Smart Open-Road EV Spawn across any curated or live OSM city (avoids walls/pavilions and ensures >= 20m forward road clearance)
  if (!isSF) {
    const roadCandidates = (twin.roads_typed || [])
      .filter(
        (r) =>
          ["primary", "secondary", "tertiary", "trunk", "residential", "unclassified", "service"].includes(r.highway) &&
          r.points_m.length >= 2
      )
      .flatMap((r) => {
        const segs: Array<{ x0: number; z0: number; x1: number; z1: number; len: number; distOrigin: number }> = [];
        for (let i = 0; i < r.points_m.length - 1; i++) {
          const [x0, z0] = r.points_m[i];
          const [x1, z1] = r.points_m[i + 1];
          const len = Math.hypot(x1 - x0, z1 - z0);
          if (len >= 22) {
            const mx = (x0 + x1) * 0.5;
            const mz = (z0 + z1) * 0.5;
            segs.push({ x0, z0, x1, z1, len, distOrigin: Math.hypot(mx, mz) });
          }
        }
        return segs;
      })
      .sort((a, b) => a.distOrigin - b.distOrigin);

    let placedOpenRoad = false;
    for (const seg of roadCandidates) {
      for (const u of [0.5, 0.25, 0.75]) {
        const sx = THREE.MathUtils.lerp(seg.x0, seg.x1, u);
        const sz = THREE.MathUtils.lerp(seg.z0, seg.z1, u);
        if (isWalkBlocked(sx, sz)) continue;
        const hFwd = Math.atan2(seg.x1 - seg.x0, seg.z1 - seg.z0);
        const hRev = Math.atan2(seg.x0 - seg.x1, seg.z0 - seg.z1);
        for (const h of [hFwd, hRev]) {
          let clear = true;
          for (const d of [4, 8, 12, 16, 20]) {
            if (isWalkBlocked(sx + Math.sin(h) * d, sz + Math.cos(h) * d)) {
              clear = false;
              break;
            }
          }
          if (clear) {
            evX = sx;
            evZ = sz;
            evHeading = h;
            const spawnY = sampleTerrainY(evX, evZ);
            playerEvGroup.position.set(evX, spawnY + 0.08, evZ);
            playerEvGroup.rotation.y = evHeading;
            setEvContactShadow(evX, spawnY, evZ, evHeading);
            placedOpenRoad = true;
            break;
          }
        }
        if (placedOpenRoad) break;
      }
      if (placedOpenRoad) break;
    }
  }

  let activeBuildingInterior: {
    building: BuildingFootprint;
    level: BuildingInteriorLevel;
    cx: number;
    cz: number;
    floorY: number;
    halfW: number;
    halfD: number;
    label: string;
    group: THREE.Group;
    geos: THREE.BufferGeometry[];
    mats: THREE.Material[];
    equipClickables: Array<{ mesh: THREE.Object3D; kind: "pv" | "fea" | "hvac" | "elevator" }>;
    fanRotor: THREE.Group | null;
  } | null = null;

  const disposeActiveBuildingInterior = () => {
    if (!activeBuildingInterior) return;
    activeBuildingInterior.group.removeFromParent();
    activeBuildingInterior.geos.forEach((g) => g.dispose());
    activeBuildingInterior.mats.forEach((m) => m.dispose());
    activeBuildingInterior = null;
  };

  const findNearestStreetPoint = (cx: number, cz: number): [number, number] => {
    let bestDistSq = Infinity;
    let bestX = 0;
    let bestZ = 0;
    let found = false;
    for (const rd of twin.roads_typed || []) {
      const pts = rd.points_m || [];
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const vx = x1 - x0;
        const vz = z1 - z0;
        const lenSq = vx * vx + vz * vz;
        const t =
          lenSq > 1e-4 ? THREE.MathUtils.clamp(((cx - x0) * vx + (cz - z0) * vz) / lenSq, 0, 1) : 0;
        const rx = x0 + vx * t;
        const rz = z0 + vz * t;
        const d2 = (rx - cx) * (rx - cx) + (rz - cz) * (rz - cz);
        if (d2 >= 9.0 && d2 < bestDistSq) {
          bestDistSq = d2;
          bestX = rx;
          bestZ = rz;
          found = true;
        }
      }
    }
    return found && bestDistSq <= 75 * 75 ? [bestX, bestZ] : [0, 0];
  };

  const enterBuildingInteriorFn = (
    b: BuildingFootprint,
    level: BuildingInteriorLevel = "ground"
  ): { pos: THREE.Vector3; look: THREE.Vector3; label: string; level: BuildingInteriorLevel } | null => {
    disposeActiveBuildingInterior();
    const cx = b.center_m[0];
    const cz = b.center_m[1];
    const isGround = level === "ground";
    const baseTerrainY = sampleTerrainY(cx, cz);
    const roofClearance =
      b.roof_shape === "mansard"
        ? 5.0
        : b.roof_shape === "gabled" || b.roof_shape === "hipped" || b.roof_shape === "pyramidal"
        ? 3.7
        : b.footprint_m2 > 140
        ? 2.6
        : 0.4;
    const floorY = isGround
      ? baseTerrainY + 0.16
      : baseTerrainY + Math.max(3.5, b.height_m) + roofClearance;
    const minInscribed = computeInscribedHalfExtent(b.polygon_m || [], cx, cz, b.footprint_m2);
    const spanSky = THREE.MathUtils.clamp(Math.sqrt(Math.max(60, b.footprint_m2)) * 0.55, 8.8, 16.0);
    const halfW = isGround ? THREE.MathUtils.clamp(minInscribed * 0.90, 3.2, 8.2) : spanSky * 0.5;
    const halfD = isGround ? THREE.MathUtils.clamp(minInscribed * 0.84, 2.8, 6.6) : Math.max(4.0, spanSky * 0.42);
    const span = halfW * 2;
    const roomH = isGround ? 4.4 : 4.2;

    const grp = new THREE.Group();
    grp.position.set(cx, floorY, cz);
    root.add(grp);

    const geos: THREE.BufferGeometry[] = [];
    const mats: THREE.Material[] = [];
    const addMesh = (g: THREE.BufferGeometry, m: THREE.Material, px: number, py: number, pz: number, rotX = 0) => {
      geos.push(g);
      mats.push(m);
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(px, py, pz);
      if (rotX !== 0) mesh.rotation.x = rotX;
      mesh.receiveShadow = true;
      grp.add(mesh);
      return mesh;
    };

    const interiorPbr = getCachedInteriorPbrSuite(anisotropy);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: interiorPbr.terrazzoMap,
      roughnessMap: interiorPbr.terrazzoRoughnessMap,
      roughness: 1.0,
      metalness: 0.08,
    });
    const ceilingMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: interiorPbr.ceilingOakMap,
      roughness: 0.56,
      metalness: 0.12,
    });
    const mullionMat = new THREE.MeshStandardMaterial({ color: 0x2d3742, roughness: 0.3, metalness: 0.78 });
    const curtainGlassMat = new THREE.MeshPhysicalMaterial({
      color: 0xa4d7e6,
      transparent: true,
      opacity: isGround ? 0.13 : 0.18,
      roughness: 0.08,
      metalness: 0.15,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const scadaDisplayMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: interiorPbr.scadaScreenMap,
      emissive: 0xffffff,
      emissiveMap: interiorPbr.scadaScreenEmissiveMap,
      emissiveIntensity: 0.95,
      roughness: 0.18,
    });
    const ceilingLedMat = new THREE.MeshStandardMaterial({
      color: 0xfff3dc,
      emissive: 0xffe4b8,
      emissiveIntensity: 1.6,
      roughness: 0.25,
    });
    mats.push(floorMat, ceilingMat, mullionMat, curtainGlassMat, scadaDisplayMat, ceilingLedMat);

    // Panoramic veined marble terrazzo floor + acoustic slatted oak ceiling
    addMesh(new THREE.BoxGeometry(span, 0.22, halfD * 2), floorMat, 0, -0.11, 0);
    addMesh(new THREE.BoxGeometry(span + 0.3, 0.24, halfD * 2 + 0.3), ceilingMat, 0, roomH + 0.12, 0);

    // Merged structural mullions + linear ceiling LED pendant fixtures (2 draw calls total)
    const structGeos: THREE.BufferGeometry[] = [];
    [
      [-halfW + 0.18, -halfD + 0.18],
      [halfW - 0.18, -halfD + 0.18],
      [-halfW + 0.18, halfD - 0.18],
      [halfW - 0.18, halfD - 0.18],
      [0, -halfD + 0.18],
      [0, halfD - 0.18],
    ].forEach(([mx, mz]) => {
      const col = new THREE.BoxGeometry(0.28, roomH, 0.28);
      col.translate(mx, roomH * 0.5, mz);
      structGeos.push(normalizeForMerge(col));
      col.dispose();
    });
    const deskW = Math.min(3.4, halfW * 0.62);
    const deskX = -halfW * 0.28;
    const deskZ = halfD * 0.12;
    [-deskW * 0.38, deskW * 0.38].forEach((tx) => {
      const ped = new THREE.BoxGeometry(0.2, 0.72, 0.88);
      ped.translate(deskX + tx, 0.36, deskZ);
      structGeos.push(normalizeForMerge(ped));
      ped.dispose();
    });
    const mergedStructGeo = mergeGeometries(structGeos, false);
    structGeos.forEach((g) => g.dispose());
    geos.push(mergedStructGeo);
    const structMesh = new THREE.Mesh(mergedStructGeo, mullionMat);
    grp.add(structMesh);

    const pendantGeos: THREE.BufferGeometry[] = [];
    [-halfD * 0.36, halfD * 0.36].forEach((pz) => {
      const bar = new THREE.BoxGeometry(span * 0.54, 0.08, 0.14);
      bar.translate(-0.3, roomH - 0.18, pz);
      pendantGeos.push(normalizeForMerge(bar));
      bar.dispose();
    });
    const mergedPendantGeo = mergeGeometries(pendantGeos, false);
    pendantGeos.forEach((g) => g.dispose());
    geos.push(mergedPendantGeo);
    grp.add(new THREE.Mesh(mergedPendantGeo, ceilingLedMat));

    // Architectural walnut reception / engineering console desk
    addMesh(
      new THREE.BoxGeometry(deskW, 0.08, Math.min(1.28, halfD * 0.34)),
      new THREE.MeshStandardMaterial({ color: 0x5c3e28, roughness: 0.44, metalness: 0.06 }),
      deskX,
      0.76,
      deskZ
    );

    // 1-DC Inhabited Architectural Interior Decor (Reception Monitor, Lounge Armchairs + Rug, Potted Ficus Trees & Transom Frame)
    {
      const lobbyDecorGeos: THREE.BufferGeometry[] = [];
      const pushLobbyPart = (
        raw: THREE.BufferGeometry,
        x: number,
        y: number,
        z: number,
        hex: number,
        rotY = 0
      ) => {
        if (rotY !== 0) raw.rotateY(rotY);
        raw.translate(x, y, z);
        pushColoredGeo(lobbyDecorGeos, raw, hex);
      };

      // Desk reception monitor + aluminum stand
      pushLobbyPart(new THREE.BoxGeometry(0.24, 0.03, 0.18), deskX, 0.815, deskZ, 0x8e99a4);
      pushLobbyPart(new THREE.BoxGeometry(0.06, 0.16, 0.05), deskX, 0.90, deskZ - 0.04, 0x7c8792);
      pushLobbyPart(new THREE.BoxGeometry(0.66, 0.38, 0.04), deskX, 1.06, deskZ - 0.02, 0x1e242b);
      pushLobbyPart(new THREE.BoxGeometry(0.60, 0.32, 0.015), deskX, 1.06, deskZ + 0.005, 0x5db7cc);

      // Lounge seating group positioned cleanly in central-right glazed waiting bay
      const equipEstX = Math.max(1.25, halfW - 1.35);
      const loungeX = Math.min(Math.max(1.2, equipEstX - 4.4), halfW * 0.26);
      const loungeZ = Math.min(halfD - 1.35, Math.max(deskZ + 2.0, halfD * 0.64));
      if (halfW >= 4.2 && halfD >= 4.0 && loungeZ + 0.95 < halfD) {
        pushLobbyPart(new THREE.BoxGeometry(2.6, 0.02, 1.75), loungeX, 0.01, loungeZ, 0x363d45);
        pushLobbyPart(new THREE.BoxGeometry(0.95, 0.05, 0.54), loungeX, 0.38, loungeZ, 0x5c3e28);
        pushLobbyPart(new THREE.BoxGeometry(0.05, 0.36, 0.48), loungeX - 0.40, 0.18, loungeZ, 0x252d34);
        pushLobbyPart(new THREE.BoxGeometry(0.05, 0.36, 0.48), loungeX + 0.40, 0.18, loungeZ, 0x252d34);

        for (const side of [-1, 1]) {
          const cxArm = loungeX + side * 0.95;
          pushLobbyPart(new THREE.BoxGeometry(0.62, 0.18, 0.68), cxArm, 0.32, loungeZ, 0x9e6b43);
          pushLobbyPart(new THREE.BoxGeometry(0.16, 0.52, 0.68), cxArm + side * 0.23, 0.58, loungeZ, 0x8c5e3a);
          pushLobbyPart(new THREE.BoxGeometry(0.58, 0.24, 0.10), cxArm, 0.46, loungeZ - 0.30, 0x8c5e3a);
          pushLobbyPart(new THREE.BoxGeometry(0.58, 0.24, 0.10), cxArm, 0.46, loungeZ + 0.30, 0x8c5e3a);
          for (const lx of [-0.24, 0.24]) {
            for (const lz of [-0.26, 0.26]) {
              pushLobbyPart(new THREE.BoxGeometry(0.05, 0.24, 0.05), cxArm + lx, 0.12, loungeZ + lz, 0x262e34);
            }
          }
        }
      }

      // Ceramic-potted indoor ficus trees flanking opposite corners near curtain-wall glazing
      if (halfW >= 3.4) {
        const treePlacements: Array<[number, number]> = [
          [-halfW + 0.78, -halfD + 0.82],
          [Math.min(equipEstX - 2.0, halfW * 0.56), halfD - 0.86],
        ];
        for (const [treeX, treeZ] of treePlacements) {
          pushLobbyPart(new THREE.CylinderGeometry(0.32, 0.24, 0.56, 8), treeX, 0.28, treeZ, 0xd5d0c7);
          pushLobbyPart(new THREE.CylinderGeometry(0.28, 0.28, 0.04, 8), treeX, 0.57, treeZ, 0x3a2d22);
          pushLobbyPart(new THREE.CylinderGeometry(0.055, 0.075, 1.05, 6), treeX, 1.05, treeZ, 0x5a4332);
          pushLobbyPart(new THREE.IcosahedronGeometry(0.42, 1), treeX, 1.72, treeZ, 0x3b6938);
          pushLobbyPart(new THREE.IcosahedronGeometry(0.30, 1), treeX + 0.16, 1.56, treeZ + 0.12, 0x4c7c44);
          pushLobbyPart(new THREE.IcosahedronGeometry(0.28, 1), treeX - 0.14, 1.88, treeZ - 0.10, 0x2f582d);
        }
      }

      // Slim bronze-steel ground-level entrance transom & doorway mullions framing street glazing
      if (isGround) {
        const portalSpan = Math.min(span * 0.44, 3.6);
        const portalHalf = portalSpan * 0.5;
        for (const wz of [-halfD + 0.05, halfD - 0.05]) {
          pushLobbyPart(new THREE.BoxGeometry(portalSpan, 0.10, 0.12), 0, 2.68, wz, 0x3a322c);
          pushLobbyPart(new THREE.BoxGeometry(0.10, 2.68, 0.12), -portalHalf, 1.34, wz, 0x3a322c);
          pushLobbyPart(new THREE.BoxGeometry(0.10, 2.68, 0.12), portalHalf, 1.34, wz, 0x3a322c);
        }
      }

      if (lobbyDecorGeos.length > 0) {
        const mergedDecorGeo = mergeGeometries(lobbyDecorGeos, false);
        lobbyDecorGeos.forEach((g) => g.dispose());
        const decorMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.62,
          metalness: 0.12,
          vertexColors: true,
        });
        addMesh(mergedDecorGeo, decorMat, 0, 0, 0);
      }
    }

    const wallNSGeo = new THREE.BoxGeometry(span, roomH, 0.08);
    const wallEWGeo = new THREE.BoxGeometry(0.08, roomH, halfD * 2);
    geos.push(wallNSGeo, wallEWGeo);
    [-halfD, halfD].forEach((wz) => {
      const w = new THREE.Mesh(wallNSGeo, curtainGlassMat);
      w.position.set(0, roomH * 0.5, wz);
      grp.add(w);
    });
    [-halfW, halfW].forEach((wx) => {
      const w = new THREE.Mesh(wallEWGeo, curtainGlassMat);
      w.position.set(wx, roomH * 0.5, 0);
      grp.add(w);
    });

    // MEP, Structural FEA & Express Elevator Core (directly raycast-interactive inside both 1F Lobby & Sky-Lobby!)
    const equipClickables: Array<{ mesh: THREE.Object3D; kind: "pv" | "fea" | "hvac" | "elevator" }> = [];
    const equipX = Math.max(1.25, halfW - 1.35);
    const equipZSpan = Math.max(1.05, halfD * 0.52);

    // Brushed-Titanium Express Elevator Core on -Z core wall
    const elevX = -halfW * 0.32;
    const elevZ = -halfD + 0.36;
    const elevHousingMesh = addMesh(
      new THREE.BoxGeometry(Math.min(1.75, halfW * 0.52), roomH - 0.16, 0.46),
      new THREE.MeshStandardMaterial({ color: 0x26313d, metalness: 0.72, roughness: 0.32 }),
      elevX,
      (roomH - 0.16) * 0.5,
      elevZ
    );
    const elevDoorMesh = addMesh(
      new THREE.BoxGeometry(Math.min(1.28, halfW * 0.38), 2.36, 0.10),
      new THREE.MeshStandardMaterial({ color: 0x9fb0be, metalness: 0.88, roughness: 0.22 }),
      elevX,
      1.18,
      elevZ + 0.24
    );
    const elevIndicatorMesh = addMesh(
      new THREE.BoxGeometry(Math.min(0.95, halfW * 0.28), 0.24, 0.06),
      new THREE.MeshStandardMaterial({
        color: 0x4fd1e0,
        emissive: 0x4fd1e0,
        emissiveIntensity: 1.5,
        roughness: 0.2,
      }),
      elevX,
      2.62,
      elevZ + 0.26
    );
    equipClickables.push(
      { mesh: elevHousingMesh, kind: "elevator" },
      { mesh: elevDoorMesh, kind: "elevator" },
      { mesh: elevIndicatorMesh, kind: "elevator" }
    );

    const steelColMesh = addMesh(
      new THREE.BoxGeometry(0.44, roomH, 0.44),
      new THREE.MeshStandardMaterial({ color: 0x73818d, metalness: 0.8, roughness: 0.26 }),
      equipX,
      roomH * 0.5,
      -equipZSpan
    );
    const strainMonMesh = addMesh(
      new THREE.BoxGeometry(0.10, 0.58, 1.05),
      scadaDisplayMat,
      equipX - 0.26,
      1.7,
      -equipZSpan
    );
    equipClickables.push({ mesh: steelColMesh, kind: "fea" }, { mesh: strainMonMesh, kind: "fea" });

    // Building LFP Microgrid Cabinet + merged LED rack bars + Amber PCS inverter
    const bessCabMesh = addMesh(
      new THREE.BoxGeometry(0.95, 2.0, Math.min(1.85, halfD * 0.54)),
      new THREE.MeshStandardMaterial({ color: 0x1e2936, metalness: 0.65, roughness: 0.34 }),
      equipX,
      1.0,
      0.0
    );
    equipClickables.push({ mesh: bessCabMesh, kind: "pv" });
    const barGeos: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const barG = new THREE.BoxGeometry(0.06, 0.58, 0.12);
      barG.translate(equipX - 0.50, 1.1, -0.54 + i * 0.36);
      barGeos.push(normalizeForMerge(barG));
      barG.dispose();
    }
    const mergedBars = mergeGeometries(barGeos, false);
    barGeos.forEach((g) => g.dispose());
    const barMesh = addMesh(
      mergedBars,
      new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 1.3 }),
      0,
      0,
      0
    );
    equipClickables.push({ mesh: barMesh, kind: "pv" });

    const pcsInvMesh = addMesh(
      new THREE.BoxGeometry(0.84, 1.5, 0.84),
      new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.65, roughness: 0.28 }),
      equipX,
      0.75,
      equipZSpan
    );
    const invScreenMesh = addMesh(
      new THREE.BoxGeometry(0.08, 0.44, 0.68),
      scadaDisplayMat,
      equipX - 0.44,
      1.16,
      equipZSpan
    );
    equipClickables.push({ mesh: pcsInvMesh, kind: "pv" }, { mesh: invScreenMesh, kind: "pv" });

    // Brushed-aluminum HVAC Chiller / AHU unit + live spinning intake turbine fan rotor
    const chillerX = Math.max(0.25, equipX - 1.28);
    const chillerZ = -equipZSpan * 0.82;
    const chillerMesh = addMesh(
      new THREE.BoxGeometry(0.92, 1.7, 0.96),
      new THREE.MeshStandardMaterial({ color: 0xc2cbd2, metalness: 0.72, roughness: 0.28 }),
      chillerX,
      0.85,
      chillerZ
    );
    const grilleMesh = addMesh(
      new THREE.BoxGeometry(0.09, 0.52, 0.62),
      new THREE.MeshStandardMaterial({ color: 0x1c2126, roughness: 0.75 }),
      chillerX - 0.48,
      1.15,
      chillerZ
    );
    const fanRotor = new THREE.Group();
    fanRotor.position.set(chillerX - 0.54, 1.15, chillerZ);
    const bladeGeos: THREE.BufferGeometry[] = [];
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x4fd1e0, metalness: 0.68, roughness: 0.26 });
    mats.push(bladeMat);
    for (let bi = 0; bi < 4; bi++) {
      const bl = new THREE.BoxGeometry(0.03, 0.42, 0.08);
      bl.rotateX((bi * Math.PI) / 4);
      bladeGeos.push(normalizeForMerge(bl));
      bl.dispose();
    }
    const mergedFanGeo = mergeGeometries(bladeGeos, false);
    bladeGeos.forEach((g) => g.dispose());
    geos.push(mergedFanGeo);
    const fanMesh = new THREE.Mesh(mergedFanGeo, bladeMat);
    fanRotor.add(fanMesh);
    grp.add(fanRotor);
    equipClickables.push(
      { mesh: chillerMesh, kind: "hvac" },
      { mesh: grilleMesh, kind: "hvac" },
      { mesh: fanMesh, kind: "hvac" }
    );

    const interiorLight = new THREE.PointLight(0xffe9c8, isGround ? 18.0 : 16.0, 26, 1.4);
    interiorLight.position.set(0, roomH - 0.45, 0);
    grp.add(interiorLight);

    const label = isGround
      ? `${b.name || "OSM Building"} · 1F Ground Lobby (Street Level)`
      : `${b.name || "OSM Building"} · Sky-Lobby & MEP Floor (${b.height_m.toFixed(0)} m)`;
    activeBuildingInterior = {
      building: b,
      level,
      cx,
      cz,
      floorY,
      halfW,
      halfD,
      label,
      group: grp,
      geos,
      mats,
      equipClickables,
      fanRotor,
    };

    if (isGround) {
      const [sx, sz] = findNearestStreetPoint(cx, cz);
      const dx = sx - cx;
      const dz = sz - cz;
      const len = Math.hypot(dx, dz) || 1;
      const outX = dx / len;
      const outZ = dz / len;
      const minInX = cx - halfW + 0.9;
      const maxInX = Math.max(minInX + 0.4, cx + halfW - Math.min(2.7, halfW * 0.56));
      const minInZ = cz - halfD + 0.9;
      const maxInZ = Math.max(minInZ + 0.4, cz + halfD - 0.9);
      const spawnX = THREE.MathUtils.clamp(cx - outX * Math.min(halfW * 0.48, 2.5), minInX, maxInX);
      const spawnZ = THREE.MathUtils.clamp(cz - outZ * Math.min(halfD * 0.48, 2.2), minInZ, maxInZ);
      return {
        pos: new THREE.Vector3(spawnX, floorY + 1.77, spawnZ),
        look: new THREE.Vector3(cx + outX * 26.0, floorY + 2.0, cz + outZ * 26.0),
        label,
        level,
      };
    }

    return {
      pos: new THREE.Vector3(cx - halfW + Math.min(1.9, halfW * 0.38), floorY + 1.77, cz + halfD * 0.35),
      look: new THREE.Vector3(cx + halfW * 0.35, floorY + 1.75, cz - halfD * 0.2),
      label,
      level,
    };
  };

  const getNearestEnterableBuildingFn = (
    pos: THREE.Vector3,
    maxEdgeDist = 8.5
  ): BuildingFootprint | null => {
    if (activeBuildingInterior || isInsideBuilding(pos)) return null;
    let best: BuildingFootprint | null = null;
    let bestDist = maxEdgeDist;
    for (const b of allBuildings) {
      if (b.archetype === "ferry_tower" || b.archetype === "ferry_nave" || b.footprint_m2 < 35) continue;
      const edgeDist =
        b.polygon_m && b.polygon_m.length >= 3
          ? minDistanceToPolygonEdges2D(pos.x, pos.z, b.polygon_m)
          : Math.max(
              0,
              Math.hypot(pos.x - b.center_m[0], pos.z - b.center_m[1]) - Math.sqrt(b.footprint_m2) * 0.5
            );
      if (edgeDist <= bestDist) {
        bestDist = edgeDist;
        best = b;
      }
    }
    return best;
  };

  const getBuildingDoorPoseFn = (
    b: BuildingFootprint
  ): { pos: THREE.Vector3; look: THREE.Vector3 } | null => {
    const cx = b.center_m[0];
    const cz = b.center_m[1];
    const [sx, sz] = findNearestStreetPoint(cx, cz);
    const dx = sx - cx;
    const dz = sz - cz;
    const len = Math.hypot(dx, dz) || 1;
    const outX = dx / len;
    const outZ = dz / len;
    const baseAng = Math.atan2(dz, dx);
    const poly = b.polygon_m || [];

    if (poly.length >= 3) {
      const facadeAnchor = computeBuildingFacadeDoorAnchor(poly, b.center_m, [sx, sz]);
      if (facadeAnchor) {
        const candX = facadeAnchor.x + facadeAnchor.nx * 4.4;
        const candZ = facadeAnchor.z + facadeAnchor.nz * 4.4;
        const candEdgeDist = minDistanceToPolygonEdges2D(candX, candZ, poly);
        if (!isWalkBlocked(candX, candZ) && candEdgeDist <= 6.8) {
          const candY = sampleTerrainY(candX, candZ);
          const portalY = sampleTerrainY(facadeAnchor.x, facadeAnchor.z);
          return {
            pos: new THREE.Vector3(candX, candY + 1.77, candZ),
            look: new THREE.Vector3(facadeAnchor.x, portalY + 2.0, facadeAnchor.z),
          };
        }
      }
    }

    let doorX: number | null = null;
    let doorZ: number | null = null;
    let fallbackClearX: number | null = null;
    let fallbackClearZ: number | null = null;
    for (let r = 2.0; r <= 75.0; r += 1.5) {
      const px = cx + outX * r;
      const pz = cz + outZ * r;
      if (!isWalkBlocked(px, pz)) {
        const edgeDist =
          poly.length >= 3
            ? minDistanceToPolygonEdges2D(px, pz, poly)
            : Math.max(0, r - Math.sqrt(b.footprint_m2) * 0.5);
        if (fallbackClearX === null && edgeDist <= 6.8) {
          fallbackClearX = px;
          fallbackClearZ = pz;
        }
        const clearWall = !isWalkBlocked(px - outX * 2.2, pz - outZ * 2.2);
        const clearBehind = !isWalkBlocked(px + outX * 1.4, pz + outZ * 1.4);
        if (edgeDist >= 2.2 && edgeDist <= 6.8 && clearWall && clearBehind) {
          doorX = px;
          doorZ = pz;
          break;
        }
      }
    }
    if (doorX === null && fallbackClearX !== null && fallbackClearZ !== null) {
      doorX = fallbackClearX;
      doorZ = fallbackClearZ;
    }
    if (doorX === null || doorZ === null) {
      const fallbackRadius = Math.max(4.5, Math.sqrt(Math.max(48, b.footprint_m2)) * 0.56);
      for (let k = 0; k < 12; k++) {
        const ang = baseAng + (k * Math.PI * 2) / 12;
        const px = cx + Math.cos(ang) * fallbackRadius;
        const pz = cz + Math.sin(ang) * fallbackRadius;
        if (!isWalkBlocked(px, pz)) {
          doorX = px;
          doorZ = pz;
          break;
        }
      }
    }
    if (doorX === null || doorZ === null) return null;
    const ty = sampleTerrainY(doorX, doorZ);
    const lookY = Math.max(ty + 2.4, sampleTerrainY(cx, cz) + Math.min(8.5, Math.max(3.6, b.height_m * 0.24)));
    return {
      pos: new THREE.Vector3(doorX, ty + 1.77, doorZ),
      look: new THREE.Vector3(cx, lookY, cz),
    };
  };

  const exitBuildingInteriorFn = (): { pos: THREE.Vector3; look: THREE.Vector3 } | null => {
    if (!activeBuildingInterior) return null;
    const { building, cx, cz, halfW, halfD } = activeBuildingInterior;
    disposeActiveBuildingInterior();
    const doorPose = getBuildingDoorPoseFn(building);
    if (doorPose) {
      return {
        pos: doorPose.pos,
        look: new THREE.Vector3(cx, Math.max(doorPose.pos.y, sampleTerrainY(cx, cz) + 8.0), cz),
      };
    }
    const [sx, sz] = findNearestStreetPoint(cx, cz);
    const baseAng = Math.atan2(sz - cz, sx - cx);
    const radius = Math.max(halfW, halfD) + 5.0;
    let streetX = routeWps[0]?.pos_m[0] ?? cx;
    let streetZ = routeWps[0]?.pos_m[1] ?? cz;
    for (let k = 0; k < 12; k++) {
      const ang = baseAng + (k * Math.PI * 2) / 12;
      const px = cx + Math.cos(ang) * radius;
      const pz = cz + Math.sin(ang) * radius;
      if (!isWalkBlocked(px, pz)) {
        streetX = px;
        streetZ = pz;
        break;
      }
    }
    const sy = sampleTerrainY(streetX, streetZ) + 1.77;
    return {
      pos: new THREE.Vector3(streetX, sy, streetZ),
      look: new THREE.Vector3(cx, Math.max(sy, sampleTerrainY(cx, cz) + 8.0), cz),
    };
  };

  const isInsideBuilding = (pos: THREE.Vector3): string | null => {
    if (activeBuildingInterior) {
      const { cx, cz, floorY, halfW, halfD, label } = activeBuildingInterior;
      if (
        pos.x > cx - halfW &&
        pos.x < cx + halfW &&
        pos.z > cz - halfD &&
        pos.z < cz + halfD &&
        pos.y >= floorY - 0.5 &&
        pos.y <= floorY + 5.5
      ) {
        return label;
      }
    }
    if (isSF && pos.y < 19.5) {
      const [lx, lz] = worldToFerryLocal(pos.x, pos.z);
      if (lx > -55.5 && lx < 55.5 && lz > -42.2 && lz < 11.6) {
        return "San Francisco Ferry Building \u00b7 Grand Nave";
      }
    }
    if (isTokyo && pos.x > 7.2 && pos.x < 24.8 && pos.z > 1.2 && pos.z < 14.8 && pos.y < sampleTerrainY(16, 8) + 8.0) {
      return "Shibuya Station Concourse Pavilion";
    }
    if (isLagos && pos.x > -21.8 && pos.x < -6.2 && pos.z > 10.2 && pos.z < 21.8 && pos.y < sampleTerrainY(-14, 16) + 7.5) {
      return "Victoria Island Microgrid Control Pavilion";
    }
    if (isLondon) {
      const [pcx, pcz] = londonPavCenter;
      if (pos.x > pcx - 7.8 && pos.x < pcx + 7.8 && pos.z > pcz - 5.8 && pos.z < pcz + 5.8 && pos.y < sampleTerrainY(pcx, pcz) + 7.5) {
        return "Thames Riverfront Urban Science Pavilion";
      }
    }
    if (isSydney) {
      const [pcx, pcz] = sydneyPavCenter;
      if (pos.x > pcx - 7.8 && pos.x < pcx + 7.8 && pos.z > pcz - 5.8 && pos.z < pcz + 5.8 && pos.y < sampleTerrainY(pcx, pcz) + 7.5) {
        return "Circular Quay Harbour Science Pavilion";
      }
    }
    if (isSaoPaulo) {
      const [pcx, pcz] = spPavCenter;
      if (pos.x > pcx - 7.8 && pos.x < pcx + 7.8 && pos.z > pcz - 5.8 && pos.z < pcz + 5.8 && pos.y < sampleTerrainY(pcx, pcz) + 7.5) {
        return "Paulista Engineering Pavilion";
      }
    }
    return null;
  };

  const resolveWalkFn = (x: number, z: number, prevX: number, prevZ: number): [number, number] => {
    if (activeBuildingInterior) {
      const { cx, cz, halfW, halfD } = activeBuildingInterior;
      const minX = cx - halfW + 0.75;
      const maxX = Math.max(minX + 0.4, cx + halfW - Math.min(2.6, halfW * 0.55));
      const minZ = cz - halfD + 0.75;
      const maxZ = Math.max(minZ + 0.4, cz + halfD - 0.75);
      return [
        THREE.MathUtils.clamp(x, minX, maxX),
        THREE.MathUtils.clamp(z, minZ, maxZ),
      ];
    }
    const clampedX = THREE.MathUtils.clamp(x, -260, 175);
    const clampedZ = THREE.MathUtils.clamp(z, -200, 260);
    if (!isWalkBlocked(clampedX, clampedZ)) return [clampedX, clampedZ];
    if (!isWalkBlocked(clampedX, prevZ)) return [clampedX, prevZ];
    if (!isWalkBlocked(prevX, clampedZ)) return [prevX, clampedZ];
    return [prevX, prevZ];
  };

  // Shared Streetscape Furniture Builders (1-DC Merged Batch in SF + Universal 1-DC Batch across All Global Cities)
  {
    const isNearStation = (wx: number, wz: number): boolean =>
      (twin.inspectable_stations || []).some(
        (st) => Math.hypot(wx - st.pos_m[0], wz - st.pos_m[1]) < 4.5
      );
    const pushPlacedToBucket = (
      bucket: THREE.BufferGeometry[],
      raw: THREE.BufferGeometry,
      lx: number,
      ly: number,
      lz: number,
      wx: number,
      wy: number,
      wz: number,
      rotY: number,
      hex: number
    ) => {
      raw.translate(lx, ly, lz);
      if (rotY !== 0) raw.rotateY(rotY);
      raw.translate(wx, wy, wz);
      pushColoredGeo(bucket, raw, hex);
    };
    const addStreetBenchParts = (
      bucket: THREE.BufferGeometry[],
      bx: number,
      by: number,
      bz: number,
      rotY: number
    ) => {
      for (const legX of [-0.76, 0.76]) {
        pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.08, 0.44, 0.52), legX, 0.22, 0, bx, by, bz, rotY, 0x262e34);
      }
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(1.9, 0.08, 0.52), 0, 0.46, 0, bx, by, bz, rotY, 0x9c6b42);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(1.9, 0.42, 0.07), 0, 0.74, -0.22, bx, by, bz, rotY, 0x8c5e38);
    };
    const addPlanterBoxParts = (
      bucket: THREE.BufferGeometry[],
      px: number,
      py: number,
      pz: number,
      rotY: number
    ) => {
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(2.2, 0.68, 1.15), 0, 0.34, 0, px, py, pz, rotY, 0xb5b0a5);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(2.0, 0.06, 0.96), 0, 0.69, 0, px, py, pz, rotY, 0x3d3025);
      pushPlacedToBucket(bucket, new THREE.IcosahedronGeometry(0.46, 1), -0.55, 1.02, 0, px, py, pz, rotY, 0x3b6636);
      pushPlacedToBucket(bucket, new THREE.IcosahedronGeometry(0.46, 1), 0, 1.12, 0.04, px, py, pz, rotY, 0x4a7841);
      pushPlacedToBucket(bucket, new THREE.IcosahedronGeometry(0.46, 1), 0.55, 1.0, -0.02, px, py, pz, rotY, 0x2f562c);
    };
    const addTrafficSignalParts = (
      bucket: THREE.BufferGeometry[],
      px: number,
      py: number,
      pz: number,
      rotY: number
    ) => {
      pushPlacedToBucket(bucket, new THREE.CylinderGeometry(0.10, 0.13, 4.8, 8), 0, 2.40, 0, px, py, pz, rotY, 0x262d34);
      const arm = new THREE.CylinderGeometry(0.065, 0.085, 3.2, 7);
      arm.rotateZ(-Math.PI / 2);
      pushPlacedToBucket(bucket, arm, 1.6, 4.65, 0, px, py, pz, rotY, 0x2d353d);
      for (const armX of [1.75, 2.85]) {
        pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.32, 0.86, 0.24), armX, 4.30, 0, px, py, pz, rotY, 0x161a1e);
        pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.18, 0.18, 0.27), armX, 4.54, 0, px, py, pz, rotY, 0xe63939);
        pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.18, 0.18, 0.27), armX, 4.30, 0, px, py, pz, rotY, 0xebb328);
        pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.18, 0.18, 0.27), armX, 4.06, 0, px, py, pz, rotY, 0x2fd16b);
      }
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.28, 0.34, 0.28), 0, 2.40, 0, px, py, pz, rotY, 0x1b2229);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.18, 0.14, 0.30), 0, 2.40, 0, px, py, pz, rotY, 0xebb328);
    };
    const addBuildingEntranceCanopyParts = (
      bucket: THREE.BufferGeometry[],
      cx: number,
      cy: number,
      cz: number,
      rotY: number
    ) => {
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(3.2, 3.15, 0.14), 0, 1.575, 0.05, cx, cy, cz, rotY, 0x1b2229);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(2.76, 2.74, 0.06), 0, 1.46, 0.15, cx, cy, cz, rotY, 0xdfba7a);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.08, 2.76, 0.08), 0, 1.46, 0.19, cx, cy, cz, rotY, 0x1f2730);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(2.84, 0.08, 0.08), 0, 2.24, 0.19, cx, cy, cz, rotY, 0x1f2730);
      for (const sx of [-0.68, 0.68]) {
        pushPlacedToBucket(bucket, new THREE.BoxGeometry(0.85, 0.055, 0.06), sx, 1.06, 0.24, cx, cy, cz, rotY, 0xcbd2d8);
      }
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(4.0, 0.22, 1.85), 0, 3.28, 0.96, cx, cy, cz, rotY, 0x2e3740);
      pushPlacedToBucket(bucket, new THREE.BoxGeometry(4.04, 0.08, 0.06), 0, 3.30, 1.88, cx, cy, cz, rotY, 0x9aa6b2);
      for (const sx of [-1.62, 1.62]) {
        const rod = new THREE.BoxGeometry(0.05, 1.82, 0.05);
        rod.rotateX(-1.053);
        pushPlacedToBucket(bucket, rod, sx, 3.80, 0.93, cx, cy, cz, rotY, 0x46515c);
      }
    };
    const populateSharedUrbanCanopiesAndSignals = (targetBucket: THREE.BufferGeometry[]) => {
      const interAnchors = detectRoadIntersections(twin.roads_typed || [], 42, 14, 165);
      for (const anc of interAnchors) {
        const curbDist = anc.roadWidthM * 0.5 + 0.85;
        const px = anc.x + -anc.roadDirZ * curbDist;
        const pz = anc.z + anc.roadDirX * curbDist;
        const py = sampleTerrainY(px, pz);
        if (py < -0.25 || isWalkBlocked(px, pz) || isNearStation(px, pz)) continue;
        const rotY = Math.atan2(anc.roadDirX, anc.roadDirZ);
        addTrafficSignalParts(targetBucket, px, py + 0.08, pz, rotY);
      }
      const curbSegs = computeRoadCurbSegments(twin.roads_typed || [], 175, 12);
      for (const { cx, cz, len, yaw } of curbSegs) {
        const cy = sampleTerrainY(cx, cz);
        if (cy < -0.25 || isWalkBlocked(cx, cz) || isNearStation(cx, cz)) continue;
        const curb = new THREE.BoxGeometry(0.34, 0.15, len);
        curb.rotateY(yaw);
        curb.translate(cx, cy + 0.135, cz);
        pushColoredGeo(targetBucket, curb, 0xc8c3b8);
      }
      const sortedBuildings = [...allBuildings]
        .filter(
          (b) =>
            (b.polygon_m?.length || 0) >= 3 &&
            b.footprint_m2 >= 180 &&
            b.height_m >= 9 &&
            b.archetype !== "ferry_tower" &&
            !(isSF && b.id === "osm_24212650") &&
            Math.hypot(b.center_m[0], b.center_m[1]) <= 180
        )
        .sort(
          (a, b) =>
            Math.hypot(a.center_m[0], a.center_m[1]) - Math.hypot(b.center_m[0], b.center_m[1])
        );
      let canopyCount = 0;
      for (const b of sortedBuildings) {
        if (canopyCount >= 24) break;
        const [sx, sz] = findNearestStreetPoint(b.center_m[0], b.center_m[1]);
        const anchor = computeBuildingFacadeDoorAnchor(b.polygon_m, b.center_m, [sx, sz]);
        if (!anchor) continue;
        if (
          isWalkBlocked(anchor.x + anchor.nx * 2.0, anchor.z + anchor.nz * 2.0) ||
          isNearStation(anchor.x + anchor.nx * 1.5, anchor.z + anchor.nz * 1.5)
        ) {
          continue;
        }
        const groundPortalY = Math.max(
          sampleTerrainY(anchor.x, anchor.z),
          sampleTerrainY(anchor.x + anchor.nx * 1.2, anchor.z + anchor.nz * 1.2)
        );
        if (groundPortalY < -0.25) continue;
        addBuildingEntranceCanopyParts(targetBucket, anchor.x, groundPortalY + 0.04, anchor.z, anchor.yaw);
        canopyCount += 1;
      }
    };

    if (isSF) {
      const sfFurnitureGeos: THREE.BufferGeometry[] = [];
      const rotSf = -0.939;

      // 1. Teak & Cast-Iron Plaza Benches along Harry Bridges Plaza & Ferry Arcade outer flank
      const benchCoords: Array<[number, number]> = [
        ...[-46, -16, 18, 44, 70].map((s): [number, number] => [9.6 + s * 0.591, 13.8 + s * 0.807]),
        ...[-68, -42, 42, 68, 94].map((s): [number, number] => [39.8 + s * 0.591, -8.3 + s * 0.807]),
      ];
      for (const [bx, bz] of benchCoords) {
        if (isWalkBlocked(bx, bz) || isNearStation(bx, bz)) continue;
        addStreetBenchParts(sfFurnitureGeos, bx, sampleTerrainY(bx, bz) + 0.11, bz, rotSf);
      }

      // 2. Architectural Concrete & Evergreen Planter Boxes
      const planterCoords: Array<[number, number]> = [
        ...[-32, 4, 32, 58].map((s): [number, number] => [7.8 + s * 0.591, 15.2 + s * 0.807]),
        ...[-55, 55].map((s): [number, number] => [41.2 + s * 0.591, -9.4 + s * 0.807]),
      ];
      for (const [px, pz] of planterCoords) {
        if (isWalkBlocked(px, pz) || isNearStation(px, pz)) continue;
        addPlanterBoxParts(sfFurnitureGeos, px, sampleTerrainY(px, pz) + 0.11, pz, rotSf);
      }

      // 3. Herb Caen Way Seawall Bollards & Safety Rail
      const bollardRuns: number[][] = [
        [-132, -121, -110, -99],
        [82, 93, 104, 115, 126, 137, 148],
      ];
      for (const run of bollardRuns) {
        let prevPos: [number, number, number] | null = null;
        for (const s of run) {
          const bx = 74.0 + s * 0.591;
          const bz = 8.2 + s * 0.807;
          const ground = sampleTerrainY(bx, bz);
          if (ground < -0.4 || isWalkBlocked(bx, bz)) {
            prevPos = null;
            continue;
          }
          const by = ground + 0.11;
          pushPlacedToBucket(sfFurnitureGeos, new THREE.CylinderGeometry(0.10, 0.15, 0.92, 7), 0, 0.46, 0, bx, by, bz, 0, 0x252d33);
          pushPlacedToBucket(sfFurnitureGeos, new THREE.SphereGeometry(0.105, 7, 5), 0, 0.94, 0, bx, by, bz, 0, 0x3a464e);
          if (prevPos) {
            const dx = bx - prevPos[0];
            const dz = bz - prevPos[2];
            const segLen = Math.hypot(dx, dz);
            if (segLen > 1.0 && segLen < 16.0) {
              const rail = new THREE.BoxGeometry(0.055, 0.055, segLen);
              rail.rotateY(Math.atan2(dx, dz));
              rail.translate((bx + prevPos[0]) * 0.5, (by + prevPos[1]) * 0.5 + 0.72, (bz + prevPos[2]) * 0.5);
              pushColoredGeo(sfFurnitureGeos, rail, 0x4b565e);
            }
          }
          prevPos = [bx, by, bz];
        }
      }

      populateSharedUrbanCanopiesAndSignals(sfFurnitureGeos);

      if (sfFurnitureGeos.length > 0) {
        const mergedFurniture = trackGeo(mergeGeometries(sfFurnitureGeos, false));
        sfFurnitureGeos.forEach((g) => g.dispose());
        const furnitureMesh = new THREE.Mesh(
          mergedFurniture,
          trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.72, metalness: 0.18, vertexColors: true }))
        );
        furnitureMesh.receiveShadow = true;
        furnitureMesh.castShadow = false;
        root.add(furnitureMesh);
      }
    } else {
      // Universal 1-DC Global City Streetscape Batch (Sidewalk Benches + Evergreen Planters + Zebra Crosswalks)
      const cityFurnitureGeos: THREE.BufferGeometry[] = [];
      const placedProps: Array<[number, number]> = [];
      const placedCrosswalks: Array<[number, number]> = [];
      const streetTypes = new Set(["primary", "secondary", "tertiary", "trunk", "residential", "pedestrian"]);
      const crosswalkTypes = new Set(["primary", "secondary", "tertiary"]);

      for (const rd of twin.roads_typed || []) {
        if (!streetTypes.has(rd.highway) || rd.points_m.length < 2) continue;
        for (let i = 0; i < rd.points_m.length - 1; i++) {
          const [x0, z0] = rd.points_m[i];
          const [x1, z1] = rd.points_m[i + 1];
          const dx = x1 - x0;
          const dz = z1 - z0;
          const segLen = Math.hypot(dx, dz);
          if (segLen < 16) continue;

          if (placedProps.length < 22) {
            const side = (placedProps.length + i) % 2 === 0 ? 1 : -1;
            const offset = rd.width_m * 0.5 + 1.45;
            const fx = (x0 + x1) * 0.5 + (-dz / segLen) * offset * side;
            const fz = (z0 + z1) * 0.5 + (dx / segLen) * offset * side;
            const fy = sampleTerrainY(fx, fz);
            if (
              Math.hypot(fx, fz) <= 165 &&
              fy >= -0.25 &&
              !isWalkBlocked(fx, fz) &&
              !isNearStation(fx, fz) &&
              !placedProps.some(([px, pz]) => Math.hypot(px - fx, pz - fz) < 36)
            ) {
              const rotY = Math.atan2(dx, dz);
              if (placedProps.length % 2 === 0) {
                addStreetBenchParts(cityFurnitureGeos, fx, fy + 0.08, fz, rotY);
              } else {
                addPlanterBoxParts(cityFurnitureGeos, fx, fy + 0.08, fz, rotY);
              }
              placedProps.push([fx, fz]);
            }
          }

          if (crosswalkTypes.has(rd.highway) && segLen >= 18 && placedCrosswalks.length < 12) {
            const cx = x0 + dx * 0.25;
            const cz = z0 + dz * 0.25;
            const cy = sampleTerrainY(cx, cz);
            if (
              Math.hypot(cx, cz) <= 145 &&
              cy >= -0.25 &&
              !isWalkBlocked(cx, cz) &&
              !placedCrosswalks.some(([px, pz]) => Math.hypot(px - cx, pz - cz) < 42)
            ) {
              const roadYaw = Math.atan2(dx, dz);
              const nx = -dz / segLen;
              const nz = dx / segLen;
              const stripeSpan = Math.min(rd.width_m * 0.78, 8.0);
              for (let sIdx = 0; sIdx < 5; sIdx++) {
                const u = -0.5 + (sIdx + 0.5) / 5;
                const lat = u * stripeSpan;
                pushPlacedToBucket(
                  cityFurnitureGeos,
                  new THREE.BoxGeometry(0.55, 0.025, 3.2),
                  0,
                  0,
                  0,
                  cx + nx * lat,
                  cy + 0.115,
                  cz + nz * lat,
                  roadYaw,
                  0xf1f0ea
                );
              }
              placedCrosswalks.push([cx, cz]);
            }
          }
        }
      }

      populateSharedUrbanCanopiesAndSignals(cityFurnitureGeos);

      if (cityFurnitureGeos.length > 0) {
        const mergedCityFurniture = trackGeo(mergeGeometries(cityFurnitureGeos, false));
        cityFurnitureGeos.forEach((g) => g.dispose());
        const cityFurnitureMesh = new THREE.Mesh(
          mergedCityFurniture,
          trackMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.74, metalness: 0.14, vertexColors: true }))
        );
        cityFurnitureMesh.receiveShadow = true;
        cityFurnitureMesh.castShadow = false;
        root.add(cityFurnitureMesh);
      }
    }
  }

  // Universal Instanced Urban Streetlamps spaced cleanly along mapped OSM roads across all cities
  {
    const lampPlacements: Array<{ x: number; z: number; yaw: number }> = [];
    for (const rd of twin.roads_typed || []) {
      if (!["primary", "secondary", "tertiary", "trunk"].includes(rd.highway) || rd.points_m.length < 2) continue;
      for (let i = 0; i < rd.points_m.length - 1; i++) {
        const [x0, z0] = rd.points_m[i];
        const [x1, z1] = rd.points_m[i + 1];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        if (len < 24) continue;
        const curbOff = rd.width_m * 0.5 + 0.95;
        const nx = (-dz / len) * curbOff;
        const nz = (dx / len) * curbOff;
        const px = (x0 + x1) * 0.5 + nx;
        const pz = (z0 + z1) * 0.5 + nz;
        if (Math.abs(px) > 195 || Math.abs(pz) > 195) continue;
        if (isWalkBlocked(px, pz)) continue;
        if (lampPlacements.some((lp) => Math.hypot(lp.x - px, lp.z - pz) < 28)) continue;
        const yaw = Math.atan2(-nx, -nz);
        lampPlacements.push({ x: px, z: pz, yaw });
        if (lampPlacements.length >= 52) break;
      }
      if (lampPlacements.length >= 52) break;
    }

    if (lampPlacements.length > 0) {
      const poleGeo = new THREE.CylinderGeometry(0.06, 0.1, 5.4, 7);
      poleGeo.translate(0, 2.7, 0);
      const armGeo = new THREE.BoxGeometry(0.09, 0.08, 1.35);
      armGeo.translate(0, 5.38, 0.62);
      const poleArmGeo = trackGeo(
        mergeGeometries([normalizeForMerge(poleGeo), normalizeForMerge(armGeo)], false)
      );
      poleGeo.dispose();
      armGeo.dispose();
      const bulbGeo = trackGeo(new THREE.BoxGeometry(0.24, 0.08, 0.52));
      bulbGeo.translate(0, 5.31, 1.15);

      const poleMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x5c6670, metalness: 0.78, roughness: 0.34 }));
      const bulbMat = trackMat(
        new THREE.MeshStandardMaterial({ color: 0xffe4b2, emissive: 0xffc66e, emissiveIntensity: 0.18, roughness: 0.22 })
      );
      nightEmissiveMats.push({ mat: bulbMat, base: 0.15, nightPeak: 3.4 });

      lampPoleArmMesh = new THREE.InstancedMesh(poleArmGeo, poleMat, lampPlacements.length);
      const bulbsMesh = new THREE.InstancedMesh(bulbGeo, bulbMat, lampPlacements.length);
      lampPlacements.forEach((lp, idx) => {
        const y = sampleTerrainY(lp.x, lp.z);
        dummy.position.set(lp.x, y, lp.z);
        dummy.rotation.set(0, lp.yaw, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        lampPoleArmMesh!.setMatrixAt(idx, dummy.matrix);
        bulbsMesh.setMatrixAt(idx, dummy.matrix);
      });
      lampPoleArmMesh.castShadow = true;
      root.add(lampPoleArmMesh, bulbsMesh);
      instancedMeshes.push(lampPoleArmMesh, bulbsMesh);
    }
  }

  const applyShaderDetailMode = (lowGpuFast: boolean) => {
    lowGpuFastActive = lowGpuFast;
    for (const entry of pbrToggleMats) {
      entry.mat.normalMap = lowGpuFast ? null : entry.fullNormal;
      entry.mat.roughnessMap = lowGpuFast ? null : entry.fullRough;
      entry.mat.roughness = lowGpuFast ? entry.fastRoughness : entry.fullRoughness;
      entry.mat.needsUpdate = true;
    }
    if (lampPoleArmMesh) {
      lampPoleArmMesh.castShadow = !lowGpuFast;
    }
  };
  applyShaderDetailMode(lowGpuFastActive);

  const buildEvTelemetry = (active: boolean): VehicleTelemetry => {
    const whPerKm = evTripKm > 0.005 ? Math.round((evTotalKwhUsed * 1000) / evTripKm) : 148;
    return {
      active,
      speedKmh: Math.round(Math.abs(evSpeedMs) * 3.6),
      powerKw: Math.round(evPowerKw),
      socPct: Number(evSocPct.toFixed(2)),
      gradePct: Number(evGradePct.toFixed(1)),
      tripKm: Number(evTripKm.toFixed(3)),
      whPerKm,
      regenActive: evRegenActive,
    };
  };

  return {
    sampleTerrainY,

    sampleWalkFloorY: (x: number, z: number): number =>
      activeBuildingInterior ? activeBuildingInterior.floorY : sampleTerrainY(x, z) + 0.12,

    resolveWalkCollision: resolveWalkFn,

    isInsideBuilding,

    enterBuildingInterior: enterBuildingInteriorFn,

    exitBuildingInterior: exitBuildingInteriorFn,

    getActiveBuildingInterior: () => activeBuildingInterior?.building ?? null,

    getActiveBuildingInteriorLevel: () => activeBuildingInterior?.level ?? null,

    getNearestEnterableBuilding: getNearestEnterableBuildingFn,

    getBuildingDoorPose: getBuildingDoorPoseFn,

    setShaderDetailMode: applyShaderDetailMode,

    isLowGpuFastMode: () => lowGpuFastActive,

    setTideOffsetM: (offsetM: number) => {
      sfTideOffsetM = Number.isFinite(offsetM) ? THREE.MathUtils.clamp(offsetM, -2.0, 2.5) : 0;
      if (sfBayMesh) {
        sfBayMesh.position.y = -1.55 + sfTideOffsetM;
      }
    },

    getBayWaterY: () => (sfBayMesh ? Number(sfBayMesh.position.y.toFixed(3)) : -1.55),

    pickInteriorEquipmentAtRay: (raycaster: THREE.Raycaster): "pv" | "fea" | "hvac" | "elevator" | null => {
      if (!activeBuildingInterior || activeBuildingInterior.equipClickables.length === 0) return null;
      const hits = raycaster.intersectObjects(
        activeBuildingInterior.equipClickables.map((e) => e.mesh),
        false
      );
      if (hits.length === 0) return null;
      const obj = hits[0].object;
      return activeBuildingInterior.equipClickables.find((e) => e.mesh === obj)?.kind ?? null;
    },

    pickBuildingAtRay: (raycaster: THREE.Raycaster): BuildingFootprint | null => {
      if (buildingMeshes.length === 0) return null;
      const hits = raycaster.intersectObjects(buildingMeshes, false);
      if (hits.length === 0) return null;
      const hit = hits[0];
      if (hit.object.userData.ferryBuilding && ferryNaveFootprint) {
        return ferryNaveFootprint;
      }
      const pt = hit.point;
      let fallback: BuildingFootprint | null = null;
      let bestDistSq = 28 * 28;
      for (const b of allBuildings) {
        if (b.archetype === "ferry_tower") continue;
        if (b.polygon_m?.length >= 3 && pointInPolygon2D(pt.x, pt.z, b.polygon_m)) {
          return b;
        }
        const dx = pt.x - b.center_m[0];
        const dz = pt.z - b.center_m[1];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          fallback = b;
        }
      }
      return fallback;
    },

    getDefaultWalkStart: () => {
      const wp0 = routeWps[0];
      return {
        pos: new THREE.Vector3(wp0.pos_m[0], sampleTerrainY(wp0.pos_m[0], wp0.pos_m[1]) + 1.77, wp0.pos_m[1]),
        look: new THREE.Vector3(wp0.look_m[0], sampleTerrainY(wp0.look_m[0], wp0.look_m[1]) + (isSF ? 16.0 : 4.0), wp0.look_m[1]),
      };
    },

    getWalkSplinePose: (u: number, outPos: THREE.Vector3, outLook: THREE.Vector3) => {
      const clamped = THREE.MathUtils.clamp(u, 0, 1);
      posCurve.getPointAt(clamped, outPos);
      lookCurve.getPointAt(clamped, outLook);
      // Natural human walking stride bob
      outPos.y += Math.sin(clamped * 165.0) * 0.032;
    },

    getWaypointPose: (idx: number) => {
      const wp = routeWps[idx];
      if (!wp) return null;
      const lookYOff =
        wp.id === "wp_ferry_nave_interior"
          ? 3.2
          : wp.id.endsWith("_interior")
          ? 2.1
          : isSF && idx <= 2
          ? 18.0
          : 4.5;
      return {
        waypoint: wp,
        pos: new THREE.Vector3(wp.pos_m[0], sampleTerrainY(wp.pos_m[0], wp.pos_m[1]) + 1.77, wp.pos_m[1]),
        look: new THREE.Vector3(wp.look_m[0], sampleTerrainY(wp.look_m[0], wp.look_m[1]) + lookYOff, wp.look_m[1]),
      };
    },

    getStationClickables: () => stationClickables,

    getNearestStation: (pos: THREE.Vector3, maxDist = 26.0): InspectableStation | null => {
      let best: InspectableStation | null = null;
      let bestD = maxDist;
      for (const b of stationBeacons) {
        const d = pos.distanceTo(b.pos);
        if (d < bestD) {
          bestD = d;
          best = b.station;
        }
      }
      return best;
    },

    getVehicleExitPose: () => {
      const sideX = Math.cos(evHeading);
      const sideZ = -Math.sin(evHeading);
      const [ex, ez] = resolveWalkFn(evX + sideX * 2.4, evZ + sideZ * 2.4, evX, evZ);
      const ey = sampleTerrainY(ex, ez) + 1.77;
      return {
        pos: new THREE.Vector3(ex, ey, ez),
        look: new THREE.Vector3(ex + Math.sin(evHeading) * 8, ey - 0.1, ez + Math.cos(evHeading) * 8),
      };
    },

    getVehicleTelemetry: (active: boolean) => buildEvTelemetry(active),

    triggerHorn: () => soundscape.triggerHorn(),

    updateDriveVehicle: ({ dt, throttle, brake, steer, handbrake, weather, cameraView, headlightsOn, camera, controls }) => {
      evDriveAudioActive = true;
      evHeadlightRequested = headlightsOn;
      const mass = 1840.0;
      const mEff = 1.04 * mass;
      const cd = 0.22;
      const area = 2.22;
      const cRr = 0.0085;
      const pMaxW = 280_000;
      const mu = weather === "snow" ? 0.38 : weather === "rain" ? 0.58 : 0.92;
      const g0 = 9.80665;
      const rho = 1.225;

      const fwdX = Math.sin(evHeading);
      const fwdZ = Math.cos(evHeading);
      const hFront = sampleTerrainY(evX + fwdX * 2.0, evZ + fwdZ * 2.0);
      const hBack = sampleTerrainY(evX - fwdX * 2.0, evZ - fwdZ * 2.0);
      const gradeRad = Math.atan2(hFront - hBack, 4.0);
      evGradePct = Math.tan(gradeRad) * 100.0;

      const vAbs = Math.abs(evSpeedMs);
      const fAero = 0.5 * rho * cd * area * evSpeedMs * vAbs;
      const fRoll = evSpeedMs === 0 ? 0 : Math.sign(evSpeedMs) * cRr * mass * g0 * Math.cos(gradeRad);
      const fGrade = mass * g0 * Math.sin(gradeRad);
      const fMaxGrip = mu * mass * g0;

      let fDrive = 0;
      evRegenActive = false;
      if (handbrake) {
        fDrive = -Math.sign(evSpeedMs || 1) * Math.min(fMaxGrip, 11000);
        evPowerKw = 0;
      } else if (throttle > 0) {
        const motorCap = Math.min(fMaxGrip, 6800, pMaxW / Math.max(vAbs, 3.0));
        fDrive = throttle * motorCap;
        evPowerKw = (fDrive * vAbs) / (0.9 * 1000) + 1.2;
      } else if (brake > 0) {
        if (evSpeedMs > 0.6) {
          const regenForce = Math.min(fMaxGrip * 0.72, 6200 * brake);
          fDrive = -regenForce;
          evRegenActive = true;
          evPowerKw = -((regenForce * evSpeedMs * 0.72) / 1000);
        } else {
          fDrive = -brake * Math.min(fMaxGrip * 0.55, 3400);
          evPowerKw = evSpeedMs < -0.1 ? (Math.abs(fDrive * evSpeedMs) / 1000) + 1.0 : 1.0;
        }
      } else {
        if (evSpeedMs > 1.0) {
          fDrive = -420;
          evRegenActive = true;
          evPowerKw = -((420 * evSpeedMs * 0.65) / 1000);
        } else {
          evPowerKw = 0.6;
        }
      }

      const fNet = fDrive - fAero - fRoll - fGrade;
      evSpeedMs = THREE.MathUtils.clamp(evSpeedMs + (fNet / mEff) * dt, -6.5, 33.3);
      if (throttle === 0 && brake === 0 && Math.abs(evSpeedMs) < 0.14 && Math.abs(evGradePct) < 2.0) {
        evSpeedMs = 0;
      }

      // Smooth bicycle steering & return-to-center
      const targetSteer = steer * 0.44;
      evSteerRad = THREE.MathUtils.lerp(evSteerRad, targetSteer, Math.min(1, dt * 8.5));
      if (Math.abs(evSpeedMs) > 0.25) {
        const wheelbase = 2.86;
        const speedDamp = 1.0 / (1.0 + Math.pow(Math.abs(evSpeedMs) / 16.0, 2));
        const yawRate = (evSpeedMs / wheelbase) * Math.tan(evSteerRad) * (0.45 + 0.55 * speedDamp);
        evHeading += yawRate * dt;
      }

      evHornCooldown = Math.max(0, evHornCooldown - dt);
      const ds = evSpeedMs * dt;
      const candX = evX + Math.sin(evHeading) * ds;
      const candZ = evZ + Math.cos(evHeading) * ds;
      const frontTipX = candX + Math.sin(evHeading) * 1.9;
      const frontTipZ = candZ + Math.cos(evHeading) * 1.9;
      const hitVehicle = carLiveState.some((st) => Math.hypot(candX - st.x, candZ - st.z) < 3.4);
      if (hitVehicle) {
        evSpeedMs *= -0.25;
        if (evHornCooldown <= 0) {
          soundscape.triggerHorn();
          evHornCooldown = 1.5;
        }
      } else if (isWalkBlocked(candX, candZ) || isWalkBlocked(frontTipX, frontTipZ)) {
        const [rx, rz] = resolveWalkFn(candX, candZ, evX, evZ);
        if (Math.hypot(rx - evX, rz - evZ) < 0.001) {
          evSpeedMs *= -0.22;
        } else {
          evSpeedMs *= 0.65;
        }
        evX = rx;
        evZ = rz;
      } else {
        evX = THREE.MathUtils.clamp(candX, -255, 170);
        evZ = THREE.MathUtils.clamp(candZ, -195, 255);
      }

      const dKm = Math.abs(ds) / 1000.0;
      evTripKm += dKm;
      const dKwh = (evPowerKw * dt) / 3600.0;
      evTotalKwhUsed += dKwh;
      evSocPct = THREE.MathUtils.clamp(evSocPct - (dKwh / 75.0) * 100.0, 5.0, 99.5);

      const evY = sampleTerrainY(evX, evZ) + 0.08;
      playerEvGroup.position.set(evX, evY, evZ);
      playerEvGroup.rotation.order = "YXZ";
      playerEvGroup.rotation.set(-gradeRad, evHeading, -evSteerRad * Math.min(1, vAbs / 18) * 0.12);
      setEvContactShadow(evX, evY - 0.08, evZ, evHeading);

      evWheelSpinAngle += ds / 0.34;
      updateEvWheels(evSteerRad, evWheelSpinAngle);
      evBrakeMat.emissiveIntensity = brake > 0 || handbrake || evRegenActive ? 3.4 : 0.75;

      // Smooth GTA-style 3rd-person chase camera OR sculpted Hood Cockpit view [C]
      const cFwdX = Math.sin(evHeading);
      const cFwdZ = Math.cos(evHeading);
      if (cameraView === "hood") {
        evCamDesired.set(evX + cFwdX * 0.55, evY + 1.48, evZ + cFwdZ * 0.55);
        evLookDesired.set(
          evX + cFwdX * 18.0,
          evY + 1.28 - Math.sin(gradeRad) * 18.0,
          evZ + cFwdZ * 18.0
        );
        camera.position.copy(evCamDesired);
        controls.target.copy(evLookDesired);
      } else {
        evCamDesired.set(evX - cFwdX * 7.6, evY + 2.85, evZ - cFwdZ * 7.6);
        evLookDesired.set(evX + cFwdX * 5.0, evY + 1.35, evZ + cFwdZ * 5.0);
        const camAlpha = 1 - Math.exp(-dt * 7.5);
        camera.position.lerp(evCamDesired, camAlpha);
        controls.target.lerp(evLookDesired, camAlpha);
      }

      return buildEvTelemetry(true);
    },

    setAudioEnabled: (on: boolean) => soundscape.setEnabled(on),
    triggerFootstep: (wet: boolean) => soundscape.triggerFootstep(wet),
    getAudioSummary: () => soundscape.getActiveSummary(),
    getCpuComputeSummary: () =>
      `CPU-GI ${Math.max(1, Math.round(cpuGiTotalVerts / 1000))}k verts (${cpuGiTotalMs.toFixed(1)} ms) · ${lowGpuFastActive ? "iGPU Fast" : "Full PBR"} · Cached 1K Shadows`,

    update: ({
      t,
      dt,
      sunHour,
      weather,
      weatherEnabled,
      windSpeedMs,
      camera,
      sunLight,
      hemiLight,
      rimLight,
      activeResult,
      selectedStationId,
      renderer,
    }) => {
      // 1. Dynamic Earth-Latitude Astronomical Sun Elevation, Sky Shader, Fog & Night Glow
      const { east, up, south, noonMaxUp } = computeSolarDirectionENU(twin.lat ?? 37.7953, sunHour, 0);
      const elev = up;
      const daylight = THREE.MathUtils.clamp((elev + 0.14) / (noonMaxUp + 0.14), 0, 1);
      const nightFactor = 1.0 - daylight;
      const twilight = Math.exp(-Math.pow((elev - 0.05) / 0.24, 2));
      const activeWeather = weatherEnabled ? weather : "clear";
      const overcast = activeWeather === "rain" ? 0.85 : activeWeather === "fog" ? 0.72 : activeWeather === "dust" ? 0.45 : 0.0;

      const sunDist = 180;
      const sunX = east * sunDist;
      const sunY = Math.max(14, up * sunDist + 8);
      const sunZ = south * sunDist;
      sunLight.position.set(sunX, sunY, sunZ);
      skyUniforms.uSunDir.value.set(east, up, south).normalize();
      skyUniforms.uNightFactor.value = nightFactor;
      skyUniforms.uOvercast.value = overcast;
      skyUniforms.uTime.value = t * (0.010 + Math.min(18, windSpeedMs) * 0.0014);

      tmpZ.copy(cZenithNight).lerp(cZenithDay, daylight).lerp(cZenithDusk, twilight * 0.55).lerp(cZenithOvercast, overcast * daylight * 0.75);
      tmpH.copy(cHorizonNight).lerp(cHorizonDay, daylight).lerp(cHorizonDusk, twilight * 0.75);
      if (activeWeather === "fog") tmpH.lerp(cHorizonFog, 0.78 * (0.28 + 0.72 * daylight));
      else if (activeWeather === "rain") tmpH.lerp(cHorizonRain, 0.74 * (0.3 + 0.7 * daylight));
      else if (activeWeather === "dust") tmpH.lerp(cHorizonDust, 0.72 * (0.35 + 0.65 * daylight));

      skyUniforms.uZenith.value.copy(tmpZ);
      skyUniforms.uHorizon.value.copy(tmpH);
      skyUniforms.uSunColor.value.setRGB(
        1.0,
        0.72 + daylight * 0.24 - twilight * 0.22,
        0.48 + daylight * 0.36 - twilight * 0.32
      );

      const indoors = isInsideBuilding(camera.position) !== null;
      sunLight.intensity = (0.18 + daylight * 2.55) * (1.0 - overcast * 0.52);
      sunLight.color.copy(skyUniforms.uSunColor.value);
      hemiLight.intensity = 0.24 + daylight * 0.76;
      hemiLight.color.copy(tmpH);
      rimLight.intensity = 0.22 + nightFactor * 0.42;
      rimLight.visible = nightFactor > 0.25;
      scene.environmentIntensity = (0.12 + daylight * 0.54) * (1.0 - overcast * 0.32);
      if (renderer) {
        renderer.toneMappingExposure = 0.90 + daylight * 0.16 + twilight * 0.08;
      }
      plazaNightLight.intensity = nightFactor * 38.0;
      plazaNightLight.visible = plazaNightLight.intensity > 0.05;
      if (ferryInteriorLight) {
        ferryInteriorLight.intensity = 14.0 + nightFactor * 22.0;
        ferryInteriorLight.visible = indoors || nightFactor > 0.25;
      }
      if (pavInteriorLight) {
        pavInteriorLight.intensity = 10.0 + nightFactor * 18.0;
        pavInteriorLight.visible = indoors || nightFactor > 0.25;
      }
      const nightHeadlightAuto = sunHour < 6.5 || sunHour > 18.2;
      evHeadlight.intensity = evHeadlightRequested || (evDriveAudioActive && nightHeadlightAuto) ? 46.0 : 0.0;
      evHeadlight.visible = evHeadlight.intensity > 0.05;

      if (scene.fog instanceof THREE.Fog) {
        scene.fog.color.copy(tmpH);
        if (activeWeather === "fog") {
          scene.fog.near = 18;
          scene.fog.far = 165;
        } else if (activeWeather === "rain") {
          scene.fog.near = 35;
          scene.fog.far = 270;
        } else if (activeWeather === "dust") {
          scene.fog.near = 30;
          scene.fog.far = 230;
        } else {
          scene.fog.near = 95;
          scene.fog.far = 520;
        }
      }

      // Dynamic Nighttime Illumination (Windows, Clock Dial, Streetlights, Bay Bridge, Headlights)
      const nightRamp = THREE.MathUtils.smoothstep(nightFactor, 0.22, 0.85);
      for (const entry of nightEmissiveMats) {
        entry.mat.emissiveIntensity = entry.base + (entry.nightPeak - entry.base) * nightRamp;
      }
      if (roofBeaconMat) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 2.8);
        roofBeaconMat.color.setScalar(0.32 + nightRamp * (1.05 + 0.95 * pulse));
      }

      // Wet reflective streets & plaza pavers during rain!
      const isWet = activeWeather === "rain";
      asphaltMat.roughness = isWet ? 0.22 : 0.86;
      asphaltMat.metalness = isWet ? 0.28 : 0.05;
      terrainMat.roughness = isWet ? 0.32 : 0.88;

      // Sync Ferry Building clock hands to live sunHour!
      if (hourHandPivot && minuteHandPivot) {
        const hrs = sunHour % 12;
        const mins = (sunHour - Math.floor(sunHour)) * 60;
        hourHandPivot.rotation.z = -((hrs / 12) * Math.PI * 2);
        minuteHandPivot.rotation.z = -((mins / 60) * Math.PI * 2);
      }
      if (ferryFlagMesh) {
        ferryFlagMesh.rotation.y = Math.sin(t * 2.8) * 0.16;
      }

      // Animate wind-coupled water ripple advection, wave choppiness & time-of-day/weather color
      if (bayWaterMat) {
        const windNorm = THREE.MathUtils.clamp(windSpeedMs / 15.0, 0.15, 1.8);
        waterNormal.offset.set(t * 0.012 * windNorm, -t * 0.009 * windNorm);
        const waveScale = THREE.MathUtils.clamp(
          0.42 + windNorm * 0.32 + (activeWeather === "rain" ? 0.22 : 0),
          0.35,
          1.15
        );
        bayWaterMat.normalScale.set(waveScale, waveScale);
        bayWaterMat.roughness = THREE.MathUtils.clamp(
          0.11 + windNorm * 0.06 + (activeWeather === "rain" ? 0.08 : 0),
          0.10,
          0.32
        );
        tmpWaterCol.copy(cWaterDay).lerp(cWaterDusk, twilight * 0.55);
        if (activeWeather === "rain") tmpWaterCol.lerp(cWaterRain, 0.65);
        tmpWaterCol.lerp(cWaterNight, nightFactor);
        bayWaterMat.color.copy(tmpWaterCol);
      }
      if (ferryBoatGroup) {
        const fPhase = (t * 0.014) % 1;
        ferryBoatGroup.position.set(220 + Math.sin(fPhase * Math.PI * 2) * 35, -1.52 + sfTideOffsetM + Math.sin(t * 1.4) * 0.09, -220 + fPhase * 420);
        ferryBoatGroup.rotation.y = -Math.PI * 0.5 + Math.cos(fPhase * Math.PI * 2) * 0.15;
      }

      // 2. Animate Live Boulevard Vehicles with Proximity Braking / Yielding Ahead of Player EV
      const trafficScale = 0.45 + 0.55 * daylight;
      carAgents.forEach((a, i) => {
        const segLen = a.start.distanceTo(a.end) || 1;
        const st = carLiveState[i];
        const dxEv = evX - st.x;
        const dzEv = evZ - st.z;
        const fwdSin = Math.sin(st.heading);
        const fwdCos = Math.cos(st.heading);
        const evAhead = dxEv * fwdSin + dzEv * fwdCos;
        const evLat = dxEv * fwdCos - dzEv * fwdSin;
        const targetMult = evAhead > 0.5 && evAhead < 12.5 && Math.abs(evLat) < 2.8 ? 0.0 : 1.0;
        st.speedMult = THREE.MathUtils.lerp(st.speedMult, targetMult, Math.min(1, dt * 6.0));
        st.u = (st.u + (dt * a.speed * trafficScale * st.speedMult) / segLen) % 1;

        const cx = THREE.MathUtils.lerp(a.start.x, a.end.x, st.u);
        const cz = THREE.MathUtils.lerp(a.start.y, a.end.y, st.u);
        const cy = sampleTerrainY(cx, cz) + 0.07;
        const heading = Math.atan2(a.end.x - a.start.x, a.end.y - a.start.y);
        st.x = cx;
        st.z = cz;
        st.heading = heading;
        const sx = a.kind === "bus" ? 1.32 : 1.0;
        const sy = a.kind === "bus" ? 2.15 : a.kind === "van" ? 1.45 : 1.0;
        const sz = a.kind === "bus" ? 2.45 : a.kind === "van" ? 1.18 : 1.0;

        dummy.position.set(cx, cy, cz);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        carBodies.setMatrixAt(i, dummy.matrix);
        carCabins.setMatrixAt(i, dummy.matrix);
        carHeads.setMatrixAt(i, dummy.matrix);
        carTails.setMatrixAt(i, dummy.matrix);

        dummy.position.set(cx, cy - 0.025, cz);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(2.3 * sx, 1, 5.1 * sz);
        dummy.updateMatrix();
        contactShadowMesh.setMatrixAt(i, dummy.matrix);

        if (i === 0) carPosWork.set(cx, cy + 1, cz);
      });
      carBodies.instanceMatrix.needsUpdate = true;
      carCabins.instanceMatrix.needsUpdate = true;
      carHeads.instanceMatrix.needsUpdate = true;
      carTails.instanceMatrix.needsUpdate = true;

      // 3. Animate Historic F-Market & Wharves PCC Streetcars (Instanced)
      if (tramLowersInst && tramUppersInst && tramWindowsInst && tramLightsInst) {
        let bestTramDist = Infinity;
        tramSpecs.forEach((tr, idx) => {
          const uRaw = (tr.phase + t * 0.017) % 1;
          const u = tr.dir === 1 ? uRaw : 1 - uRaw;
          // Real Embarcadero median tram corridor
          const tx = THREE.MathUtils.lerp(-78, 152, u);
          const tz = THREE.MathUtils.lerp(-144, 174, u);
          const ty = sampleTerrainY(tx, tz) + 0.11;
          const tYaw = tr.dir === 1 ? Math.atan2(230, 318) : Math.atan2(-230, -318);
          dummy.position.set(tx, ty, tz);
          dummy.rotation.set(0, tYaw, 0);
          dummy.scale.setScalar(1);
          dummy.updateMatrix();
          tramLowersInst!.setMatrixAt(idx, dummy.matrix);
          tramUppersInst!.setMatrixAt(idx, dummy.matrix);
          tramWindowsInst!.setMatrixAt(idx, dummy.matrix);
          tramLightsInst!.setMatrixAt(idx, dummy.matrix);
          const d = Math.hypot(camera.position.x - tx, camera.position.y - ty, camera.position.z - tz);
          if (d < bestTramDist) {
            bestTramDist = d;
            closestTramPos.set(tx, ty, tz);
          }
        });
        tramLowersInst.instanceMatrix.needsUpdate = true;
        tramUppersInst.instanceMatrix.needsUpdate = true;
        tramWindowsInst.instanceMatrix.needsUpdate = true;
        tramLightsInst.instanceMatrix.needsUpdate = true;
      }

      // 4. Animate Articulated Walking Pedestrians (Stride Cycle + Swinging Arms + Day/Night Activity)
      pedAgents.forEach((p, i) => {
        // Hide half the crowd late at night for believable street rhythm
        const nightHidden = daylight < 0.18 && i % 2 === 1;
        if (nightHidden) {
          dummy.position.set(0, -50, 0);
          dummy.scale.setScalar(0.001);
          dummy.updateMatrix();
          pedTorsos.setMatrixAt(i, dummy.matrix);
          pedHeads.setMatrixAt(i, dummy.matrix);
          pedLegsL.setMatrixAt(i, dummy.matrix);
          pedLegsR.setMatrixAt(i, dummy.matrix);
          pedArmsL.setMatrixAt(i, dummy.matrix);
          pedArmsR.setMatrixAt(i, dummy.matrix);
          contactShadowMesh.setMatrixAt(carAgents.length + i, dummy.matrix);
          return;
        }
        const segLen = p.p0.distanceTo(p.p1) || 1;
        const pingPong = (p.phase + (t * p.speed) / segLen) % 2;
        const forwardWalk = pingPong <= 1;
        const u = forwardWalk ? pingPong : 2 - pingPong;
        const px = THREE.MathUtils.lerp(p.p0.x, p.p1.x, u);
        const pz = THREE.MathUtils.lerp(p.p0.y, p.p1.y, u);
        const py = sampleTerrainY(px, pz) + 0.12;
        const heading = forwardWalk
          ? Math.atan2(p.p1.x - p.p0.x, p.p1.y - p.p0.y)
          : Math.atan2(p.p0.x - p.p1.x, p.p0.y - p.p1.y);
        const stride = Math.sin(t * 7.2 + i * 1.9) * 0.36;

        dummy.rotation.order = "YXZ";
        dummy.position.set(px, py + Math.abs(stride) * 0.04, pz);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.setScalar(1);
        dummy.updateMatrix();
        pedTorsos.setMatrixAt(i, dummy.matrix);
        pedHeads.setMatrixAt(i, dummy.matrix);

        pedPosWork.set(Math.cos(heading) * 0.10, 0, -Math.sin(heading) * 0.10);
        dummy.position.set(px + pedPosWork.x, py + 0.78, pz + pedPosWork.z);
        dummy.rotation.set(stride, heading, 0);
        dummy.updateMatrix();
        pedLegsL.setMatrixAt(i, dummy.matrix);

        dummy.position.set(px - pedPosWork.x, py + 0.78, pz - pedPosWork.z);
        dummy.rotation.set(-stride, heading, 0);
        dummy.updateMatrix();
        pedLegsR.setMatrixAt(i, dummy.matrix);

        // Swing arms opposite leg stride at shoulder height
        const armY = py + Math.abs(stride) * 0.04 + 1.44;
        const armOffX = Math.cos(heading) * 0.23;
        const armOffZ = -Math.sin(heading) * 0.23;
        dummy.position.set(px + armOffX, armY, pz + armOffZ);
        dummy.rotation.set(-stride * 0.75, heading, 0);
        dummy.updateMatrix();
        pedArmsL.setMatrixAt(i, dummy.matrix);

        dummy.position.set(px - armOffX, armY, pz - armOffZ);
        dummy.rotation.set(stride * 0.75, heading, 0);
        dummy.updateMatrix();
        pedArmsR.setMatrixAt(i, dummy.matrix);

        dummy.position.set(px, py - 0.075, pz);
        dummy.rotation.set(0, heading, 0);
        dummy.scale.set(0.78, 1, 0.78);
        dummy.updateMatrix();
        contactShadowMesh.setMatrixAt(carAgents.length + i, dummy.matrix);
      });
      pedTorsos.instanceMatrix.needsUpdate = true;
      pedHeads.instanceMatrix.needsUpdate = true;
      pedLegsL.instanceMatrix.needsUpdate = true;
      pedLegsR.instanceMatrix.needsUpdate = true;
      pedArmsL.instanceMatrix.needsUpdate = true;
      pedArmsR.instanceMatrix.needsUpdate = true;
      contactShadowMesh.instanceMatrix.needsUpdate = true;

      if (activeBuildingInterior?.fanRotor) {
        activeBuildingInterior.fanRotor.rotation.x += dt * 4.5;
      }

      // 5. Animate Inspectable Solver Stations (Microgrid BESS Thermal LEDs + Spinning Wind Mast)
      if (anemometerRotor) {
        anemometerRotor.rotation.y += dt * (2.2 + windSpeedMs * 1.15);
      }
      const bessLoadNorm = THREE.MathUtils.clamp(0.35 + daylight * 0.5, 0.2, 0.95);
      bessLedMats.forEach((m) => {
        const hasWarning = activeResult && !activeResult.envelope_inside;
        m.color.setHex(hasWarning ? 0xf87171 : daylight > 0.3 ? 0x10b981 : 0x4fd1e0);
        m.emissive.setHex(hasWarning ? 0xf87171 : daylight > 0.3 ? 0x10b981 : 0x4fd1e0);
        m.emissiveIntensity = 0.85 + 0.45 * Math.sin(t * 3.5);
      });
      if (stationBeaconInstMesh) {
        for (const b of stationBeacons) {
          const isSel = selectedStationId === b.station.id;
          dummy.position.set(b.pos.x, b.groundY, b.pos.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.setScalar((isSel ? 1.16 : 1.0) + 0.08 * Math.sin(t * 3.2));
          dummy.updateMatrix();
          stationBeaconInstMesh.setMatrixAt(b.idx, dummy.matrix);
          stationBeaconInstMesh.setColorAt(b.idx, isSel ? beaconSelColor : beaconBaseColor);
        }
        stationBeaconInstMesh.instanceMatrix.needsUpdate = true;
        if (stationBeaconInstMesh.instanceColor) stationBeaconInstMesh.instanceColor.needsUpdate = true;
      }

      // 6. Camera-Following Weather Volume (Crisp Angled 3D Rain Streaks vs Snow / Dust / Fog Drift — sheltered indoors)
      const isRainNow = !indoors && weatherEnabled && activeWeather === "rain";
      const showPointWeather = !indoors && weatherEnabled && (activeWeather === "snow" || activeWeather === "dust");
      rainLines.visible = isRainNow;
      weatherCloud.visible = showPointWeather;

      if (isRainNow) {
        rainLines.position.set(camera.position.x, Math.max(0, camera.position.y - 4), camera.position.z);
        const rPos = rainLineGeo.getAttribute("position") as THREE.BufferAttribute;
        const rArr = rPos.array as Float32Array;
        const wind = windSpeedMs * 0.45;
        for (let i = 0; i < WEATHER_COUNT; i++) {
          const idx = i * 6;
          let rx = rArr[idx] + wind * dt * 1.4;
          let ry = rArr[idx + 1] - 21.0 * dt;
          let rz = rArr[idx + 2];
          if (ry < 0) ry = 22;
          if (rx > 21) rx = -21;
          if (rx < -21) rx = 21;
          if (rz > 21) rz = -21;
          if (rz < -21) rz = 21;
          rArr[idx] = rx;
          rArr[idx + 1] = ry;
          rArr[idx + 2] = rz;
          rArr[idx + 3] = rx + wind * 0.08;
          rArr[idx + 4] = ry - 1.15;
          rArr[idx + 5] = rz + 0.04;
        }
        rPos.needsUpdate = true;
      }

      if (showPointWeather) {
        weatherCloud.position.set(camera.position.x, Math.max(0, camera.position.y - 6), camera.position.z);
        wMat.color.setHex(activeWeather === "snow" ? 0xf4fbff : 0xd8a86b);
        wMat.size = activeWeather === "snow" ? 0.16 : 0.18;
        wMat.opacity = 0.52;

        const posAttr = wGeo.getAttribute("position") as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        const wind = windSpeedMs * 0.45;
        for (let i = 0; i < WEATHER_COUNT; i++) {
          const idx = i * 3;
          if (activeWeather === "snow") {
            arr[idx] += (wind * 0.6 + Math.sin(t + i) * 0.4) * dt;
            arr[idx + 1] -= 2.2 * dt;
          } else {
            arr[idx] += (wind * 2.2 + 1.8) * dt;
            arr[idx + 1] += Math.sin(t * 1.4 + i) * 0.25 * dt;
          }
          if (arr[idx + 1] < 0) arr[idx + 1] = 22;
          if (arr[idx + 1] > 22) arr[idx + 1] = 0.1;
          if (arr[idx] > 22) arr[idx] = -22;
          if (arr[idx] < -22) arr[idx] = 22;
          if (arr[idx + 2] > 22) arr[idx + 2] = -22;
          if (arr[idx + 2] < -22) arr[idx + 2] = 22;
        }
        posAttr.needsUpdate = true;
      }

      // 7. Update 3D HRTF Spatial Audio Listener & Sources
      camera.getWorldDirection(tmpForward);
      soundscape.update({
        cameraPos: camera.position,
        cameraForward: tmpForward,
        cameraUp: camera.up,
        tramPos: closestTramPos,
        bessPos: bessWorldPos,
        bayPos: bayWorldPos,
        trafficPos: trafficWorldPos,
        clockTowerPos: clockTowerWorldPos,
        daylight,
        weather: activeWeather,
        windSpeedMs,
        bessLoadNorm,
        timeSec: t,
        driveActive: evDriveAudioActive,
        evSpeedMs,
        evPowerKw,
        evRegen: evRegenActive,
      });
      evDriveAudioActive = false;
    },

    dispose: () => {
      disposed = true;
      disposeActiveBuildingInterior();
      soundscape.dispose();
      root.removeFromParent();
      instancedMeshes.forEach((im) => im.dispose());
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
      textures.forEach((tx) => tx.dispose());
    },
  };
}

export function resolveEffectiveWeather(
  override: WeatherOverride,
  ambientTempC: number,
  humidityPct: number,
  dustPct: number,
  precipMm = 0
): "clear" | "rain" | "fog" | "dust" | "snow" {
  if (override !== "auto") return override;
  if (precipMm >= 0.4) return "rain";
  if (ambientTempC <= 4.0) return "snow";
  if (humidityPct >= 82.0 && ambientTempC <= 19.0) return "fog";
  if (humidityPct >= 78.0) return "rain";
  if (dustPct >= 7.0 && humidityPct < 55.0) return "dust";
  return "clear";
}

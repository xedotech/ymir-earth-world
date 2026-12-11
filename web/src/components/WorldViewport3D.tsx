import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RGBELoader } from "three/examples/jsm/loaders/RGBELoader.js";
import { GLTFExporter } from "three/examples/jsm/exporters/GLTFExporter.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type {
  BuildingFootprint,
  EarthLocation,
  InspectableStation,
  PackRunResult,
  PerfMetrics,
  RealEarthSiteTwin,
  WeatherOverride,
  WorldSceneId,
} from "../types";
import { createCoastalCampus } from "./coastalCampus";
import { createCivilBeam, type CivilBeamState } from "./civilBeam";
import {
  createRealDistrictScene,
  resolveEffectiveWeather,
  type DistrictSceneController,
} from "./realDistrictScene";

// CC0 Poly Haven sky photography. Equipment and the surrounding campus are original scene geometry.
const campusSkyUrl = new URL("../assets/coastal/daylight.hdr", import.meta.url).href;

interface WorldViewport3DProps {
  sceneId: WorldSceneId;
  locations: EarthLocation[];
  selectedLocation: EarthLocation | null;
  onSelectLocation: (locId: string) => void;
  timeProgress: number;
  isPlaying: boolean;
  activeResult: PackRunResult | null;
  underfillEnabled?: boolean;
  aoaDeg?: number;
  sunHour?: number;
  weatherEnabled?: boolean;
  weatherOverride?: WeatherOverride;
  walkMode?: boolean;
  onToggleWalkMode?: () => void;
  autoWalk?: boolean;
  onAutoWalkEnd?: () => void;
  driveMode?: boolean;
  onToggleDriveMode?: () => void;
  driveCamView?: "chase" | "hood";
  headlightsOn?: boolean;
  onToggleDriveCam?: () => void;
  onToggleHeadlights?: () => void;
  audioEnabled?: boolean;
  selectedStationId?: string | null;
  onInspectStation?: (station: InspectableStation) => void;
  onPerfUpdate?: (metrics: PerfMetrics) => void;
  jumpWaypointRef?: React.MutableRefObject<((idx: number) => void) | null>;
  recordWalkthroughRef?: React.MutableRefObject<((active: boolean) => boolean) | null>;
  onRecordingEnded?: () => void;
  customModelUrl?: string | null;
  exportGlbRef?: React.MutableRefObject<(() => void) | null>;
  onStudioToast?: (msg: string) => void;
  siteTwin?: RealEarthSiteTwin | null;
  civilBeam?: CivilBeamState | null;
  focusCivilBeamRef?: React.MutableRefObject<(() => void) | null>;
  onPickGlobeCoords?: (lat: number, lon: number) => void;
  onInspectBuilding?: (building: BuildingFootprint) => void;
  enterBuildingRef?: React.MutableRefObject<((b: BuildingFootprint | null) => void) | null>;
  onExitBuildingInterior?: () => void;
  onTriggerBuildingEquipment?: (kind: "pv" | "fea" | "hvac") => void;
}

function latLonToVec3(lat: number, lon: number, radius: number): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180;
  const theta = ((lon + 180) * Math.PI) / 180;
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

/** High-detail procedural Earth texture with bathymetry, topography, desert biomes, ice caps & night city lights. */
function createCinematicEarthTextures(): { map: THREE.CanvasTexture; clouds: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const W = 2048;
  const H = 1024;
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const ctx = c.getContext("2d")!;

  const b = document.createElement("canvas");
  b.width = W;
  b.height = H;
  const bctx = b.getContext("2d")!;
  bctx.fillStyle = "#101010";
  bctx.fillRect(0, 0, W, H);

  // Rich oceanic bathymetry gradient
  const ocean = ctx.createLinearGradient(0, 0, 0, H);
  ocean.addColorStop(0, "#0b2238");
  ocean.addColorStop(0.2, "#081b2e");
  ocean.addColorStop(0.5, "#061526");
  ocean.addColorStop(0.8, "#081b2e");
  ocean.addColorStop(1, "#0b2238");
  ctx.fillStyle = ocean;
  ctx.fillRect(0, 0, W, H);

  // Subtle continental shelf glow & ocean noise
  for (let i = 0; i < 240; i++) {
    const x = (i * 197) % W;
    const y = (i * 113) % H;
    const g = ctx.createRadialGradient(x, y, 4, x, y, 85);
    g.addColorStop(0, "rgba(25, 84, 128, 0.08)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - 90, y - 90, 180, 180);
  }

  const landmasses: Array<{ fill: string; pts: Array<[number, number]> }> = [
    // Africa
    { fill: "#5a4d2f", pts: [[980, 326], [1070, 318], [1165, 348], [1222, 446], [1186, 590], [1124, 742], [1062, 748], [1024, 594], [944, 492], [936, 392]] },
    // Europe
    { fill: "#354e34", pts: [[962, 306], [1032, 200], [1148, 178], [1226, 206], [1214, 294], [1106, 314], [1002, 318]] },
    // Asia
    { fill: "#444f33", pts: [[1204, 184], [1480, 168], [1680, 198], [1768, 308], [1626, 488], [1484, 512], [1378, 446], [1234, 392], [1192, 300]] },
    // North America
    { fill: "#384e35", pts: [[268, 180], [492, 164], [640, 212], [682, 298], [588, 412], [496, 456], [374, 372], [280, 266]] },
    // South America
    { fill: "#2c5033", pts: [[568, 486], [716, 538], [754, 658], [676, 850], [612, 842], [584, 662], [544, 550]] },
    // Australia
    { fill: "#7a5330", pts: [[1614, 634], [1788, 622], [1816, 748], [1684, 774], [1598, 708]] },
    // Greenland
    { fill: "#b8c7d4", pts: [[744, 108], [866, 98], [852, 196], [768, 202]] },
    // Antarctica
    { fill: "#d2dfe8", pts: [[0, 944], [2048, 944], [2048, 1024], [0, 1024]] },
  ];

  for (const lm of landmasses) {
    // Coastal shelf halo
    ctx.strokeStyle = "rgba(79, 209, 224, 0.25)";
    ctx.lineWidth = 7;
    ctx.fillStyle = lm.fill;
    ctx.beginPath();
    lm.pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.fill();

    // Bump elevation
    bctx.fillStyle = "#b8b8b8";
    bctx.beginPath();
    lm.pts.forEach(([x, y], i) => (i === 0 ? bctx.moveTo(x, y) : bctx.lineTo(x, y)));
    bctx.closePath();
    bctx.fill();
  }

  // Sahara & Arabian golden dunes + equatorial rainforest depth
  const sahara = ctx.createRadialGradient(1100, 410, 20, 1140, 410, 220);
  sahara.addColorStop(0, "rgba(218, 152, 62, 0.62)");
  sahara.addColorStop(1, "rgba(218, 152, 62, 0)");
  ctx.fillStyle = sahara;
  ctx.fillRect(880, 260, 520, 280);

  // Subtle amber night-city light clusters
  const hubs: Array<[number, number]> = [[1043, 474], [1072, 444], [1232, 519], [1438, 404], [1288, 372], [1023, 220], [1818, 309], [386, 322]];
  hubs.forEach(([hx, hy]) => {
    const cg = ctx.createRadialGradient(hx, hy, 1, hx, hy, 22);
    cg.addColorStop(0, "rgba(255, 210, 110, 0.95)");
    cg.addColorStop(0.5, "rgba(212, 138, 40, 0.35)");
    cg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = cg;
    ctx.fillRect(hx - 24, hy - 24, 48, 48);
  });

  // Procedural cloud deck texture
  const cl = document.createElement("canvas");
  cl.width = 1024;
  cl.height = 512;
  const clctx = cl.getContext("2d")!;
  for (let i = 0; i < 340; i++) {
    const x = (Math.sin(i * 12.9898) * 43758.5453) % 1;
    const y = (Math.sin(i * 78.233) * 19341.123) % 1;
    const px = Math.abs(x) * 1024;
    const py = 50 + Math.abs(y) * 412;
    const rx = 24 + (i % 45);
    const ry = 8 + (i % 14);
    const g = clctx.createRadialGradient(px, py, 2, px, py, rx);
    g.addColorStop(0, "rgba(249, 240, 224, 0.32)");
    g.addColorStop(1, "rgba(249, 240, 224, 0)");
    clctx.fillStyle = g;
    clctx.beginPath();
    clctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
    clctx.fill();
  }

  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const clouds = new THREE.CanvasTexture(cl);
  const bump = new THREE.CanvasTexture(b);
  return { map, clouds, bump };
}

function createSolarCellTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#0b2447";
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = "rgba(120, 195, 255, 0.45)";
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
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 504, 248);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createConcreteFloorTexture(accent = "#d48a28"): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#19120c";
  ctx.fillRect(0, 0, 512, 512);
  // Subtle micro-concrete grain
  for (let i = 0; i < 2400; i++) {
    const x = (i * 73) % 512;
    const y = (i * 139) % 512;
    ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.08)";
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = "rgba(249, 240, 224, 0.08)";
  ctx.lineWidth = 2;
  for (let g = 0; g <= 512; g += 64) {
    ctx.beginPath();
    ctx.moveTo(g, 0);
    ctx.lineTo(g, 512);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, g);
    ctx.lineTo(512, g);
    ctx.stroke();
  }
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.25;
  ctx.lineWidth = 3;
  ctx.strokeRect(2, 2, 508, 508);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDetailedResearcher(colorHex: string, x: number, z: number): THREE.Group {
  const g = new THREE.Group();
  const suitMat = new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.45, metalness: 0.35 });
  const coatMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.35, metalness: 0.25 });
  const visorMat = new THREE.MeshStandardMaterial({ color: 0x4fd1e0, emissive: 0x4fd1e0, emissiveIntensity: 0.7, roughness: 0.1, metalness: 0.8 });

  // Legs
  [-0.08, 0.08].forEach((lx) => {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.048, 0.46, 12), suitMat);
    leg.position.set(lx, 0.23, 0);
    leg.castShadow = true;
    g.add(leg);
  });
  // Torso jacket
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.12, 0.48, 16), coatMat);
  torso.position.y = 0.68;
  torso.castShadow = true;
  // Shoulders + Head + AR Visor
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 18, 18), new THREE.MeshStandardMaterial({ color: 0xe2d5c3, roughness: 0.45 }));
  head.position.y = 1.07;
  head.castShadow = true;
  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.06, 0.08), visorMat);
  visor.position.set(0, 1.08, 0.09);
  // Holographic station base ring
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.24, 0.29, 32),
    new THREE.MeshBasicMaterial({ color: colorHex, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.015;

  g.add(torso, head, visor, ring);
  g.position.set(x, 0, z);
  return g;
}

/** Create extruded fastback aerodynamic EV silhouette (replaces stacked boxes!). */
function createFastbackEVMesh(): THREE.Group {
  const group = new THREE.Group();

  // Sleek aerodynamic fastback side profile (ExtrudeGeometry)
  const profile = new THREE.Shape();
  profile.moveTo(-2.15, 0.22);
  profile.lineTo(-2.22, 0.52);
  profile.quadraticCurveTo(-2.1, 0.78, -1.3, 0.84); // hood
  profile.quadraticCurveTo(-0.75, 1.32, 0.15, 1.34); // sloped windshield & roof
  profile.quadraticCurveTo(1.25, 1.30, 1.98, 0.86); // fastback tail
  profile.lineTo(2.18, 0.68);
  profile.lineTo(2.12, 0.22);
  profile.closePath();

  const extrudeGeo = new THREE.ExtrudeGeometry(profile, {
    depth: 1.72,
    bevelEnabled: true,
    bevelSegments: 5,
    steps: 1,
    bevelSize: 0.12,
    bevelThickness: 0.14,
  });
  extrudeGeo.center();

  const bodyMat = new THREE.MeshPhysicalMaterial({
    color: 0xdbeafe,
    transparent: true,
    opacity: 0.34,
    roughness: 0.08,
    metalness: 0.45,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
  });
  const body = new THREE.Mesh(extrudeGeo, bodyMat);
  body.position.y = 0.88;
  body.castShadow = true;
  group.add(body);

  // Glowing Front & Rear LED Lightbars
  const headLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.08, 1.48),
    new THREE.MeshBasicMaterial({ color: 0x4fd1e0 })
  );
  headLight.position.set(-2.24, 0.68, 0);
  const tailLight = new THREE.Mesh(
    new THREE.BoxGeometry(0.06, 0.08, 1.54),
    new THREE.MeshBasicMaterial({ color: 0xf87171 })
  );
  tailLight.position.set(2.22, 0.76, 0);
  group.add(headLight, tailLight);

  return group;
}

/** Extruded real cambered NACA-2412 airfoil mesh (replaces flat plank!). */
function createCamberedAirfoilMesh(): THREE.Mesh {
  const shape = new THREE.Shape();
  const pts = 32;
  const chord = 2.6;
  const upper: Array<[number, number]> = [];
  const lower: Array<[number, number]> = [];
  for (let i = 0; i <= pts; i++) {
    const beta = (i / pts) * Math.PI;
    const x = 0.5 * (1 - Math.cos(beta));
    const yt = 5 * 0.12 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4);
    const yc = x < 0.4 ? (0.04 / 0.16) * (0.8 * x - x * x) : (0.04 / 0.36) * (0.2 + 0.8 * x - x * x);
    upper.push([(x - 0.5) * chord, (yc + yt) * chord]);
    lower.unshift([(x - 0.5) * chord, (yc - yt) * chord]);
  }
  const all = [...upper, ...lower];
  shape.moveTo(all[0][0], all[0][1]);
  all.slice(1).forEach(([x, y]) => shape.lineTo(x, y));
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, { depth: 3.0, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03 });
  geo.center();
  const mat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.78, roughness: 0.18 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// These resources are allocated by this GLTFLoader and are not shared with a district.
function disposeImportedModels(root: THREE.Object3D) {
  const resources = new Set<{ dispose: () => void }>();
  root.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh) resources.add(obj.skeleton);
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points)) return;
    resources.add(obj.geometry);
    const materials = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const material of materials) {
      resources.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) resources.add(value);
      }
    }
  });
  resources.forEach((resource) => resource.dispose());
  root.clear();
}

export const WorldViewport3D: React.FC<WorldViewport3DProps> = ({
  sceneId,
  locations,
  selectedLocation,
  onSelectLocation,
  timeProgress,
  isPlaying,
  activeResult,
  underfillEnabled = false,
  aoaDeg = 5.5,
  sunHour = 13.5,
  weatherEnabled = true,
  weatherOverride = "auto",
  walkMode = false,
  onToggleWalkMode,
  autoWalk = false,
  onAutoWalkEnd,
  driveMode = false,
  onToggleDriveMode,
  driveCamView = "chase",
  headlightsOn = false,
  onToggleDriveCam,
  onToggleHeadlights,
  audioEnabled = false,
  selectedStationId = null,
  onInspectStation,
  onPerfUpdate,
  jumpWaypointRef,
  recordWalkthroughRef,
  onRecordingEnded,
  customModelUrl = null,
  exportGlbRef,
  onStudioToast,
  siteTwin = null,
  civilBeam = null,
  focusCivilBeamRef,
  onPickGlobeCoords,
  onInspectBuilding,
  enterBuildingRef,
  onExitBuildingInterior,
  onTriggerBuildingEquipment,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const districtRendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const customGroupRef = useRef<THREE.Group | null>(null);
  const districtRef = useRef<DistrictSceneController | null>(null);
  const applyCivilBeamRef = useRef<((state: CivilBeamState | null) => void) | null>(null);
  const wasDrivingRef = useRef<boolean>(false);
  const camControlsRef = useRef<{
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    defaultPos: THREE.Vector3;
    defaultTarget: THREE.Vector3;
  } | null>(null);
  const stateRef = useRef({
    timeProgress,
    isPlaying,
    activeResult,
    selectedLocation,
    underfillEnabled,
    aoaDeg,
    sunHour,
    weatherEnabled,
    weatherOverride,
    walkMode,
    onToggleWalkMode,
    autoWalk,
    onAutoWalkEnd,
    driveMode,
    onToggleDriveMode,
    driveCamView,
    headlightsOn,
    onToggleDriveCam,
    onToggleHeadlights,
    audioEnabled,
    selectedStationId,
    onInspectStation,
    onPerfUpdate,
    onStudioToast,
    onPickGlobeCoords,
    onInspectBuilding,
    onExitBuildingInterior,
    onTriggerBuildingEquipment,
    siteTwin,
  });
  stateRef.current = {
    timeProgress,
    isPlaying,
    activeResult,
    selectedLocation,
    underfillEnabled,
    aoaDeg,
    sunHour,
    weatherEnabled,
    weatherOverride,
    walkMode,
    onToggleWalkMode,
    autoWalk,
    onAutoWalkEnd,
    driveMode,
    onToggleDriveMode,
    driveCamView,
    headlightsOn,
    onToggleDriveCam,
    onToggleHeadlights,
    audioEnabled,
    selectedStationId,
    onInspectStation,
    onPerfUpdate,
    onStudioToast,
    onPickGlobeCoords,
    onInspectBuilding,
    onExitBuildingInterior,
    onTriggerBuildingEquipment,
    siteTwin,
  };

  const sceneRebuildKey =
    sceneId === "real_earth"
      ? `real_earth:${siteTwin?.district_id ?? "gps"}:${siteTwin?.lat ?? "init"}:${siteTwin?.lon ?? "init"}:${siteTwin?.building_count ?? 0}`
      : sceneId === "earth"
      ? `earth:${locations.length}:${selectedLocation?.location_id ?? ""}`
      : `${sceneId}:${selectedLocation?.location_id ?? ""}`;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    if (sceneId === "real_earth" && !siteTwin) return;

    const isDistrict = sceneId === "real_earth";
    const outdoorCampus = sceneId === "microgrid" || isDistrict;
    const renderer = (isDistrict ? districtRendererRef.current : null) ?? new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    if (isDistrict) districtRendererRef.current = renderer;
    const maxDistrictDpr = Math.min(window.devicePixelRatio || 1, 0.92);
    let currentDpr = isDistrict ? maxDistrictDpr : Math.min(window.devicePixelRatio || 1, 2);
    renderer.setPixelRatio(currentDpr);
    renderer.setSize(el.clientWidth, el.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = isDistrict ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    renderer.shadowMap.autoUpdate = !isDistrict;
    renderer.shadowMap.needsUpdate = isDistrict;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = isDistrict ? 1.05 : outdoorCampus ? 1.02 : 1.15;
    if (renderer.domElement.parentNode !== el) el.appendChild(renderer.domElement);
    renderer.domElement.style.visibility = "";

    // Query actual GPU renderer string for honest hardware FPS telemetry
    const gl = renderer.getContext();
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const gpuRendererName = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));

    const scene = new THREE.Scene();
    scene.fog = isDistrict
      ? new THREE.Fog(0xb8d4e6, 95, 520)
      : outdoorCampus
      ? new THREE.Fog(0xaabcc0, 20, 110)
      : new THREE.FogExp2(0x100905, sceneId === "earth" ? 0.012 : 0.028);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    let environment = pmrem.fromScene(room, 0.04);
    room.dispose();
    scene.environment = environment.texture;
    let sky: THREE.DataTexture | null = null;
    let disposed = false;
    let disposeCampus: (() => void) | undefined;
    let districtCtrl: DistrictSceneController | null = null;
    let civilBeamScene: ReturnType<typeof createCivilBeam> | null = null;
    if (outdoorCampus) {
      scene.background = new THREE.Color(0xacc2c8);
      scene.backgroundIntensity = 0.94;
      scene.backgroundRotation.y = -0.55;
      scene.environmentRotation.y = -0.55;
      scene.environmentIntensity = isDistrict ? 0.48 : 0.52;
      new RGBELoader().load(campusSkyUrl, (texture) => {
        if (disposed) { texture.dispose(); return; }
        sky = texture;
        sky.mapping = THREE.EquirectangularReflectionMapping;
        const daylight = pmrem.fromEquirectangular(sky);
        environment.dispose();
        environment = daylight;
        if (!isDistrict) scene.background = sky;
        scene.environment = daylight.texture;
      });
    }

    const camera = new THREE.PerspectiveCamera(
      isDistrict ? 52 : 44,
      el.clientWidth / el.clientHeight,
      0.15,
      isDistrict ? 950 : 260
    );
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxDistance = isDistrict ? 340 : 36;
    controls.minDistance = 0.35;
    if (isDistrict) {
      // Allow tilting camera freely UP at 75m+ skyscrapers & clock tower while walking at 1.65m eye level!
      controls.minPolarAngle = Math.PI * 0.12;
      controls.maxPolarAngle = Math.PI * 0.86;
    }

    // Post-processing UnrealBloomPass for lab scenes; direct hardware ACES rendering without FBO overhead for real_earth
    let composer: EffectComposer | null = null;
    let bloom: UnrealBloomPass | null = null;
    let outputPass: OutputPass | undefined;
    if (!isDistrict) {
      composer = new EffectComposer(renderer);
      if (outdoorCampus && renderer.getPixelRatio() <= 1.5) {
        composer.renderTarget1.samples = Math.min(2, renderer.capabilities.maxSamples);
        composer.renderTarget2.samples = composer.renderTarget1.samples;
      }
      composer.addPass(new RenderPass(scene, camera));
      const viewport = new THREE.Vector2(el.clientWidth, el.clientHeight);
      bloom = new UnrealBloomPass(viewport, outdoorCampus ? 0.13 : 0.42, 0.45, outdoorCampus ? 1.12 : 0.72);
      composer.addPass(bloom);
      outputPass = outdoorCampus ? new OutputPass() : undefined;
      if (outputPass) composer.addPass(outputPass);
    }

    // Three-point physical studio + sun shadows (1024x1024 tight-frustum cached static shadow map for real_earth)
    const hemi = new THREE.HemisphereLight(outdoorCampus ? 0xc7d8ef : 0xffe7c2, outdoorCampus ? 0x75644a : 0x1a120b, outdoorCampus ? 0.88 : 0.65);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(outdoorCampus ? 0xffe4bd : 0xfff1d6, outdoorCampus ? 2.55 : 2.4);
    if (isDistrict) sun.position.set(-90, 120, 75);
    else if (outdoorCampus) sun.position.set(-14, 18, 12);
    else sun.position.set(10, 14, 9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = isDistrict ? 420 : 90;
    const shadowHalf = isDistrict ? 105 : 12;
    sun.shadow.camera.left = -shadowHalf;
    sun.shadow.camera.right = shadowHalf;
    sun.shadow.camera.top = shadowHalf;
    sun.shadow.camera.bottom = -shadowHalf;
    sun.shadow.bias = isDistrict ? -0.0004 : -0.0005;
    sun.shadow.normalBias = isDistrict ? 0.04 : 0.01;
    scene.add(sun);

    const cyanRim = new THREE.DirectionalLight(outdoorCampus ? 0xbacfe4 : 0x4fd1e0, outdoorCampus ? 0.24 : 1.1);
    cyanRim.position.set(-10, 6, -8);
    scene.add(cyanRim);

    // Subtle Starfield / Atmospheric Particles
    const starGeo = new THREE.BufferGeometry();
    const starPos = new Float32Array(900 * 3);
    for (let i = 0; i < 900; i++) {
      const r = 34 + Math.random() * 50;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(2 * Math.random() - 1);
      starPos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      starPos[i * 3 + 1] = r * Math.cos(ph);
      starPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
    let starPoints: THREE.Points | null = null;
    if (outdoorCampus) {
      starGeo.dispose();
    } else {
      starPoints = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xf9f0e0, size: 0.14, transparent: true, opacity: 0.55 }));
      scene.add(starPoints);
    }

    // Dynamic Climate Weather System (Rain / Harmattan Desert Dust / Subpolar Snow / Breeze)
    const locForWeather = selectedLocation;
    const weatherKind: "rain" | "dust" | "snow" | "clear" = !locForWeather || sceneId === "earth"
      ? "clear"
      : locForWeather.ambient_temp_mean_C <= 10.0
      ? "snow"
      : locForWeather.relative_humidity_pct >= 76.0
      ? "rain"
      : locForWeather.dust_soiling_loss_pct >= 7.0 && locForWeather.relative_humidity_pct < 55.0
      ? "dust"
      : "clear";

    const weatherCount = weatherKind === "clear" ? 180 : 680;
    const weatherGeo = new THREE.BufferGeometry();
    const weatherArr = new Float32Array(weatherCount * 3);
    for (let i = 0; i < weatherCount; i++) {
      weatherArr[i * 3] = (Math.random() - 0.5) * 24;
      weatherArr[i * 3 + 1] = Math.random() * 11;
      weatherArr[i * 3 + 2] = (Math.random() - 0.5) * 24;
    }
    weatherGeo.setAttribute("position", new THREE.BufferAttribute(weatherArr, 3));
    const weatherMat = new THREE.PointsMaterial({
      color: weatherKind === "rain" ? 0xa5e8ff : weatherKind === "dust" ? 0xd9a05b : weatherKind === "snow" ? 0xeef8ff : 0xf9e6c4,
      size: weatherKind === "rain" ? 0.085 : weatherKind === "dust" ? 0.11 : weatherKind === "snow" ? 0.12 : 0.055,
      transparent: true,
      opacity: weatherKind === "clear" ? 0.25 : weatherKind === "rain" ? 0.62 : 0.54,
      depthWrite: false,
    });
    const weatherPoints = new THREE.Points(weatherGeo, weatherMat);
    weatherPoints.visible = sceneId !== "earth";
    scene.add(weatherPoints);

    // Custom User-Dropped .GLB/.GLTF Model Mount Group
    const customGroup = new THREE.Group();
    customGroup.name = "YmirCustomImportedModel";
    scene.add(customGroup);
    customGroupRef.current = customGroup;

    let onTick: (t: number, dt: number) => void = () => {};
    const clickableMeshes: Array<{ mesh: THREE.Object3D; locId: string }> = [];
    let clickableEarthSphere: { mesh: THREE.Mesh; radius: number } | null = null;

    if (sceneId === "real_earth") {
      // 1:1 Meter Real-World District Digital Twin (Default: San Francisco Embarcadero & Ferry Building)
      const activeTwin: RealEarthSiteTwin = siteTwin || {
        district_id: "sf_embarcadero",
        name: "San Francisco Embarcadero & Ferry Building District",
        lat: 37.7953,
        lon: -122.3942,
        radius_m: 340,
        elevation_m: 3.0,
        ambient_temp_C: 16.5,
        relative_humidity_pct: 68.0,
        wind_speed_m_s: 5.4,
        shortwave_radiation_W_m2: 640,
        surface_pressure_hpa: 1015.0,
        weather_live: false,
        osm_live: false,
        building_count: 0,
        road_count: 0,
        total_rooftop_m2: 0,
        total_rooftop_pv_kwp: 0,
        tile_zoom: 16,
        tile_span_m: 480,
        buildings: [],
        roads: [],
        fetched_at_utc: "",
      };

      districtCtrl = createRealDistrictScene(
        scene,
        activeTwin,
        Math.min(4, renderer.capabilities.getMaxAnisotropy())
      );
      districtRef.current = districtCtrl;
      applyCivilBeamRef.current = (next) => {
        if (!next) {
          civilBeamScene?.dispose();
          civilBeamScene = null;
          return;
        }
        if (!districtCtrl || next.districtId !== activeTwin.district_id) return;
        civilBeamScene ??= createCivilBeam(scene, districtCtrl, el);
        civilBeamScene?.apply(next);
      };
      if (focusCivilBeamRef) focusCivilBeamRef.current = () => {
        if (!civilBeamScene || !districtCtrl || stateRef.current.driveMode) return;
        camera.position.copy(districtCtrl.getDefaultWalkStart().pos);
        controls.target.copy(civilBeamScene.target);
        controls.update();
      };
      districtCtrl.setAudioEnabled(Boolean(stateRef.current.audioEnabled));

      // Disable the small generic lab weather cloud because realDistrictScene renders a camera-following 1:1 meter weather volume
      weatherPoints.visible = false;

      // Default orbital overview pose vs eye-level Walk Mode start
      const startPose = districtCtrl.getDefaultWalkStart();
      if (stateRef.current.walkMode) {
        camera.position.copy(startPose.pos);
        const dir = startPose.look.clone().sub(startPose.pos).normalize();
        controls.target.copy(startPose.pos).addScaledVector(dir, 3.2);
        controls.maxDistance = 5.0;
        controls.minDistance = 0.25;
      } else {
        camera.position.set(-48, 42, 74);
        controls.target.set(36, 12, 8);
      }

      onTick = (t, dt) => {
        if (!districtCtrl) return;
        const st = stateRef.current;
        const effWeather = resolveEffectiveWeather(
          st.weatherOverride || "auto",
          activeTwin.ambient_temp_C,
          activeTwin.relative_humidity_pct,
          st.selectedLocation?.dust_soiling_loss_pct ?? 2.0,
          activeTwin.precipitation_mm ?? 0
        );
        districtCtrl.update({
          t,
          dt,
          sunHour: st.sunHour ?? 13.5,
          weather: effWeather,
          weatherEnabled: Boolean(st.weatherEnabled),
          windSpeedMs: activeTwin.wind_speed_m_s ?? 4.8,
          camera,
          sunLight: sun,
          hemiLight: hemi,
          rimLight: cyanRim,
          activeResult: st.activeResult,
          selectedStationId: st.selectedStationId ?? null,
          renderer,
        });
      };
    } else if (sceneId === "earth") {
      // Properly framed Earth globe centered cleanly between both HUD panels!
      camera.position.set(0, 2.8, 10.8);
      const earthGroup = new THREE.Group();
      scene.add(earthGroup);

      const { map, clouds, bump } = createCinematicEarthTextures();
      const earthMesh = new THREE.Mesh(
        new THREE.SphereGeometry(2.35, 72, 54),
        new THREE.MeshStandardMaterial({ map, bumpMap: bump, bumpScale: 0.06, roughness: 0.62, metalness: 0.12 })
      );
      earthGroup.add(earthMesh);
      clickableEarthSphere = { mesh: earthMesh, radius: 2.35 };

      const cloudMesh = new THREE.Mesh(
        new THREE.SphereGeometry(2.39, 64, 48),
        new THREE.MeshStandardMaterial({ map: clouds, transparent: true, opacity: 0.72, depthWrite: false, roughness: 0.9 })
      );
      earthGroup.add(cloudMesh);

      // Rayleigh atmospheric glow shell
      const atmo = new THREE.Mesh(
        new THREE.SphereGeometry(2.54, 48, 36),
        new THREE.MeshBasicMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.16, side: THREE.BackSide })
      );
      earthGroup.add(atmo);

      locations.forEach((loc) => {
        const isSel = selectedLocation?.location_id === loc.location_id;
        const pos = latLonToVec3(loc.latitude, loc.longitude, 2.38);
        const pin = new THREE.Mesh(
          new THREE.SphereGeometry(isSel ? 0.095 : 0.055, 16, 16),
          new THREE.MeshBasicMaterial({ color: isSel ? 0x4fd1e0 : 0xd48a28 })
        );
        pin.position.copy(pos);
        earthGroup.add(pin);
        clickableMeshes.push({ mesh: pin, locId: loc.location_id });

        const spike = new THREE.Mesh(
          new THREE.CylinderGeometry(0.012, 0.012, isSel ? 0.42 : 0.22, 8),
          new THREE.MeshBasicMaterial({ color: isSel ? 0x4fd1e0 : 0xc75b17 })
        );
        spike.position.copy(pos.clone().normalize().multiplyScalar(2.38 + (isSel ? 0.21 : 0.11)));
        spike.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pos.clone().normalize());
        earthGroup.add(spike);
      });

      const orbitRadius = 3.05;
      const incl = (97.6 * Math.PI) / 180;
      const orbitPts = Array.from({ length: 97 }, (_, i) => {
        const a = (i / 96) * Math.PI * 2;
        return new THREE.Vector3(
          orbitRadius * Math.cos(a),
          orbitRadius * Math.sin(a) * Math.sin(incl),
          orbitRadius * Math.sin(a) * Math.cos(incl)
        );
      });
      scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(orbitPts), new THREE.LineBasicMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.6 })));

      const satGroup = new THREE.Group();
      const satBus = new THREE.Mesh(
        new THREE.BoxGeometry(0.2, 0.2, 0.26),
        new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.9, roughness: 0.2 })
      );
      const wingTex = createSolarCellTexture();
      const wingMat = new THREE.MeshStandardMaterial({ map: wingTex, metalness: 0.65, roughness: 0.2 });
      const wL = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.02, 0.2), wingMat);
      wL.position.x = -0.44;
      const wR = wL.clone();
      wR.position.x = 0.44;
      const dish = new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.08, 16), new THREE.MeshStandardMaterial({ color: 0xf9f0e0, metalness: 0.8 }));
      dish.position.z = 0.16;
      dish.rotation.x = Math.PI / 2;
      satGroup.add(satBus, wL, wR, dish);
      scene.add(satGroup);

      onTick = (t) => {
        earthGroup.rotation.y = t * 0.06;
        cloudMesh.rotation.y = t * 0.018;
        const a = t * 0.55 + stateRef.current.timeProgress * Math.PI * 4;
        satGroup.position.set(
          orbitRadius * Math.cos(a),
          orbitRadius * Math.sin(a) * Math.sin(incl),
          orbitRadius * Math.sin(a) * Math.cos(incl)
        );
        satGroup.lookAt(0, 0, 0);
      };
    } else if (sceneId === "microgrid") {
      camera.position.set(6.8, 3.45, 11.9);
      controls.target.set(0, 1.15, -1.1);
      disposeCampus = createCoastalCampus(scene, Math.min(8, renderer.capabilities.getMaxAnisotropy()));

      // Detailed Solar PV Farm (center-left, textured mono-Si cells + brushed aluminum racking)
      const pvTex = createSolarCellTexture();
      const pvMat = new THREE.MeshStandardMaterial({ map: pvTex, metalness: 0.24, roughness: 0.29 });
      const frameMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.25 });
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 3; col++) {
          const px = -3.4 + col * 1.85;
          const pz = -0.3 + row * 1.9;
          const panel = new THREE.Mesh(new THREE.BoxGeometry(1.65, 0.07, 1.05),
            [frameMat, frameMat, pvMat, frameMat, frameMat, frameMat]);
          panel.position.set(px, 0.82, pz);
          panel.rotation.x = 0.34;
          panel.castShadow = true;
          panel.receiveShadow = true;
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.07, 0.82, 10), frameMat);
          post.position.set(px, 0.41, pz);
          post.castShadow = true;
          scene.add(panel, post);
        }
      }

      // Detailed Battery Storage Container (center-right) with glowing thermal rack bays + cooling louvers
      const battHousing = new THREE.Mesh(
        new THREE.BoxGeometry(2.7, 1.55, 1.45),
        new THREE.MeshStandardMaterial({ color: 0x222c38, metalness: 0.7, roughness: 0.3 })
      );
      battHousing.position.set(2.3, 0.78, 0.6);
      battHousing.castShadow = true;
      battHousing.receiveShadow = true;
      scene.add(battHousing);

      const rackGlowMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x10b981,
        emissiveIntensity: 0.85,
        roughness: 0.2,
      });
      for (let i = 0; i < 4; i++) {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.38, 0.037), rackGlowMat);
        strip.position.set(1.4 + i * 0.6, 0.8, 1.34);
        scene.add(strip);
      }

      // Recessed glass and a light roof frame the equipment yard.
      const clinicBody = new THREE.Mesh(
        new THREE.BoxGeometry(5.6, 2.2, 2.4),
        new THREE.MeshStandardMaterial({ color: 0xb4ac9b, roughness: 0.74, metalness: 0.04 })
      );
      clinicBody.position.set(0.2, 1.1, -4.0);
      clinicBody.castShadow = true;
      clinicBody.receiveShadow = true;
      const glassFacade = new THREE.Mesh(
        new THREE.BoxGeometry(4.8, 1.3, 0.08),
        new THREE.MeshPhysicalMaterial({ color: 0x344953, roughness: 0.22, metalness: 0.35, clearcoat: 0.8 })
      );
      glassFacade.position.set(0.2, 1.15, -2.79);
      const roofCap = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.12, 2.6), new THREE.MeshStandardMaterial({ color: 0xbcb9a7, metalness: 0.2, roughness: 0.65 }));
      roofCap.position.set(0.2, 2.25, -4.0);
      roofCap.castShadow = true;
      scene.add(clinicBody, glassFacade, roofCap);

      // Inverter & Diesel Backup Station cleanly positioned at front-left & center
      const invMat = new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.7, roughness: 0.25 });
      const inverter = new THREE.Mesh(new THREE.BoxGeometry(0.85, 1.15, 0.65), invMat);
      inverter.position.set(0.2, 0.58, 2.2);
      inverter.castShadow = true;
      const genMat = new THREE.MeshStandardMaterial({ color: 0x9d713b, emissive: 0x000000, metalness: 0.32, roughness: 0.55 });
      const dieselGen = new THREE.Mesh(new THREE.BoxGeometry(1.45, 0.9, 0.85), genMat);
      dieselGen.position.set(-2.4, 0.45, 3.1);
      dieselGen.castShadow = true;
      scene.add(inverter, dieselGen);

      // Glowing Busbar Conduits + Animated Energy Pulses
      const conduits = [
        [new THREE.Vector3(-1.5, 0.08, 0.7), new THREE.Vector3(0.2, 0.08, 2.2)],
        [new THREE.Vector3(0.2, 0.08, 2.2), new THREE.Vector3(2.3, 0.08, 0.6)],
        [new THREE.Vector3(0.2, 0.08, 2.2), new THREE.Vector3(0.2, 0.08, -2.8)],
      ];
      conduits.forEach(([a, b]) => {
        scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color: 0x4fd1e0 })));
      });
      const pulseSpheres: THREE.Mesh[] = [];
      for (let i = 0; i < 14; i++) {
        const sp = new THREE.Mesh(new THREE.SphereGeometry(0.046, 10, 8), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
        scene.add(sp);
        pulseSpheres.push(sp);
      }

      const ag1 = createDetailedResearcher("#D48A28", 1.1, 2.3);
      const ag2 = createDetailedResearcher("#4FD1E0", -0.8, -1.6);
      scene.add(ag1, ag2);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        const rCol = Math.min(1, tp * 1.55);
        const gCol = Math.max(0.12, 0.9 - tp * 0.78);
        rackGlowMat.color.setRGB(rCol, gCol, 0.2);
        rackGlowMat.emissive.setRGB(rCol, gCol, 0.15);
        rackGlowMat.emissiveIntensity = 0.65 + 0.35 * Math.sin(t * 3.0) + tp * 0.4;

        const dieselOn = tp > 0.42 && tp < 0.60;
        genMat.emissive.setHex(dieselOn ? 0xff4500 : 0x000000);
        genMat.emissiveIntensity = dieselOn ? 0.8 + 0.4 * Math.sin(t * 16) : 0;

        pulseSpheres.forEach((sp, i) => {
          const p = (t * 0.5 + i / 14) % 1;
          const seg = conduits[i % conduits.length];
          sp.position.lerpVectors(seg[0], seg[1], p);
          sp.position.y = 0.14;
        });
      };
    } else if (sceneId === "ev_lab") {
      camera.position.set(5.2, 2.7, 7.6);
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(26, 26),
        new THREE.MeshStandardMaterial({ map: createConcreteFloorTexture("#4fd1e0"), roughness: 0.45, metalness: 0.35 })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      scene.add(floor);

      const ev = createFastbackEVMesh();
      scene.add(ev);

      // Glowing Structural Skateboard Battery Cells inside the chassis floor
      const packMat = new THREE.MeshStandardMaterial({ color: 0x10b981, emissive: 0x10b981, emissiveIntensity: 0.75, metalness: 0.5, roughness: 0.2 });
      const skateboard = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.18, 1.38), packMat);
      skateboard.position.y = 0.42;
      ev.add(skateboard);

      // Dual Electric Drive Units
      const motorMat = new THREE.MeshStandardMaterial({ color: 0xd48a28, metalness: 0.9, roughness: 0.18 });
      const mF = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.95, 24), motorMat);
      mF.rotation.x = Math.PI / 2;
      mF.position.set(-1.38, 0.45, 0);
      const mR = mF.clone();
      mR.position.set(1.38, 0.45, 0);
      ev.add(mF, mR);

      // Detailed Alloy Wheels with glowing brake calipers
      const wheels: THREE.Group[] = [];
      const tireMat = new THREE.MeshStandardMaterial({ color: 0x171717, roughness: 0.85 });
      const rimMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.92, roughness: 0.18 });
      const wheelCoords: Array<[number, number]> = [[-1.38, 0.95], [-1.38, -0.95], [1.38, 0.95], [1.38, -0.95]];
      wheelCoords.forEach(([wx, wz]) => {
        const wg = new THREE.Group();
        const tire = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.26, 28), tireMat);
        tire.rotation.x = Math.PI / 2;
        tire.castShadow = true;
        const rim = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.27, 12), rimMat);
        rim.rotation.x = Math.PI / 2;
        wg.add(tire, rim);
        wg.position.set(wx, 0.38, wz);
        ev.add(wg);
        wheels.push(wg);
      });

      // Continuous Glowing CFD Streamline Ribbons over the Fastback Profile!
      const flowDots: THREE.Mesh[] = [];
      for (let i = 0; i < 48; i++) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(0.042, 8, 8), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
        scene.add(dot);
        flowDots.push(dot);
      }
      scene.add(createDetailedResearcher("#4FD1E0", -2.9, 2.3), createDetailedResearcher("#D48A28", 2.9, 2.2));

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        wheels.forEach((w) => (w.rotation.z += 0.16));
        packMat.color.setRGB(0.12 + tp * 0.85, 0.9 - tp * 0.65, 0.35 - tp * 0.25);
        packMat.emissive.setRGB(0.12 + tp * 0.85, 0.9 - tp * 0.65, 0.2);
        flowDots.forEach((dot, i) => {
          const lane = (i % 6) - 2.5;
          const phase = (t * 1.45 + i * 0.17) % 1;
          const x = -4.2 + phase * 8.4;
          const arch = Math.exp(-0.22 * (x * x)) * 1.42;
          dot.position.set(x, 0.42 + arch + Math.abs(lane) * 0.05, lane * 0.32);
        });
      };
    } else if (sceneId === "euv_foundry") {
      camera.position.set(5.6, 4.4, 7.2);
      const floor = new THREE.Mesh(
        new THREE.PlaneGeometry(20, 20),
        new THREE.MeshStandardMaterial({ map: createConcreteFloorTexture("#4fd1e0"), roughness: 0.3, metalness: 0.55 })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      scene.add(floor);

      const gantry = new THREE.Mesh(
        new THREE.BoxGeometry(3.8, 3.6, 2.6),
        new THREE.MeshPhysicalMaterial({ color: 0x94a3b8, transparent: true, opacity: 0.18, roughness: 0.1, metalness: 0.7, clearcoat: 1 })
      );
      gantry.position.set(0, 1.85, 0);
      scene.add(gantry);

      const plasma = new THREE.Mesh(new THREE.SphereGeometry(0.24, 24, 24), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
      plasma.position.set(-1.3, 2.9, 0);
      scene.add(plasma);

      const mirrorPositions = [
        new THREE.Vector3(-1.3, 2.9, 0),
        new THREE.Vector3(0.9, 3.1, 0),
        new THREE.Vector3(-0.7, 2.1, 0),
        new THREE.Vector3(0.0, 0.42, 0),
      ];
      mirrorPositions.slice(1, 3).forEach((p, idx) => {
        const mir = new THREE.Mesh(
          new THREE.CylinderGeometry(0.44, 0.44, 0.08, 32),
          new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.98, roughness: 0.05 })
        );
        mir.position.copy(p);
        mir.rotation.z = idx === 0 ? -0.65 : 0.55;
        scene.add(mir);
      });
      scene.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(mirrorPositions), new THREE.LineBasicMaterial({ color: 0x4fd1e0 })));

      const waferStage = new THREE.Group();
      waferStage.position.set(0, 0.35, 0);
      const wafer = new THREE.Mesh(
        new THREE.CylinderGeometry(1.18, 1.18, 0.06, 48),
        new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.95, roughness: 0.1 })
      );
      waferStage.add(wafer);
      for (let r = -3; r <= 3; r++) {
        for (let c = -3; c <= 3; c++) {
          if (r * r + c * c <= 10) {
            const die = new THREE.Mesh(
              new THREE.BoxGeometry(0.22, 0.025, 0.22),
              new THREE.MeshBasicMaterial({ color: (r + c) % 5 === 0 ? 0xf87171 : 0x34d399 })
            );
            die.position.set(r * 0.28, 0.045, c * 0.28);
            waferStage.add(die);
          }
        }
      }
      scene.add(waferStage, createDetailedResearcher("#C75B17", 2.8, 1.9), createDetailedResearcher("#60A5FA", -2.8, 1.8));

      onTick = (t) => {
        plasma.scale.setScalar(1.0 + 0.24 * Math.sin(t * 18));
        waferStage.rotation.y = t * 0.45;
      };
    } else if (sceneId === "device_qual") {
      camera.position.set(5.2, 3.6, 6.4);
      const pad = new THREE.Mesh(
        new THREE.CylinderGeometry(3.4, 3.6, 0.16, 48),
        new THREE.MeshStandardMaterial({ color: 0x261a12, roughness: 0.7, metalness: 0.25 })
      );
      pad.position.y = -1.35;
      pad.receiveShadow = true;
      scene.add(pad);

      const phone = new THREE.Group();
      scene.add(phone);
      const frame = new THREE.Mesh(
        new THREE.BoxGeometry(1.85, 0.12, 3.45),
        new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.9, roughness: 0.2 })
      );
      frame.castShadow = true;
      const pcb = new THREE.Mesh(
        new THREE.BoxGeometry(1.58, 0.08, 2.95),
        new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.4, metalness: 0.3 })
      );
      pcb.position.y = 0.42;
      const battery = new THREE.Mesh(
        new THREE.BoxGeometry(1.18, 0.14, 1.65),
        new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.3 })
      );
      battery.position.set(0, 0.74, 0.45);
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(1.82, 0.05, 3.42),
        new THREE.MeshPhysicalMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.28, roughness: 0.06, clearcoat: 1 })
      );
      glass.position.y = 1.18;

      const bga = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.1, 0.65), new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.35 }));
      bga.position.set(-0.32, 0.52, -0.82);

      const hotspotMat = new THREE.MeshBasicMaterial({ color: 0xff3b00, transparent: true, opacity: 0.9 });
      const hotspot = new THREE.Mesh(new THREE.SphereGeometry(0.19, 20, 20), hotspotMat);
      hotspot.position.set(-0.62, 0.48, -1.12);

      const underfillRing = new THREE.Mesh(
        new THREE.BoxGeometry(0.76, 0.07, 0.76),
        new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.75 })
      );
      underfillRing.position.set(-0.32, 0.47, -0.82);
      phone.add(frame, pcb, battery, glass, bga, hotspot, underfillRing);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        const uf = stateRef.current.underfillEnabled;
        underfillRing.visible = Boolean(uf);
        phone.position.y = Math.abs(Math.sin(t * 2.2)) * 0.52 - 0.15;
        phone.rotation.z = Math.sin(t * 2.2) * 0.12;
        hotspotMat.color.setHex(uf ? 0x34d399 : 0xff3b00);
        hotspot.scale.setScalar((uf ? 0.55 : 0.95 + tp * 0.55) + 0.18 * Math.sin(t * 9));
      };
    } else if (sceneId === "quantum_atoms") {
      // Properly framed so BOTH MD box and Bloch sphere fit cleanly between HUD panels!
      camera.position.set(0, 2.8, 10.6);
      const boxWire = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(2.6, 2.6, 2.6)),
        new THREE.LineBasicMaterial({ color: 0xd48a28, transparent: true, opacity: 0.65 })
      );
      boxWire.position.x = -1.65;
      scene.add(boxWire);

      const atoms: THREE.Mesh[] = [];
      const atomMat = new THREE.MeshStandardMaterial({ color: 0x4fd1e0, emissive: 0x0e7490, emissiveIntensity: 0.65, roughness: 0.2, metalness: 0.5 });
      for (let i = 0; i < 25; i++) {
        const a = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 16), atomMat);
        scene.add(a);
        atoms.push(a);
      }

      const blochGroup = new THREE.Group();
      blochGroup.position.x = 1.65;
      const blochWire = new THREE.Mesh(
        new THREE.SphereGeometry(1.25, 28, 20),
        new THREE.MeshBasicMaterial({ color: 0xc084fc, wireframe: true, transparent: true, opacity: 0.34 })
      );
      const stateArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0.6, 0).normalize(), new THREE.Vector3(0, 0, 0), 1.2, 0x4fd1e0, 0.22, 0.12);
      blochGroup.add(blochWire, stateArrow);
      scene.add(blochGroup);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        const frames = (stateRef.current.activeResult?.series?.md_frames as number[][][] | undefined) || null;
        if (frames && frames.length > 0) {
          const fIdx = Math.floor((t * 8) % frames.length);
          const frame = frames[fIdx];
          const boxL = Number(stateRef.current.activeResult?.series?.box_L || 8.25);
          atoms.forEach((atom, i) => {
            const p = frame[i % frame.length];
            atom.position.set(
              -1.65 + ((p[0] / boxL) - 0.5) * 2.3,
              ((p[1] / boxL) - 0.5) * 2.3,
              Math.sin(t * 2 + i) * 0.75
            );
          });
        } else {
          atoms.forEach((atom, i) => {
            atom.position.set(
              -1.65 + Math.sin(t * 1.6 + i * 1.1) * 1.0,
              Math.cos(t * 1.9 + i * 0.7) * 1.0,
              Math.sin(t * 1.3 + i * 2.1) * 1.0
            );
          });
        }
        const decay = Math.exp(-tp * 2.5);
        const dir = new THREE.Vector3(Math.cos(t * 3.5) * decay, 1.0 - 0.7 * decay, Math.sin(t * 3.5) * decay).normalize();
        stateArrow.setDirection(dir);
        stateArrow.setLength(0.4 + 0.85 * decay, 0.2, 0.11);
      };
    } else if (sceneId === "wind_tunnel") {
      camera.position.set(0.4, 2.2, 8.6);
      const wing = createCamberedAirfoilMesh();
      scene.add(wing);

      const streamDots: THREE.Mesh[] = [];
      for (let i = 0; i < 54; i++) {
        const d = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 8), new THREE.MeshBasicMaterial({ color: 0x4fd1e0 }));
        scene.add(d);
        streamDots.push(d);
      }

      // Illustrative pulse and dielectric slab; this scene does not read solver field data.
      const slab = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 1.0, 1.4),
        new THREE.MeshPhysicalMaterial({ color: 0xd48a28, transparent: true, opacity: 0.22, roughness: 0.1 })
      );
      slab.position.set(1.1, -1.75, 0);
      scene.add(slab);

      const emPts = Array.from({ length: 64 }, (_, i) => new THREE.Vector3(-3.2 + i * 0.1, -1.75, 0));
      const emGeo = new THREE.BufferGeometry().setFromPoints(emPts);
      scene.add(new THREE.Line(emGeo, new THREE.LineBasicMaterial({ color: 0xd48a28 })));

      onTick = (t) => {
        const degrees = stateRef.current.aoaDeg;
        const aoaRad = ((Number.isFinite(degrees) ? degrees : 5.5) * Math.PI) / 180;
        wing.rotation.z = aoaRad;
        streamDots.forEach((d, i) => {
          const row = (i % 9) - 4;
          const p = (t * 1.3 + i * 0.11) % 1;
          const x = -3.8 + p * 7.6;
          const deflect = Math.exp(-0.3 * x * x) * (row >= 0 ? 0.45 : -0.3) - Math.max(0, x) * Math.sin(aoaRad) * 0.35;
          d.position.set(x, 0.25 + row * 0.34 + deflect, ((i % 6) - 2.5) * 0.52);
        });
        const posAttr = emGeo.getAttribute("position") as THREE.BufferAttribute;
        for (let i = 0; i < 64; i++) {
          const x = -3.2 + i * 0.1;
          const amp = x > 0.65 ? 0.22 : 0.44;
          posAttr.setY(i, -1.75 + Math.sin(x * 4.8 - t * 6.5) * amp);
        }
        posAttr.needsUpdate = true;
      };
    } else {
      // bio_health: Centered Bioreactor + Pulsing Hodgkin-Huxley Axon with zero HUD clipping!
      camera.position.set(0, 2.5, 10.6);
      const vessel = new THREE.Mesh(
        new THREE.CylinderGeometry(1.15, 1.15, 2.6, 36),
        new THREE.MeshPhysicalMaterial({ color: 0x34d399, transparent: true, opacity: 0.22, roughness: 0.08, clearcoat: 1 })
      );
      vessel.position.x = -1.55;
      const capTop = new THREE.Mesh(new THREE.CylinderGeometry(1.22, 1.22, 0.12, 36), new THREE.MeshStandardMaterial({ color: 0x94a3b8, metalness: 0.85, roughness: 0.2 }));
      capTop.position.set(-1.55, 1.34, 0);
      const capBot = capTop.clone();
      capBot.position.y = -1.34;
      scene.add(vessel, capTop, capBot);

      const bioSpheres: THREE.Mesh[] = [];
      for (let i = 0; i < 28; i++) {
        const s = new THREE.Mesh(
          new THREE.SphereGeometry(i < 8 ? 0.14 : 0.08, 14, 14),
          new THREE.MeshStandardMaterial({ color: i < 8 ? 0x34d399 : 0xd48a28, emissive: i < 8 ? 0x10b981 : 0xc75b17, emissiveIntensity: 0.65 })
        );
        scene.add(s);
        bioSpheres.push(s);
      }

      const axon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.14, 3.2, 24),
        new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.4 })
      );
      axon.rotation.z = Math.PI / 2;
      axon.position.set(1.65, 0.15, 0);
      const spikePulse = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 20, 20),
        new THREE.MeshBasicMaterial({ color: 0x4fd1e0, transparent: true, opacity: 0.9 })
      );
      scene.add(axon, spikePulse);

      onTick = (t) => {
        const tp = stateRef.current.timeProgress;
        bioSpheres.forEach((s, i) => {
          const ang = t * (0.8 + (i % 4) * 0.2) + i;
          const rad = 0.28 + (i % 5) * 0.15;
          s.position.set(-1.55 + Math.cos(ang) * rad, Math.sin(t + i) * 0.95, Math.sin(ang) * rad);
          if (i >= 8) {
            (s.material as THREE.MeshStandardMaterial).color.setHex(tp > (i - 8) / 20 ? 0x4fd1e0 : 0xd48a28);
          }
        });
        spikePulse.position.set(0.05 + ((t * 1.6) % 3.2), 0.15, 0);
      };
    }

    const defaultPos = isDistrict ? new THREE.Vector3(-48, 42, 74) : camera.position.clone();
    const defaultTarget = isDistrict ? new THREE.Vector3(36, 12, 8) : controls.target.clone();
    camControlsRef.current = { camera, controls, defaultPos, defaultTarget };

    // Waypoint jump helper for real district route landmarks
    if (jumpWaypointRef) {
      jumpWaypointRef.current = (idx: number) => {
        if (!districtCtrl) return;
        if (districtCtrl.getActiveBuildingInterior()) {
          districtCtrl.exitBuildingInterior();
          stateRef.current.onExitBuildingInterior?.();
        }
        const pose = districtCtrl.getWaypointPose(idx);
        if (!pose) return;
        camera.position.copy(pose.pos);
        const dir = pose.look.clone().sub(pose.pos).normalize();
        controls.target.copy(pose.pos).addScaledVector(dir, 3.2);
        controls.maxDistance = 5.0;
        controls.minDistance = 0.25;
        controls.update();
        stateRef.current.onStudioToast?.(`Jumped to ${pose.waypoint.label}`);
      };
    }

    if (enterBuildingRef) {
      enterBuildingRef.current = (b: BuildingFootprint | null) => {
        if (!districtCtrl) return;
        if (b === null) {
          const exitPose = districtCtrl.exitBuildingInterior();
          if (exitPose) {
            camera.position.copy(exitPose.pos);
            const dir = exitPose.look.clone().sub(exitPose.pos).normalize();
            controls.target.copy(exitPose.pos).addScaledVector(dir, 3.2);
            controls.maxDistance = 5.0;
            controls.minDistance = 0.25;
            controls.update();
            stateRef.current.onStudioToast?.("Exited building interior to street level");
          }
          return;
        }
        const pose = districtCtrl.enterBuildingInterior(b);
        if (!pose) return;
        camera.position.copy(pose.pos);
        const dir = pose.look.clone().sub(pose.pos).normalize();
        controls.target.copy(pose.pos).addScaledVector(dir, 3.0);
        controls.maxDistance = 4.5;
        controls.minDistance = 0.25;
        controls.update();
        stateRef.current.onStudioToast?.(`Entered ${pose.label}`);
      };
    }

    // In-Browser Continuous Walkthrough WebM Video Recorder (canvas.captureStream + MediaRecorder)
    let mediaRecorder: MediaRecorder | null = null;
    let recordingStream: MediaStream | null = null;
    let recordedChunks: Blob[] = [];
    let lastRecordingBase64: string | null = null;
    let finishedRecording: Promise<string | null> = Promise.resolve(null);
    const startWebmRecording = (autoDownload: boolean): boolean => {
      try {
        if (mediaRecorder && mediaRecorder.state === "recording") return true;
        if (recordingStream) return false;
        const stream = renderer.domElement.captureStream(24);
        recordingStream = stream;
        const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
          ? "video/webm;codecs=vp8"
          : MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
          ? "video/webm;codecs=vp9"
          : "video/webm";
        recordedChunks = [];
        lastRecordingBase64 = null;
        mediaRecorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3_500_000 });
        let finish!: (data: string | null) => void;
        finishedRecording = new Promise((resolve) => { finish = resolve; });
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recordedChunks.push(ev.data);
        };
        mediaRecorder.onstop = () => {
          stream.getTracks().forEach((track) => track.stop());
          const blob = new Blob(recordedChunks, { type: "video/webm" });
          const reader = new FileReader();
          reader.onloadend = () => {
            const b64 = typeof reader.result === "string" ? reader.result.split(",")[1] || null : null;
            if (recordingStream === stream) recordingStream = null;
            lastRecordingBase64 = b64;
            finish(b64);
          };
          reader.readAsDataURL(blob);
          if (autoDownload && blob.size > 0) {
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `ymir_world_${sceneId}_walkthrough.webm`;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 2500);
            stateRef.current.onStudioToast?.("Saved continuous WebM walkthrough recording");
          }
        };
        mediaRecorder.start(200);
        return true;
      } catch (err) {
        recordingStream?.getTracks().forEach((track) => track.stop());
        recordingStream = null;
        finishedRecording = Promise.resolve(null);
        stateRef.current.onStudioToast?.(`Recording unavailable: ${String(err)}`);
        return false;
      }
    };
    const stopWebmRecording = (): Promise<string | null> => {
      // Resolves on finalization, even for repeated calls made while stop is pending.
      if (mediaRecorder?.state === "recording") mediaRecorder.stop();
      return finishedRecording;
    };
    if (recordWalkthroughRef) {
      recordWalkthroughRef.current = (active: boolean) => {
        if (active) {
          const started = startWebmRecording(true);
          if (started) stateRef.current.onStudioToast?.("Recording continuous WebM walkthrough...");
          return started;
        }
        void stopWebmRecording();
        return false;
      };
    }

    if (exportGlbRef) {
      exportGlbRef.current = () => {
        const exporter = new GLTFExporter();
        const prevStar = starPoints ? starPoints.visible : false;
        const prevWeather = weatherPoints.visible;
        if (starPoints) starPoints.visible = false;
        weatherPoints.visible = false;
        exporter.parse(
          scene,
          (result) => {
            if (starPoints) starPoints.visible = prevStar;
            weatherPoints.visible = prevWeather;
            if (result instanceof ArrayBuffer) {
              const blob = new Blob([result], { type: "model/gltf-binary" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `ymir_world_${sceneId}.glb`;
              a.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1500);
              stateRef.current.onStudioToast?.(`Exported ymir_world_${sceneId}.glb for Unreal Engine 5 / Blender`);
            }
          },
          (err) => {
            if (starPoints) starPoints.visible = prevStar;
            weatherPoints.visible = prevWeather;
            stateRef.current.onStudioToast?.(`GLB export error: ${String(err)}`);
          },
          { binary: true, onlyVisible: true }
        );
      };
    }

    const keys = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      const k = e.key.toLowerCase();
      if (k === "f" && !e.repeat) {
        stateRef.current.onToggleWalkMode?.();
        return;
      }
      if (k === "v" && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        stateRef.current.onToggleDriveMode?.();
        return;
      }
      if (stateRef.current.driveMode && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (k === "c") {
          stateRef.current.onToggleDriveCam?.();
          return;
        }
        if (k === "l") {
          stateRef.current.onToggleHeadlights?.();
          return;
        }
        if (k === "h") {
          districtCtrl?.triggerHorn();
          stateRef.current.onStudioToast?.("EV Horn [H]");
          return;
        }
      }
      if (k === " " && stateRef.current.driveMode) {
        e.preventDefault();
      }
      if (e.key === "Escape" && !e.repeat && districtCtrl?.getActiveBuildingInterior()) {
        const exitPose = districtCtrl.exitBuildingInterior();
        stateRef.current.onExitBuildingInterior?.();
        if (exitPose) {
          camera.position.copy(exitPose.pos);
          const dir = exitPose.look.clone().sub(exitPose.pos).normalize();
          controls.target.copy(exitPose.pos).addScaledVector(dir, 3.2);
          controls.maxDistance = 5.0;
          controls.minDistance = 0.25;
          controls.update();
          stateRef.current.onStudioToast?.("Exited building interior to street level");
        }
        return;
      }
      if (k === "e" && !e.repeat && districtCtrl) {
        const near = districtCtrl.getNearestStation(camera.position, 28.0);
        if (near) {
          stateRef.current.onInspectStation?.(near);
        } else {
          stateRef.current.onStudioToast?.("Walk closer to a highlighted Plaza Station to inspect (or click it directly)");
        }
        return;
      }
      keys.add(k);
    };
    const onKeyUp = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const onClick = (e: MouseEvent) => {
      const stationTargets = districtCtrl ? districtCtrl.getStationClickables() : [];
      if (clickableMeshes.length === 0 && !clickableEarthSphere && stationTargets.length === 0) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      if (stationTargets.length > 0) {
        const sHits = raycaster.intersectObjects(stationTargets.map((s) => s.mesh), true);
        if (sHits.length > 0) {
          const hitObj = sHits[0].object;
          const matched = stationTargets.find((s) => s.mesh === hitObj);
          if (matched) {
            stateRef.current.onInspectStation?.(matched.station);
            return;
          }
        }
      }

      if (districtCtrl) {
        const eqKind = districtCtrl.pickInteriorEquipmentAtRay(raycaster);
        if (eqKind) {
          stateRef.current.onTriggerBuildingEquipment?.(eqKind);
          return;
        }
      }

      if (districtCtrl && stateRef.current.onInspectBuilding) {
        const bHit = districtCtrl.pickBuildingAtRay(raycaster);
        if (bHit) {
          stateRef.current.onInspectBuilding(bHit);
          return;
        }
      }

      if (clickableMeshes.length > 0) {
        const hits = raycaster.intersectObjects(clickableMeshes.map((c) => c.mesh));
        if (hits.length > 0) {
          const found = clickableMeshes.find((c) => c.mesh === hits[0].object);
          if (found) {
            onSelectLocation(found.locId);
            return;
          }
        }
      }
      if (clickableEarthSphere && stateRef.current.onPickGlobeCoords) {
        const gHits = raycaster.intersectObject(clickableEarthSphere.mesh);
        if (gHits.length > 0) {
          const localPt = clickableEarthSphere.mesh.worldToLocal(gHits[0].point.clone());
          const r = localPt.length() || clickableEarthSphere.radius;
          const phi = Math.acos(THREE.MathUtils.clamp(localPt.y / r, -1, 1));
          let theta = Math.atan2(localPt.z, -localPt.x);
          if (theta < 0) theta += Math.PI * 2;
          const lat = 90 - (phi * 180) / Math.PI;
          let lon = (theta * 180) / Math.PI - 180;
          if (lon > 180) lon -= 360;
          if (lon < -180) lon += 360;
          stateRef.current.onPickGlobeCoords(Number(lat.toFixed(4)), Number(lon.toFixed(4)));
        }
      }
    };
    renderer.domElement.addEventListener("click", onClick);

    const onResize = () => {
      if (!el) return;
      camera.aspect = el.clientWidth / el.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(el.clientWidth, el.clientHeight);
      composer?.setSize(el.clientWidth, el.clientHeight);
    };
    window.addEventListener("resize", onResize);

    let rafId = 0;
    const clock = new THREE.Clock();
    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();
    const splinePos = new THREE.Vector3();
    const splineLook = new THREE.Vector3();
    const dayFogColor = new THREE.Color(0xaabcc0);
    const dustFogColor = new THREE.Color(0xc5a882);
    const duskFogColor = new THREE.Color(0xc7895c);
    const nightFogColor = new THREE.Color(0x0b1220);
    const workColor = new THREE.Color();

    // Auto-walkthrough spline & footstep phase state
    let autoWalkProgress = 0;
    let wasAutoWalk = false;
    let lastStrideSign = 1;
    let stridePhase = 0;

    // Real hardware FPS & frame-time ring buffer (for honest live HUD + benchmark logging)
    const frameTimesMs: number[] = [];
    let lastPerfEmit = 0;
    let lastDrsAdjustMs = performance.now();
    let shadowDirtyFrames = isDistrict ? 2 : 0;
    let lastBakedSunHour = -999;
    let lastBakedInteriorLabel: string | null | undefined = undefined;
    let latestMetrics: PerfMetrics = {
      fps: 0,
      avgFps: 0,
      p1LowFps: 0,
      frameTimeMs: 0,
      drawCalls: 0,
      triangles: 0,
      rendererName: gpuRendererName,
      audioSummary: "",
      cpuComputeSummary: "",
      walkProgressPct: 0,
      nearbyStationId: null,
      interiorLabel: null,
      vehicleTelemetry: null,
    };

    // Expose clean automation & benchmark bridge on window.__ymirWorld
    const wAny = window as unknown as Record<string, unknown>;
    wAny.__ymirWorld = {
      getTelemetry: () => ({
        ...latestMetrics,
        cameraPos: [
          Number(camera.position.x.toFixed(2)),
          Number(camera.position.y.toFixed(2)),
          Number(camera.position.z.toFixed(2)),
        ],
        controlsTarget: [
          Number(controls.target.x.toFixed(2)),
          Number(controls.target.y.toFixed(2)),
          Number(controls.target.z.toFixed(2)),
        ],
        sceneId,
        districtId: stateRef.current.siteTwin?.district_id ?? null,
        buildingCount: stateRef.current.siteTwin?.building_count ?? 0,
        roadCount: stateRef.current.siteTwin?.road_count ?? 0,
      }),
      setCameraPose: (px: number, py: number, pz: number, lx: number, ly: number, lz: number) => {
        // Place controls.target cleanly 3m along the exact look ray so OrbitControls never clamps camera position!
        const pos = new THREE.Vector3(px, py, pz);
        const look = new THREE.Vector3(lx, ly, lz);
        const dir = look.clone().sub(pos);
        const dist = dir.length();
        if (dist > 1e-4) dir.divideScalar(dist);
        else dir.set(0, 0, -1);
        camera.position.copy(pos);
        controls.target.copy(pos).addScaledVector(dir, Math.min(3.0, Math.max(1.0, dist)));
        controls.minPolarAngle = Math.PI * 0.08;
        controls.maxPolarAngle = Math.PI * 0.90;
        controls.update();
      },
      jumpWaypoint: (idx: number) => jumpWaypointRef?.current?.(idx),
      setAutoWalkProgress: (u: number) => {
        autoWalkProgress = THREE.MathUtils.clamp(u, 0, 1);
        if (districtCtrl) {
          districtCtrl.getWalkSplinePose(autoWalkProgress, splinePos, splineLook);
          camera.position.copy(splinePos);
          const dir = splineLook.clone().sub(splinePos).normalize();
          controls.target.copy(splinePos).addScaledVector(dir, 3.0);
          controls.update();
        }
      },
      startRecording: () => startWebmRecording(false),
      stopRecording: () => stopWebmRecording(),
      getRecordingChunkCount: () => recordedChunks.length,
      getRecordingBase64: () => lastRecordingBase64,
      resetPerfStats: () => {
        frameTimesMs.length = 0;
      },
      selectAndEnterBuilding: (idx = 0) => {
        const list = stateRef.current.siteTwin?.buildings || [];
        const b = list[idx];
        if (!b || !districtCtrl) return false;
        stateRef.current.onInspectBuilding?.(b);
        const pose = districtCtrl.enterBuildingInterior(b);
        if (!pose) return false;
        camera.position.copy(pose.pos);
        const dir = pose.look.clone().sub(pose.pos).normalize();
        controls.target.copy(pose.pos).addScaledVector(dir, 3.0);
        controls.maxDistance = 4.5;
        controls.minDistance = 0.25;
        controls.update();
        return true;
      },
    };

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const rawDt = clock.getDelta();
      if (typeof document !== "undefined" && document.hidden) return;
      const dt = Math.min(rawDt, 0.05);
      const t = clock.elapsedTime;
      const st = stateRef.current;

      // Track real wall-clock frame times for honest FPS measurement
      if (rawDt > 0.0005 && rawDt < 1.0) {
        frameTimesMs.push(rawDt * 1000);
        if (frameTimesMs.length > 120) frameTimesMs.shift();
      }

      // 1. Dynamic Day / Night Solar Elevation & Atmosphere Lighting (non-district scenes)
      if (sceneId !== "earth" && !isDistrict) {
        const hr = st.sunHour ?? 13.5;
        const sunAngle = ((hr - 6.0) / 12.0) * Math.PI;
        const elev = Math.sin(sunAngle);
        const daylight = THREE.MathUtils.clamp((elev + 0.12) / 1.12, 0, 1);
        const twilight = Math.exp(-Math.pow((elev - 0.06) / 0.24, 2));

        const sunR = 16.0;
        sun.position.set(
          -Math.cos(sunAngle) * sunR,
          Math.max(1.8, elev * sunR + 2.5),
          8.5 + Math.sin(sunAngle) * 3.5
        );

        if (outdoorCampus) {
          sun.intensity = 0.28 + daylight * 2.45;
          hemi.intensity = 0.22 + daylight * 0.72;
          cyanRim.intensity = 0.18 + (1 - daylight) * 0.48;
          scene.backgroundIntensity = 0.12 + daylight * 0.88;
          scene.environmentIntensity = 0.16 + daylight * 0.42;
          renderer.toneMappingExposure = 0.86 + daylight * 0.20;
          sun.color.setRGB(
            1.0 - (1 - daylight) * 0.35 + twilight * 0.15,
            0.76 + daylight * 0.16 - twilight * 0.18,
            0.62 + daylight * 0.18 - twilight * 0.28 + (1 - daylight) * 0.3
          );
          if (scene.fog instanceof THREE.Fog) {
            const baseDay = weatherKind === "dust" && st.weatherEnabled ? dustFogColor : dayFogColor;
            workColor.copy(nightFogColor).lerp(baseDay, daylight).lerp(duskFogColor, twilight * 0.55);
            scene.fog.color.copy(workColor);
          }
        } else {
          sun.intensity = 0.8 + daylight * 1.85;
          hemi.intensity = 0.35 + daylight * 0.38;
        }
      }

      // 2. Dynamic Earth Climate Weather Particles (non-district lab scenes)
      const showWeather = Boolean(st.weatherEnabled) && sceneId !== "earth" && !isDistrict;
      weatherPoints.visible = showWeather;
      if (showWeather) {
        const posAttr = weatherGeo.getAttribute("position") as THREE.BufferAttribute;
        const arr = posAttr.array as Float32Array;
        const wind = (st.selectedLocation?.wind_speed_m_s ?? 3.5) * 0.35;
        for (let i = 0; i < weatherCount; i++) {
          const idx = i * 3;
          if (weatherKind === "rain") {
            arr[idx] += wind * dt * 1.1;
            arr[idx + 1] -= 13.5 * dt;
          } else if (weatherKind === "dust") {
            arr[idx] += (wind * 2.4 + 1.2) * dt;
            arr[idx + 1] += Math.sin(t * 1.6 + i) * 0.22 * dt - 0.18 * dt;
            arr[idx + 2] += Math.cos(t * 0.9 + i) * 0.45 * dt;
          } else if (weatherKind === "snow") {
            arr[idx] += (wind * 0.6 + Math.sin(t + i) * 0.3) * dt;
            arr[idx + 1] -= 1.45 * dt;
          } else {
            arr[idx] += wind * 0.22 * dt;
            arr[idx + 1] += Math.sin(t * 0.8 + i) * 0.08 * dt;
          }
          if (arr[idx + 1] < 0.05) arr[idx + 1] = 10.5;
          if (arr[idx + 1] > 11.2) arr[idx + 1] = 0.2;
          if (arr[idx] > 12) arr[idx] = -12;
          if (arr[idx] < -12) arr[idx] = 12;
          if (arr[idx + 2] > 12) arr[idx + 2] = -12;
          if (arr[idx + 2] < -12) arr[idx + 2] = 12;
        }
        posAttr.needsUpdate = true;
      }

      // 3. Camera Navigation: Continuous Guided Walkthrough Spline OR Manual Eye-Level Walk / Orbit
      const effWeatherNow = isDistrict && st.siteTwin
        ? resolveEffectiveWeather(
            st.weatherOverride || "auto",
            st.siteTwin.ambient_temp_C,
            st.siteTwin.relative_humidity_pct,
            st.selectedLocation?.dust_soiling_loss_pct ?? 2.0,
            st.siteTwin.precipitation_mm ?? 0
          )
        : "clear";
      const isWetNow = Boolean(st.weatherEnabled) && effWeatherNow === "rain";
      const interiorLabelNow = districtCtrl ? districtCtrl.isInsideBuilding(camera.position) : null;
      const outdoorWetStep = isWetNow && !interiorLabelNow;

      let latestDriveTel = districtCtrl ? districtCtrl.getVehicleTelemetry(false) : null;
      if (isDistrict && districtCtrl && st.driveMode) {
        wasAutoWalk = false;
        const throttle = keys.has("w") || keys.has("arrowup") ? 1 : 0;
        const brake = keys.has("s") || keys.has("arrowdown") ? 1 : 0;
        const steer = (keys.has("a") || keys.has("arrowleft") ? 1 : 0) - (keys.has("d") || keys.has("arrowright") ? 1 : 0);
        const handbrake = keys.has(" ");
        latestDriveTel = districtCtrl.updateDriveVehicle({
          dt,
          throttle,
          brake,
          steer,
          handbrake,
          weather: effWeatherNow,
          sunHour: st.sunHour ?? 13.5,
          cameraView: st.driveCamView || "chase",
          headlightsOn: Boolean(st.headlightsOn),
          camera,
          controls,
        });
      } else if (isDistrict && districtCtrl && st.autoWalk) {
        if (!wasAutoWalk) {
          autoWalkProgress = 0;
          wasAutoWalk = true;
        }
        // ~20 seconds continuous ground-level eye-level walkthrough along the 260m Embarcadero route
        autoWalkProgress = Math.min(1.0, autoWalkProgress + dt / 20.0);
        districtCtrl.getWalkSplinePose(autoWalkProgress, splinePos, splineLook);
        camera.position.copy(splinePos);
        const lookDir = splineLook.clone().sub(splinePos).normalize();
        controls.target.copy(splinePos).addScaledVector(lookDir, 3.2);

        stridePhase += dt * 7.8;
        const sSign = Math.sin(stridePhase) >= 0 ? 1 : -1;
        if (sSign !== lastStrideSign) {
          lastStrideSign = sSign;
          districtCtrl.triggerFootstep(outdoorWetStep);
        }
        if (autoWalkProgress >= 1.0) {
          wasAutoWalk = false;
          st.onAutoWalkEnd?.();
        }
      } else {
        wasAutoWalk = false;
        const isWalk = Boolean(st.walkMode) && sceneId !== "earth";
        const sprint = keys.has("shift") ? 1.85 : 1.0;
        const baseSpeed = isDistrict ? (isWalk ? 4.4 : 26.0) : (isWalk ? 3.8 : 5.5);
        const moveSpeed = baseSpeed * sprint * dt;
        if (keys.size > 0) {
          camera.getWorldDirection(forward);
          if (isWalk) {
            forward.y = 0;
            if (forward.lengthSq() > 1e-6) forward.normalize();
          }
          right.crossVectors(forward, camera.up).normalize();
          const prevX = camera.position.x;
          const prevZ = camera.position.z;
          let moved = false;
          if (keys.has("w") || keys.has("arrowup")) {
            camera.position.addScaledVector(forward, moveSpeed);
            controls.target.addScaledVector(forward, moveSpeed);
            moved = true;
          }
          if (keys.has("s") || keys.has("arrowdown")) {
            camera.position.addScaledVector(forward, -moveSpeed);
            controls.target.addScaledVector(forward, -moveSpeed);
            moved = true;
          }
          if (keys.has("a") || keys.has("arrowleft")) {
            camera.position.addScaledVector(right, -moveSpeed);
            controls.target.addScaledVector(right, -moveSpeed);
            moved = true;
          }
          if (keys.has("d") || keys.has("arrowright")) {
            camera.position.addScaledVector(right, moveSpeed);
            controls.target.addScaledVector(right, moveSpeed);
            moved = true;
          }
          if (isWalk && moved) {
            if (isDistrict && districtCtrl) {
              const [rx, rz] = districtCtrl.resolveWalkCollision(camera.position.x, camera.position.z, prevX, prevZ);
              const dx = rx - camera.position.x;
              const dz = rz - camera.position.z;
              camera.position.x = rx;
              camera.position.z = rz;
              controls.target.x += dx;
              controls.target.z += dz;
            }
            stridePhase += dt * 8.6 * sprint;
            const sWave = Math.sin(stridePhase);
            const sSign = sWave >= 0 ? 1 : -1;
            if (sSign !== lastStrideSign) {
              lastStrideSign = sSign;
              districtCtrl?.triggerFootstep(outdoorWetStep);
            }
            const bob = sWave * 0.032;
            const groundY = isDistrict && districtCtrl ? districtCtrl.sampleWalkFloorY(camera.position.x, camera.position.z) : 0;
            const prevY = camera.position.y;
            camera.position.y = groundY + 1.65 + bob;
            controls.target.y += camera.position.y - prevY;
          }
        }
      }

      onTick(t, dt);
      controls.update();

      if (isDistrict) {
        const curSun = st.sunHour ?? 13.5;
        if (
          shadowDirtyFrames > 0 ||
          Math.abs(curSun - lastBakedSunHour) >= 0.025 ||
          interiorLabelNow !== lastBakedInteriorLabel
        ) {
          renderer.shadowMap.needsUpdate = true;
          shadowDirtyFrames = Math.max(0, shadowDirtyFrames - 1);
          lastBakedSunHour = curSun;
          lastBakedInteriorLabel = interiorLabelNow;
        }
        renderer.render(scene, camera);
      } else if (composer) {
        composer.render();
      } else {
        renderer.render(scene, camera);
      }

      // Emit real measured FPS & Adaptive Resolution Scaling (DRS) every 500ms without React frame jitter
      const nowPerf = performance.now();
      if (isDistrict && nowPerf - lastDrsAdjustMs > 3000 && frameTimesMs.length >= 24) {
        const avgWindowMs = frameTimesMs.reduce((a, b) => a + b, 0) / frameTimesMs.length;
        const ceilingDpr = Math.min(window.devicePixelRatio || 1, 1.0);
        if (avgWindowMs > 38 && currentDpr > 0.75) {
          currentDpr = Math.max(0.75, Number((currentDpr - 0.08).toFixed(2)));
          renderer.setPixelRatio(currentDpr);
        } else if (avgWindowMs < 18 && currentDpr < ceilingDpr) {
          currentDpr = Math.min(ceilingDpr, Number((currentDpr + 0.08).toFixed(2)));
          renderer.setPixelRatio(currentDpr);
        }
        lastDrsAdjustMs = nowPerf;
      }
      const emitIntervalMs = st.driveMode ? 200 : 500;
      if (nowPerf - lastPerfEmit > emitIntervalMs && frameTimesMs.length > 0) {
        lastPerfEmit = nowPerf;
        const avgMs = frameTimesMs.reduce((a, b) => a + b, 0) / frameTimesMs.length;
        const sorted = [...frameTimesMs].sort((a, b) => b - a);
        const p1Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.05))] || avgMs;
        const lastMs = frameTimesMs[frameTimesMs.length - 1] || avgMs;
        const nearSt = districtCtrl ? districtCtrl.getNearestStation(camera.position, 28.0) : null;
        latestMetrics = {
          fps: Math.round(1000 / Math.max(1, lastMs)),
          avgFps: Number((1000 / Math.max(1, avgMs)).toFixed(1)),
          p1LowFps: Number((1000 / Math.max(1, p1Ms)).toFixed(1)),
          frameTimeMs: Number(avgMs.toFixed(1)),
          drawCalls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          rendererName: gpuRendererName,
          audioSummary: districtCtrl ? districtCtrl.getAudioSummary() : "",
          cpuComputeSummary: districtCtrl ? districtCtrl.getCpuComputeSummary() : "",
          walkProgressPct: Math.round(autoWalkProgress * 100),
          nearbyStationId: nearSt?.id ?? null,
          interiorLabel: interiorLabelNow,
          vehicleTelemetry: latestDriveTel,
        };
        st.onPerfUpdate?.(latestMetrics);
      }
    };
    animate();

    return () => {
      cancelAnimationFrame(rafId);
      const hadRecording = recordingStream !== null;
      void stopWebmRecording();
      if (hadRecording) onRecordingEnded?.();
      recordingStream?.getTracks().forEach((track) => track.stop());
      recordingStream = null;
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
      renderer.domElement.removeEventListener("click", onClick);
      disposed = true;
      camControlsRef.current = null;
      customGroupRef.current = null;
      districtRef.current = null;
      applyCivilBeamRef.current = null;
      if (focusCivilBeamRef) focusCivilBeamRef.current = null;
      civilBeamScene?.dispose();
      if (exportGlbRef) exportGlbRef.current = null;
      if (jumpWaypointRef) jumpWaypointRef.current = null;
      if (enterBuildingRef) enterBuildingRef.current = null;
      if (recordWalkthroughRef) recordWalkthroughRef.current = null;
      districtCtrl?.dispose();
      sun.shadow.dispose();
      if (isDistrict) disposeImportedModels(customGroup);
      if (starPoints) {
        starGeo.dispose();
        (starPoints.material as THREE.PointsMaterial).dispose();
      }
      weatherGeo.dispose();
      weatherMat.dispose();
      controls.dispose();
      disposeCampus?.();
      bloom?.dispose();
      outputPass?.dispose();
      composer?.dispose();
      sky?.dispose();
      environment.dispose();
      pmrem.dispose();
      delete wAny.__ymirWorld;
      if (isDistrict) {
        renderer.renderLists.dispose();
        renderer.domElement.style.visibility = "hidden";
      } else {
        renderer.dispose();
        renderer.domElement.remove();
      }
    };
  }, [sceneRebuildKey]);

  // The district canvas belongs to the viewport, not to an individual district.
  // Declared after the scene effect so that scene/recording cleanup runs first.
  const ownsDistrictRenderer = sceneId === "real_earth";
  useEffect(() => {
    if (!ownsDistrictRenderer) return;
    return () => {
      const renderer = districtRendererRef.current;
      districtRendererRef.current = null;
      if (!renderer) return;
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [ownsDistrictRenderer]);

  useEffect(() => { applyCivilBeamRef.current?.(civilBeam); }, [civilBeam, sceneRebuildKey]);

  // Sync live 3D HRTF Spatial Audio enabled state cleanly without rebuilding scene
  useEffect(() => {
    districtRef.current?.setAudioEnabled(Boolean(audioEnabled));
  }, [audioEnabled]);

  // Smooth Drive Mode camera framing & step-out pose beside parked EV
  useEffect(() => {
    const cc = camControlsRef.current;
    if (!cc || sceneId !== "real_earth" || !districtRef.current) {
      wasDrivingRef.current = false;
      return;
    }
    if (driveMode) {
      wasDrivingRef.current = true;
      if (districtRef.current?.getActiveBuildingInterior()) {
        districtRef.current.exitBuildingInterior();
        stateRef.current.onExitBuildingInterior?.();
      }
      cc.controls.maxDistance = 24.0;
      cc.controls.minDistance = 2.0;
    } else if (wasDrivingRef.current) {
      wasDrivingRef.current = false;
      if (stateRef.current.walkMode) {
        const exitPose = districtRef.current.getVehicleExitPose();
        cc.camera.position.copy(exitPose.pos);
        const dir = exitPose.look.clone().sub(exitPose.pos).normalize();
        cc.controls.target.copy(exitPose.pos).addScaledVector(dir, 3.2);
        cc.controls.maxDistance = 5.0;
        cc.controls.minDistance = 0.25;
      } else {
        cc.controls.maxDistance = 320;
        cc.controls.minDistance = 0.35;
      }
      cc.controls.update();
    }
  }, [driveMode, sceneId]);

  // Smooth First-Person Lab / District Eye-Level Walk Mode toggle (without rebuilding Three.js scene)
  useEffect(() => {
    const cc = camControlsRef.current;
    if (!cc || sceneId === "earth" || stateRef.current.driveMode) return;
    if (walkMode) {
      if (sceneId === "real_earth" && districtRef.current) {
        const start = districtRef.current.getDefaultWalkStart();
        cc.camera.position.copy(start.pos);
        const dir = start.look.clone().sub(start.pos).normalize();
        cc.controls.target.copy(start.pos).addScaledVector(dir, 3.2);
        cc.controls.maxDistance = 5.0;
        cc.controls.minDistance = 0.25;
      } else {
        cc.camera.position.set(sceneId === "microgrid" ? 0.8 : 0.0, 1.65, sceneId === "microgrid" ? 5.6 : 4.6);
        cc.controls.target.set(sceneId === "microgrid" ? 0.4 : 0.0, 1.45, sceneId === "microgrid" ? 3.8 : 2.8);
        cc.controls.maxDistance = 4.5;
        cc.controls.minDistance = 0.25;
      }
      cc.controls.update();
    } else {
      cc.camera.position.copy(cc.defaultPos);
      cc.controls.target.copy(cc.defaultTarget);
      cc.controls.maxDistance = sceneId === "real_earth" ? 320 : 36;
      cc.controls.minDistance = 0.35;
      cc.controls.update();
    }
  }, [walkMode, sceneId]);

  // Custom .GLB / .GLTF 3D Asset Loader (auto-scaled & grounded in the live scene!)
  useEffect(() => {
    const grp = customGroupRef.current;
    if (!grp) return;
    disposeImportedModels(grp);
    if (!customModelUrl) return;

    let cancelled = false;
    const loader = new GLTFLoader();
    loader.load(
      customModelUrl,
      (gltf) => {
        if (cancelled) {
          disposeImportedModels(gltf.scene);
          return;
        }
        const model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z, 0.01);
        const scale = 2.6 / maxDim;
        model.scale.setScalar(scale);
        model.position.set(
          -center.x * scale + (sceneId === "microgrid" ? 0.0 : 0.0),
          -box.min.y * scale + 0.02,
          -center.z * scale + (sceneId === "microgrid" ? 3.2 : 1.6)
        );
        model.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        grp.add(model);
        stateRef.current.onStudioToast?.("Loaded custom 3D .GLB/.GLTF asset into live Ymir World viewport");
      },
      undefined,
      (err) => {
        if (!cancelled) {
          stateRef.current.onStudioToast?.(`Could not load 3D model: ${String(err)}`);
        }
      }
    );
    return () => {
      cancelled = true;
    };
  }, [customModelUrl, sceneId, sceneRebuildKey]);

  return <div ref={containerRef} className="viewport-layer" />;
};

import * as THREE from "three";
import type { PackRunResult } from "../types";
import type { DistrictSceneController } from "./realDistrictScene";

export interface CivilBeamState {
  locationId: string;
  districtId: string | null;
  revision: string;
  heightM: number;
  result: null | {
    runId: string;
    contextId: string | undefined;
    deflectionMm: number;
    xM: number[];
    profileMm: number[];
  };
}
export const LENGTH_M = 1.2;
export const THICKNESS_M = 0.025;
export const DEFAULT_HEIGHT_M = 0.12;
export const DEFLECTION_GAIN = 100;
const ELEVATION_M = 1.35;

export const BEAM_PILOTS: Readonly<Record<string, { locationId: string; label: string }>> = {
  london_southbank: { locationId: "london", label: "London South Bank" },
  lagos_victoria_island: { locationId: "lagos", label: "Lagos Victoria Island" },
};

export function beamRevision(locationId: string, heightM: number) {
  return `beam-v1:${locationId}:h${Math.round(heightM * 1000)}mm`;
}

// Old/mismatched backend or missing curve must never be drawn as current proof.
export function bindBeamResult(
  fea: PackRunResult, heightM: number, contextId?: string,
): NonNullable<CivilBeamState["result"]> {
  if (fea.inputs.height_m !== heightM || fea.inputs.length_m !== LENGTH_M ||
      fea.inputs.thickness_m !== THICKNESS_M || fea.inputs.material_id !== "al6061_frame")
    throw new Error("This solver result doesn't match the test beam dimensions.");
  const x = fea.series.x_profile_m;
  const y = fea.series.deflection_profile_mm;
  const tip = fea.claims[0];
  if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length || x.length < 2 || x.length > 128 ||
      x[0] !== 0 || x[x.length - 1] !== LENGTH_M ||
      x.some((v, i) => typeof v !== "number" || !Number.isFinite(v) || (i > 0 && v <= x[i - 1])) ||
      y.some(v => typeof v !== "number" || !Number.isFinite(v)) ||
      tip?.quantity.unit !== "mm" || !Number.isFinite(tip.quantity.value))
    throw new Error("This solver result has no usable beam deflection profile.");
  return { runId: fea.run_id, contextId, deflectionMm: tip.quantity.value, xM: x, profileMm: y };
}

export function createCivilBeam(scene: THREE.Scene, district: DistrictSceneController, host: HTMLElement) {
  const group = new THREE.Group();
  group.name = "District test beam (synthetic object)";
  const start = district.getDefaultWalkStart();
  const dir = start.look.clone().sub(start.pos).setY(0).normalize();
  if (dir.lengthSq() === 0) dir.set(0, 0, 1);
  const sideways = new THREE.Vector3(dir.z, 0, -dir.x);
  // Find a locally clear spot in this district's metre frame. Check the
  // approach and the complete beam span against the existing walk geometry.
  let origin: THREE.Vector3 | undefined;
  const open = (p: THREE.Vector3) => {
    const [x, z] = district.resolveWalkCollision(p.x, p.z, start.pos.x, start.pos.z);
    return Math.hypot(p.x - x, p.z - z) <= 0.01;
  };
  for (const [forward, offset] of [[4, 0.8], [4, -1.4], [3, 0], [2.5, -1], [2.5, 0.5]]) {
    const p = start.pos.clone().addScaledVector(dir, forward).addScaledVector(sideways, offset);
    const check = [p.clone().lerp(start.pos, 0.5), p.clone().addScaledVector(sideways, -0.18), p,
      p.clone().addScaledVector(sideways, LENGTH_M / 2), p.clone().addScaledVector(sideways, LENGTH_M)];
    if (!check.every(open)) continue;
    const floor = check.slice(1).map(v => district.sampleTerrainY(v.x, v.z));
    if (!floor.every(Number.isFinite) || Math.max(...floor) - Math.min(...floor) > 0.2) continue;
    p.y = district.sampleTerrainY(p.x, p.z) + 0.12;
    origin = p;
    break;
  }
  if (!origin) return null;
  scene.add(group);
  group.position.copy(origin);
  group.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), sideways);

  function clear() {
    group.traverse(o => {
      if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
    group.clear();
    delete host.dataset.civilMeshRevision;
    delete host.dataset.civilMeshDrawn;
    delete host.dataset.civilMeshHeightMm;
    delete host.dataset.civilMeshRun;
    delete host.dataset.civilMeshCurveTipM;
    delete host.dataset.civilMeshContext;
    delete host.dataset.civilMeshDistrict;
    delete host.dataset.civilMeshOriginM;
  }
  function apply(state: CivilBeamState | null) {
    clear();
    if (!state) return;
    const { heightM, result } = state;
    const stand = new THREE.Mesh(new THREE.BoxGeometry(0.18, ELEVATION_M, 0.18),
      new THREE.MeshLambertMaterial({ color: 0x464956 }));
    stand.position.set(-0.09, ELEVATION_M / 2, 0);
    const base = new THREE.Mesh(new THREE.BoxGeometry(LENGTH_M, heightM, THICKNESS_M),
      new THREE.MeshBasicMaterial({ color: result ? 0xa9e8ee : 0xffc271 }));
    base.position.set(LENGTH_M / 2, ELEVATION_M, 0);
    base.onAfterRender = () => {
      host.dataset.civilMeshDrawn = state.revision;
      base.onAfterRender = () => {};
    };
    group.add(stand, base);
    host.dataset.civilMeshRevision = state.revision;
    host.dataset.civilMeshDistrict = state.districtId || "";
    host.dataset.civilMeshOriginM = group.position.toArray().join(",");
    // Diagnostics are from constructed scene geometry, not the UI input.
    host.dataset.civilMeshHeightMm = String(Math.round(base.geometry.parameters.height * 1000));
    if (result) {
      // Model coordinates in metres; display exaggeration applies to the curve only.
      const curve = new THREE.Line(new THREE.BufferGeometry().setFromPoints(result.xM.map((x, i) =>
        new THREE.Vector3(x, ELEVATION_M - result.profileMm[i] * DEFLECTION_GAIN / 1000, THICKNESS_M))),
        new THREE.LineBasicMaterial({ color: 0xff8548, depthTest: false }));
      curve.renderOrder = 8;
      group.add(curve);
      const coord = curve.geometry.getAttribute("position");
      host.dataset.civilMeshCurveTipM = String(coord.getY(coord.count - 1) - ELEVATION_M);
      host.dataset.civilMeshRun = result.runId;
      if (result.contextId) host.dataset.civilMeshContext = result.contextId;
    }
  }
  return { apply, target: group.localToWorld(new THREE.Vector3(LENGTH_M / 2, ELEVATION_M, 0)),
           dispose: () => { clear(); scene.remove(group); } };
}

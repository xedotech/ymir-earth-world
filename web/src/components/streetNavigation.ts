import type { BuildingFootprint, RealEarthSiteTwin } from "../types";

export type StreetPoint = { x: number; z: number };
type StreetBarrier = {
  polygon: StreetPoint[];
  west: number;
  east: number;
  north: number;
  south: number;
};

export function streetBarriers(
  source: RealEarthSiteTwin["geometry_source"],
  buildings: BuildingFootprint[],
  eyeHeightM: number,
): StreetBarrier[] {
  if (source !== "curated_osm" && source !== "live_osm") return [];
  const barriers: StreetBarrier[] = [];
  for (const building of buildings) {
    if ((building.min_height_m ?? 0) > eyeHeightM || building.polygon_m.length < 3) continue;
    const polygon = building.polygon_m.map(([x, z]) => ({ x, z }));
    if (polygon.some(({ x, z }) => !Number.isFinite(x) || !Number.isFinite(z))) continue;
    const xs = polygon.map(({ x }) => x);
    const zs = polygon.map(({ z }) => z);
    const west = Math.min(...xs);
    const east = Math.max(...xs);
    const north = Math.min(...zs);
    const south = Math.max(...zs);
    if (west !== east && north !== south) barriers.push({ polygon, west, east, north, south });
  }
  return barriers;
}

export function streetDisplacement(
  heading: number,
  forward: number,
  strafe: number,
  stepM: number,
): StreetPoint {
  const scale = stepM / Math.max(1, Math.hypot(forward, strafe));
  return {
    x: (forward * Math.sin(heading) + strafe * Math.cos(heading)) * scale,
    z: (strafe * Math.sin(heading) - forward * Math.cos(heading)) * scale,
  };
}

export function streetBarriersNearby(start: StreetPoint, barriers: StreetBarrier[], distanceM: number): boolean {
  return barriers.some(({ west, east, north, south }) => start.x >= west - distanceM &&
    start.x <= east + distanceM && start.z >= north - distanceM && start.z <= south + distanceM);
}

/** Shorten a swept camera step when it runs into the clearance around an observed surface point. */
export function clipStreetStepAtDepth(
  start: StreetPoint,
  end: StreetPoint,
  hit: StreetPoint,
  clearanceM: number,
): StreetPoint {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dz);
  if (length === 0) return start;
  const hx = hit.x - start.x;
  const hz = hit.z - start.z;
  const along = (hx * dx + hz * dz) / length;
  const across = (hx * dz - hz * dx) / length;
  if (along <= 0 || Math.abs(across) >= clearanceM) return end;
  const allowed = Math.max(0, along - Math.sqrt(clearanceM ** 2 - across ** 2));
  if (allowed === 0) return start;
  if (allowed >= length) return end;
  return { x: start.x + dx * allowed / length, z: start.z + dz * allowed / length };
}

function side(a: StreetPoint, b: StreetPoint, p: StreetPoint): number {
  return (b.x - a.x) * (p.z - a.z) - (b.z - a.z) * (p.x - a.x);
}

function segmentsTouch(a: StreetPoint, b: StreetPoint, c: StreetPoint, d: StreetPoint): boolean {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.min(a.x, b.x) > Math.max(c.x, d.x) ||
      Math.max(a.z, b.z) < Math.min(c.z, d.z) || Math.min(a.z, b.z) > Math.max(c.z, d.z)) return false;
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

function distanceSquaredToEdge(point: StreetPoint, start: StreetPoint, end: StreetPoint): number {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  const t = lengthSquared > 0
    ? Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.z - start.z) * dz) / lengthSquared))
    : 0;
  return (point.x - (start.x + t * dx)) ** 2 + (point.z - (start.z + t * dz)) ** 2;
}

function isInside(point: StreetPoint, polygon: StreetPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j];
    const b = polygon[i];
    if ((a.z > point.z) === (b.z > point.z)) continue;
    if (point.x < a.x + (b.x - a.x) * (point.z - a.z) / (b.z - a.z)) inside = !inside;
  }
  return inside;
}

function blocksStep(start: StreetPoint, end: StreetPoint, barrier: StreetBarrier, clearanceM: number): boolean {
  const { polygon, west, east, north, south } = barrier;
  if (Math.max(start.x, end.x) < west - clearanceM || Math.min(start.x, end.x) > east + clearanceM ||
      Math.max(start.z, end.z) < north - clearanceM || Math.min(start.z, end.z) > south + clearanceM) return false;
  // A preset may put the camera inside a mapped footprint. Allow it to leave.
  if (start.x >= west && start.x <= east && start.z >= north && start.z <= south &&
      isInside(start, polygon)) return false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j];
    const b = polygon[i];
    if (segmentsTouch(start, end, a, b)) return true;
    if (clearanceM <= 0) continue;
    // A preset can start within the clearance. Permit motion away or parallel to that edge.
    const allowedSquared = Math.min(clearanceM ** 2, distanceSquaredToEdge(start, a, b));
    const closestSquared = Math.min(distanceSquaredToEdge(end, a, b),
      distanceSquaredToEdge(a, start, end), distanceSquaredToEdge(b, start, end));
    if (closestSquared + 1e-8 < allowedSquared) return true;
  }
  return false;
}

export function streetDestination(
  start: StreetPoint,
  displacement: StreetPoint,
  barriers: StreetBarrier[],
  clearanceM: number,
): StreetPoint {
  const { x, z } = displacement;
  if (x === 0 && z === 0) return start;
  const destination = { x: start.x + x, z: start.z + z };
  const isOpen = (end: StreetPoint) => !barriers.some((barrier) => blocksStep(start, end, barrier, clearanceM));
  if (isOpen(destination)) return destination;
  // Keep the free component when a diagonal step meets a wall.
  if (x !== 0 && z !== 0) {
    const eastWest = { x: destination.x, z: start.z };
    const northSouth = { x: start.x, z: destination.z };
    const [first, second] = Math.abs(x) >= Math.abs(z) ? [eastWest, northSouth] : [northSouth, eastWest];
    if (isOpen(first)) return first;
    if (isOpen(second)) return second;
  }
  return start;
}

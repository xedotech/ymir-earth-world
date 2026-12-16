export interface FacadeDoorAnchor {
  x: number;
  z: number;
  nx: number;
  nz: number;
  yaw: number;
  edgeLen: number;
}

export interface RoadPolylineLike {
  highway: string;
  width_m: number;
  points_m: ReadonlyArray<ReadonlyArray<number>>;
}

export interface IntersectionSignalAnchor {
  x: number;
  z: number;
  roadDirX: number;
  roadDirZ: number;
  roadWidthM: number;
}

const VEHICULAR_HIGHWAYS = new Set(["primary", "secondary", "tertiary", "trunk", "residential"]);
const SIGNAL_MAJOR_HIGHWAYS = new Set(["primary", "secondary", "tertiary", "trunk"]);

/**
 * Compute outward-facing street-side facade doorway anchor on a 2D building polygon.
 * Guarantees outward normals for both CW and CCW OSM polygon windings.
 */
export function computeBuildingFacadeDoorAnchor(
  polygon: ReadonlyArray<ReadonlyArray<number>>,
  center: ReadonlyArray<number>,
  streetPoint: ReadonlyArray<number>,
  minEdgeLen = 5.5
): FacadeDoorAnchor | null {
  if (!polygon || polygon.length < 3 || center.length < 2 || streetPoint.length < 2) return null;

  let best: FacadeDoorAnchor | null = null;
  let bestDist = Infinity;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const c = polygon[(i + 1) % polygon.length];
    if (a.length < 2 || c.length < 2) continue;
    const edgeDx = c[0] - a[0];
    const edgeDz = c[1] - a[1];
    const edgeLen = Math.hypot(edgeDx, edgeDz);
    if (edgeLen < minEdgeLen) continue;

    const mx = (a[0] + c[0]) * 0.5;
    const mz = (a[1] + c[1]) * 0.5;
    const tx = edgeDx / edgeLen;
    const tz = edgeDz / edgeLen;

    let enx = -tz;
    let enz = tx;
    if (enx * (mx - center[0]) + enz * (mz - center[1]) < 0) {
      enx = -enx;
      enz = -enz;
    }

    const vx = streetPoint[0] - mx;
    const vz = streetPoint[1] - mz;
    const dist = Math.hypot(vx, vz) || 1;
    if ((enx * vx + enz * vz) / dist <= 0.25) continue;

    if (dist < bestDist) {
      bestDist = dist;
      best = {
        x: mx,
        z: mz,
        nx: enx,
        nz: enz,
        yaw: Math.atan2(enx, enz),
        edgeLen,
      };
    }
  }

  return best;
}

/**
 * Detect spaced signalized road intersections where major streets meet other vehicular streets.
 */
export function detectRoadIntersections(
  roads: RoadPolylineLike[],
  minSpacingM = 42,
  maxCount = 14,
  maxRadiusM = 165
): IntersectionSignalAnchor[] {
  const anchors: IntersectionSignalAnchor[] = [];
  if (!roads || roads.length < 2 || maxCount <= 0) return anchors;

  for (let i = 0; i < roads.length; i++) {
    const rd = roads[i];
    if (!SIGNAL_MAJOR_HIGHWAYS.has(rd.highway) || rd.points_m.length < 2) continue;

    for (let k = 0; k < rd.points_m.length; k++) {
      const ptA = rd.points_m[k];
      if (ptA.length < 2) continue;
      const [ax, az] = ptA;
      if (Math.hypot(ax, az) > maxRadiusM + 4.5) continue;

      const prevIdx = k > 0 ? k - 1 : 0;
      const nextIdx = k > 0 ? k : 1;
      if (rd.points_m[prevIdx].length < 2 || rd.points_m[nextIdx].length < 2) continue;
      const tdx = rd.points_m[nextIdx][0] - rd.points_m[prevIdx][0];
      const tdz = rd.points_m[nextIdx][1] - rd.points_m[prevIdx][1];
      const tLen = Math.hypot(tdx, tdz);
      if (tLen < 1e-6) continue;
      const roadDirX = tdx / tLen;
      const roadDirZ = tdz / tLen;

      let matched = false;
      for (let j = 0; j < roads.length && !matched; j++) {
        if (j === i) continue;
        const other = roads[j];
        if (!VEHICULAR_HIGHWAYS.has(other.highway) || other.points_m.length < 2) continue;

        for (let m = 0; m < other.points_m.length; m++) {
          const ptB = other.points_m[m];
          if (ptB.length < 2) continue;
          const [bx, bz] = ptB;
          if (Math.hypot(ax - bx, az - bz) > 4.5) continue;

          const ix = (ax + bx) * 0.5;
          const iz = (az + bz) * 0.5;
          if (Math.hypot(ix, iz) > maxRadiusM) continue;
          if (anchors.some((existing) => Math.hypot(existing.x - ix, existing.z - iz) < minSpacingM)) {
            continue;
          }

          anchors.push({
            x: ix,
            z: iz,
            roadDirX,
            roadDirZ,
            roadWidthM: rd.width_m,
          });
          matched = true;
          if (anchors.length >= maxCount) return anchors;
          break;
        }
      }
    }
  }

  return anchors;
}

export interface CurbSegment {
  cx: number;
  cz: number;
  len: number;
  yaw: number;
}

export interface ParapetEdgeSegment {
  cx: number;
  cz: number;
  len: number;
  yaw: number;
}

const CURB_ROAD_HIGHWAYS = new Set(["primary", "secondary", "tertiary", "trunk"]);

/**
 * Generate left and right raised curb segments along major vehicular roadways,
 * subdivided into maxChunkLenM pieces so curbs follow underlying terrain elevations.
 */
export function computeRoadCurbSegments(
  roads: RoadPolylineLike[],
  maxRadiusM = 175,
  maxChunkLenM = 12
): CurbSegment[] {
  const segments: CurbSegment[] = [];
  if (!roads || roads.length === 0) return segments;

  for (const rd of roads) {
    if (!CURB_ROAD_HIGHWAYS.has(rd.highway) || rd.points_m.length < 2) continue;
    const lateralOffset = rd.width_m * 0.5 + 0.18;

    for (let i = 0; i < rd.points_m.length - 1; i++) {
      const a = rd.points_m[i];
      const b = rd.points_m[i + 1];
      if (a.length < 2 || b.length < 2) continue;
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const segLen = Math.hypot(dx, dz);
      if (segLen < 5.0) continue;

      const fx = dx / segLen;
      const fz = dz / segLen;
      const rx = -fz;
      const rz = fx;
      const yaw = Math.atan2(dx, dz);

      const nChunks = Math.max(1, Math.ceil(segLen / maxChunkLenM));
      const chunkLen = segLen / nChunks;
      for (let ci = 0; ci < nChunks; ci++) {
        const s = (ci + 0.5) * chunkLen;
        for (const side of [-1, 1] as const) {
          const cx = a[0] + fx * s + rx * lateralOffset * side;
          const cz = a[1] + fz * s + rz * lateralOffset * side;
          if (Math.hypot(cx, cz) <= maxRadiusM) {
            segments.push({ cx, cz, len: chunkLen, yaw });
          }
        }
      }
    }
  }

  return segments;
}

/**
 * Compute perimeter rooftop parapet coping segments along consecutive building footprint edges.
 */
export function computeBuildingParapetSegments(
  polygon: ReadonlyArray<ReadonlyArray<number>>,
  minEdgeLen = 2.0
): ParapetEdgeSegment[] {
  const segments: ParapetEdgeSegment[] = [];
  if (!polygon || polygon.length < 3) return segments;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const c = polygon[(i + 1) % polygon.length];
    if (a.length < 2 || c.length < 2) continue;
    const dx = c[0] - a[0];
    const dz = c[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < minEdgeLen) continue;
    segments.push({
      cx: (a[0] + c[0]) * 0.5,
      cz: (a[1] + c[1]) * 0.5,
      len,
      yaw: Math.atan2(dx, dz),
    });
  }

  return segments;
}

/**
 * Compute extra underground foundation depth so downhill edges of a building footprint
 * never hover above sloped DEM terrain while preserving roof height at groundY + totalH.
 */
export function computeTerrainAnchoredFoundationDrop(
  polygon: ReadonlyArray<ReadonlyArray<number>>,
  centerGroundY: number,
  sampleY: (x: number, z: number) => number,
  minDrop = 0.6,
  maxDrop = 3.5
): number {
  let minVertexY = centerGroundY;
  if (polygon && polygon.length > 0) {
    for (const pt of polygon) {
      if (pt.length < 2) continue;
      const y = sampleY(pt[0], pt[1]);
      if (Number.isFinite(y) && y < minVertexY) {
        minVertexY = y;
      }
    }
  }
  return Math.min(maxDrop, Math.max(minDrop, centerGroundY - minVertexY + minDrop));
}

/** Return true when a Three.js object should be hidden during UE5 GLB geometry export. */
export function isExcludedFromGlbExport(userData: Record<string, unknown> | undefined): boolean {
  return Boolean(userData && userData.excludeFromGlb === true);
}

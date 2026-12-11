/** Stored coarse raster in the district frame. Never use it as collision ground. */
type XZ = readonly [number, number];
export type Terrain = {
  grid_n: number; center_m: XZ; width_m: number; depth_m: number;
  elevation_m: number[][]; attribution: string; sample_sha256: string;
};
export type TerrainProbe = { x: number; z: number; elevation: number };
function between(v: unknown, lo: number, hi: number): v is number {
  return typeof v==="number" && Number.isFinite(v) && v>=lo && v<=hi;
}
export function parseTerrain(s: unknown, district: string, version: string): Terrain | null {
  if(!s||typeof s!=="object")return null;
  const d=s as Record<string,unknown>, n=d.grid_n;
  if(d.schema!=="ymir.terrain-reference.v1"||d.district_id!==district||d.version!==version||
     d.vertical_reference!=="as_stored_not_survey_verified"||d.row_axis!=="south_m"||d.column_axis!=="east_m"||
     typeof d.sample_sha256!=="string"||!/^[a-f0-9]{64}$/.test(d.sample_sha256)||
     typeof d.attribution!=="string"||d.attribution.length<1||d.attribution.length>160||
     !between(n,2,32)||!Number.isInteger(n)||!between(d.width_m,1,5000)||!between(d.depth_m,1,5000)||
     !Array.isArray(d.center_m)||d.center_m.length!==2||!d.center_m.every(v=>between(v,-5000,5000))||
     !Array.isArray(d.elevation_m)||d.elevation_m.length!==n||
     !d.elevation_m.every(r=>Array.isArray(r)&&r.length===n&&r.every(v=>between(v,-500,9000))))return null;
  return d as Terrain;
}
export function terrainProbe(g: Terrain, x: number, z: number): TerrainProbe | null {
  const n=g.grid_n, u=((x-g.center_m[0])/g.width_m+.5)*(n-1), v=((z-g.center_m[1])/g.depth_m+.5)*(n-1);
  if(!between(u,0,n-1)||!between(v,0,n-1))return null;
  const i=Math.min(n-2,Math.floor(u)), j=Math.min(n-2,Math.floor(v)), a=u-i, b=v-j;
  const r=g.elevation_m[j], s=g.elevation_m[j+1];
  // Fixed southwest–northeast diagonal, same as the rendered triangles.
  const elevation=a+b<=1 ? r[i]*(1-a-b)+r[i+1]*a+s[i]*b
    : s[i+1]*(a+b-1)+r[i+1]*(1-b)+s[i]*(1-a);
  return {x,z,elevation};
}

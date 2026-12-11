import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { terrainProbe, type Terrain, type TerrainProbe } from "./previewTerrain";
import type { DistrictGeometryWindow } from "../districtWindows";

type Feature = DistrictGeometryWindow["buildings"][number];
type XZ = readonly [number, number];
type Resource = { mesh: THREE.Mesh<THREE.BufferGeometry, THREE.Material>; serial: number };
const EYE_Y = 1.7;
const LOOKAHEAD = .18; // Metres along the direction of travel, not a body radius.
export type PreviewSelection = Readonly<{ id: string; serial: number }>;

function points(value: unknown): XZ[] {
  if (!Array.isArray(value) || value.length > 4096) return [];
  const p: XZ[] = [];
  for (const entry of value) {
    if (!Array.isArray(entry) || entry.length !== 2 ||
      entry.some(v => typeof v !== "number" || !Number.isFinite(v))) return [];
    const next: XZ = [entry[0], entry[1]];
    const last = p.at(-1);
    if (!last || last[0] !== next[0] || last[1] !== next[1]) p.push(next);
  }
  return p;
}

function side(a: XZ, b: XZ, c: XZ) {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}
function intersect(a: XZ, b: XZ, c: XZ, d: XZ) {
  if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
      Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) return false;
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}
function simple(poly: XZ[]): boolean {
  if (poly.length < 3) return false;
  for (let i = 0; i < poly.length; i++) {
    for (let j = i + 2; j < poly.length; j++) {
      if (i === 0 && j === poly.length - 1) continue;
      if (intersect(poly[i], poly[(i + 1) % poly.length], poly[j], poly[(j + 1) % poly.length])) return false;
    }
  }
  return true;
}
function meshGeometry(vertices: number[]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  g.computeVertexNormals();
  return g;
}
function buildingGeometry(row: Feature): THREE.BufferGeometry | null {
  const poly = points(row.polygon_m);
  const last = poly.at(-1);
  if (last && last[0] === poly[0][0] && last[1] === poly[0][1]) poly.pop();
  if (!simple(poly)) return null;
  const h = row.height_m;
  const b = row.min_height_m ?? 0;
  if (typeof h !== "number" || typeof b !== "number" || !Number.isFinite(h) ||
    !Number.isFinite(b) || !(h > b && b >= 0)) return null;
  const caps = THREE.ShapeUtils.triangulateShape(poly.map(([x,z]) => new THREE.Vector2(x, z)), []);
  if (caps.length === 0) return null;
  const v: number[] = [];
  const point = ([x,z]: XZ, y: number) => v.push(x,y,z);
  for (const [a,c,d] of caps) {
    if (side(poly[a], poly[c], poly[d]) > 0) {
      point(poly[a], h); point(poly[d], h); point(poly[c], h);
    } else {
      point(poly[a], h); point(poly[c], h); point(poly[d], h);
    }
  }
  const signedArea2 = poly.reduce((n, a, i) => {
    const c = poly[(i + 1) % poly.length];
    return n + a[0] * c[1] - c[0] * a[1];
  }, 0);
  if (Math.abs(signedArea2) < 1e-6) return null;
  const boundary = signedArea2 > 0 ? poly : [...poly].reverse();
  for (let i = 0; i < boundary.length; i++) {
    const a = boundary[i], c = boundary[(i + 1) % boundary.length];
    point(a,b); point(c,b); point(c,h);
    point(a,b); point(c,h); point(a,h);
  }
  return meshGeometry(v);
}
function roadGeometry(row: Feature): THREE.BufferGeometry | null {
  const p = points(row.points_m);
  const width = row.width_m;
  if (typeof width !== "number" || !Number.isFinite(width) || width <= 0 || p.length < 2) return null;
  const right = (a: XZ, b: XZ): XZ => {
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const n = Math.hypot(dx, dz);
    return [dz / n, -dx / n];
  };
  const edges = p.map(([x,z], i) => {
    const prev = right(p[Math.max(0,i-1)], p[Math.max(1,i)]);
    const next = right(p[Math.min(i,p.length-2)], p[Math.min(i+1,p.length-1)]);
    const sum = Math.hypot(prev[0] + next[0], prev[1] + next[1]);
    const nx = sum > 1e-8 ? (prev[0] + next[0]) / sum : next[0];
    const nz = sum > 1e-8 ? (prev[1] + next[1]) / sum : next[1];
    const spread = width / 2 / Math.max(0.55, nx * next[0] + nz * next[1]);
    return [[x + nx * spread, .15, z + nz * spread], [x - nx * spread, .15, z - nz * spread]];
  });
  const out: number[] = [];
  for (let i = 1; i < edges.length; i++) {
    const [a,b] = edges[i-1], [c,d] = edges[i];
    out.push(...a,...c,...b, ...b,...c,...d);
  }
  return meshGeometry(out);
}

export class DistrictPreviewScene {
  readonly #renderer: THREE.WebGLRenderer;
  readonly #camera = new THREE.PerspectiveCamera(43, 1, .5, 2200);
  readonly #scene = new THREE.Scene();
  readonly #controls: OrbitControls;
  readonly #layers = new THREE.Group();
  readonly #tiles = new THREE.Group();
  readonly #terrainMaterial = new THREE.MeshLambertMaterial({ vertexColors:true, side:THREE.DoubleSide });
  #terrainMesh: THREE.Mesh<THREE.BufferGeometry,THREE.MeshLambertMaterial> | null = null;
  #terrain: Terrain | null = null;
  readonly #building = new THREE.MeshLambertMaterial({ color: 0x9bb6c3, side: THREE.DoubleSide });
  readonly #selection = new THREE.MeshLambertMaterial({ color: 0xffb668, side: THREE.DoubleSide });
  readonly #road = new THREE.MeshBasicMaterial({ color: 0x448b86, side: THREE.DoubleSide });
  readonly #land = new THREE.MeshBasicMaterial({ color: 0x203b48, side: THREE.DoubleSide });
  readonly #empty = new THREE.MeshBasicMaterial({ color: 0x182630, side: THREE.DoubleSide });
  readonly #border = new THREE.LineBasicMaterial({ color: 0x4d7586 });
  readonly #tileMesh = new THREE.PlaneGeometry(1, 1);
  readonly #tileOutline = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-.5,.08,-.5), new THREE.Vector3(.5,.08,-.5),
    new THREE.Vector3(.5,.08,.5), new THREE.Vector3(-.5,.08,.5),
  ]);
  readonly #objects = new Map<string, Resource>();
  readonly #skipped = new Set<string>();
  readonly #ro = new ResizeObserver(() => this.#resize());
  #raf = 0;
  #serial = 0;
  #center: XZ | null = null;
  #scope = "";
  #selected: string | null = null;
  #press: XZ | null = null;
  #drag: XZ | null = null;
  #firstPerson = false;
  readonly #walkRay = new THREE.Raycaster();
  #yaw = 0;
  #pitch = 0;

  constructor(readonly host: HTMLDivElement, readonly onPick: (id: string | null) => void,
              readonly onLost: () => void, readonly onTerrain: (probe: TerrainProbe | null) => void) {
    this.#renderer = new THREE.WebGLRenderer({ antialias: true });
    const r = this.#renderer;
    r.domElement.setAttribute("aria-label", "3D district geometry");
    r.domElement.addEventListener("pointerdown", this.#down);
    r.domElement.addEventListener("pointerup", this.#up);
    r.domElement.addEventListener("pointermove", this.#look);
    r.domElement.addEventListener("pointercancel", this.#cancel);
    r.domElement.addEventListener("lostpointercapture", this.#cancel);
    r.domElement.addEventListener("webglcontextlost", this.#lost);
    host.appendChild(r.domElement);
    this.#scene.background = new THREE.Color(0x101e27);
    this.#scene.add(this.#layers, this.#tiles);
    this.#scene.add(new THREE.HemisphereLight(0xd9f0ff, 0x354149, 1.55));
    const sun = new THREE.DirectionalLight(0xffe9d2, 2.0);
    sun.position.set(-120, 160, -110);
    this.#scene.add(sun);
    this.#controls = new OrbitControls(this.#camera, r.domElement);
    this.#controls.enablePan = false;
    this.#controls.minDistance = 75;
    this.#controls.maxDistance = 500;
    this.#controls.maxPolarAngle = Math.PI * .47;
    this.#controls.addEventListener("change", this.#queueDraw);
    this.#camera.position.set(146, 220, 203);
    this.#ro.observe(host);
    this.#resize();
  }

  #queueDraw = () => {
    if (this.#raf) return;
    this.#raf = requestAnimationFrame(() => {
      this.#raf = 0;
      if (!this.#renderer.getContext().isContextLost()) {
        this.#renderer.render(this.#scene, this.#camera);
        this.#renderer.domElement.dataset.triangles = String(this.#renderer.info.render.triangles);
      }
    });
  };

  #resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.#renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
    this.#renderer.setSize(w, h, false);
    this.#camera.aspect = w / h;
    this.#camera.updateProjectionMatrix();
    this.#queueDraw();
  }

  #down = (e: PointerEvent) => {
    this.#press = [e.clientX, e.clientY];
    if (this.#firstPerson && e.isPrimary && e.button === 0) {
      this.#drag = this.#press;
      this.#renderer.domElement.setPointerCapture(e.pointerId);
    }
  };
  #cancel = () => { this.#drag = null; this.#press = null; };
  #look = (e: PointerEvent) => {
    if (!this.#firstPerson || !e.isPrimary || !this.#drag) return;
    this.#yaw = (this.#yaw + (e.clientX - this.#drag[0]) * .005) % (2 * Math.PI);
    this.#pitch = THREE.MathUtils.clamp(this.#pitch - (e.clientY - this.#drag[1]) * .005, -1.35, 1.35);
    this.#drag = [e.clientX, e.clientY];
    this.#orient();
  };
  #orient() {
    const p = this.#camera.position;
    this.#camera.lookAt(p.x + Math.sin(this.#yaw) * Math.cos(this.#pitch),
      p.y + Math.sin(this.#pitch), p.z - Math.cos(this.#yaw) * Math.cos(this.#pitch));
    this.#camera.updateMatrixWorld();
    this.#queueDraw();
  }
  walkVector(forward: number, right: number): XZ {
    return [forward * Math.sin(this.#yaw) + right * Math.cos(this.#yaw),
      -forward * Math.cos(this.#yaw) + right * Math.sin(this.#yaw)];
  }
  // Read the same accepted Float32 meshes the preview draws. Roads and hidden
  // or invalid footprints are never barriers. The result is not survey evidence.
  blockedWalk([x,z]: XZ, [nx,nz]: XZ): boolean {
    const length = Math.hypot(nx-x,nz-z);
    if (!length) return false;
    const dx = (nx-x)/length, dz = (nz-z)/length;
    const endX = nx + dx*LOOKAHEAD, endZ = nz + dz*LOOKAHEAD;
    const ray = this.#walkRay;
    ray.ray.origin.set(x,EYE_Y,z);
    ray.ray.direction.set(dx,0,dz);
    ray.near = 0;
    ray.far = length + LOOKAHEAD;
    for (const [key,{mesh}] of this.#objects) {
      if (!key.startsWith("b:")) continue;
      const box = mesh.geometry.boundingBox;
      if (!box || box.max.y < EYE_Y || box.min.y > EYE_Y ||
          box.max.x < Math.min(x,endX) || box.min.x > Math.max(x,endX) ||
          box.max.z < Math.min(z,endZ) || box.min.z > Math.max(z,endZ)) continue;
      if (ray.intersectObject(mesh,false).length) return true;
    }
    return false;
  }
  insideRenderedBuilding([x,z]: XZ): boolean {
    const ray = this.#walkRay;
    ray.ray.origin.set(x,EYE_Y,z);
    ray.ray.direction.set(0,1,0);
    ray.near = 0;
    ray.far = Infinity;
    for (const [key,{mesh}] of this.#objects) {
      if (!key.startsWith("b:")) continue;
      const box = mesh.geometry.boundingBox;
      if (!box || box.max.y < EYE_Y || box.min.y > EYE_Y ||
          x < box.min.x || x > box.max.x || z < box.min.z || z > box.max.z) continue;
      if (ray.intersectObject(mesh,false).length) return true;
    }
    return false;
  }
  canStartWalk([x,z]: XZ): boolean {
    if (this.insideRenderedBuilding([x,z])) return false;
    // Check a small cardinal guard against spawning exactly on a rendered wall.
    return !([[x+.001,z],[x-.001,z],[x,z+.001],[x,z-.001]] as XZ[])
      .some(to => this.blockedWalk([x,z],to));
  }
  walkAt([x, z]: XZ) {
    if (!this.#firstPerson) return;
    this.#camera.position.set(x, EYE_Y, z);
    this.#renderer.domElement.dataset.cameraXZ = `${x.toFixed(3)},${z.toFixed(3)}`;
    this.#orient();
  }
  setFirstPerson(position: XZ | null) {
    this.#firstPerson = position !== null;
    this.#controls.enabled = !this.#firstPerson;
    this.#camera.near = this.#firstPerson ? .12 : .5;
    this.#camera.updateProjectionMatrix();
    this.#cancel();
    if (position) {
      this.#yaw = this.#pitch = 0;
      this.walkAt(position);
    } else {
      delete this.#renderer.domElement.dataset.cameraXZ;
      const [x,z] = this.#center ?? [0,0];
      this.#camera.position.set(x+146,220,z+203);
      this.#controls.target.set(x,0,z);
      this.#controls.update();
      this.#queueDraw();
    }
  }
  #up = (e: PointerEvent) => {
    const press = this.#press;
    this.#cancel();
    if (!press || Math.hypot(e.clientX - press[0], e.clientY - press[1]) > 5) return;
    const rect = this.#renderer.domElement.getBoundingClientRect();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(
      2 * (e.clientX - rect.left) / rect.width - 1,
      1 - 2 * (e.clientY - rect.top) / rect.height,
    ), this.#camera);
    if (this.#terrainMesh && this.#terrain) {
      const hit=ray.intersectObject(this.#terrainMesh,false)[0];
      this.onTerrain(hit ? terrainProbe(this.#terrain,hit.point.x,hit.point.z) : null);
      return;
    }
    const buildings = [...this.#objects.entries()].filter(([k]) => k.startsWith("b:")).map(([,v]) => v.mesh);
    const hit = ray.intersectObjects(buildings, false)[0];
    this.onPick(hit?.object.userData.featureId ?? null);
  };
  #lost = () => this.onLost();

  #drop(key: string) {
    const r = this.#objects.get(key);
    if (!r) return;
    r.mesh.removeFromParent();
    r.mesh.geometry.dispose();
    this.#objects.delete(key);
  }

  apply(w: DistrictGeometryWindow, size: number) {
    const scope = w.district_id + ":" + w.version;
    if (this.#scope !== scope) {
      this.reset();
      this.#scope = scope;
    }
    const wanted = new Set<string>();
    const sync = (prefix: string, rows: readonly Feature[], isBuilding: boolean) => {
      for (const row of rows) {
        const key = prefix + row.id;
        wanted.add(key);
        if (this.#objects.has(key) || this.#skipped.has(key)) continue;
        const geometry = isBuilding ? buildingGeometry(row) : roadGeometry(row);
        if (!geometry) { this.#skipped.add(key); continue; }
        if (isBuilding) geometry.computeBoundingBox();
        const mesh = new THREE.Mesh(geometry, isBuilding ? this.#building : this.#road);
        mesh.userData.featureId = row.id;
        this.#layers.add(mesh);
        this.#objects.set(key, { mesh, serial: ++this.#serial });
      }
    };
    sync("b:", w.buildings, true);
    sync("r:", w.roads_typed, false);
    for (const key of this.#objects.keys()) if (!wanted.has(key)) this.#drop(key);
    for (const key of this.#skipped) if (!wanted.has(key)) this.#skipped.delete(key);
    this.#tiles.clear();
    for (const t of w.tiles) {
      const x = (t.xz[0] + .5) * size, z = (t.xz[1] + .5) * size;
      if (t.coverage !== "outside_snapshot_extent") {
        const tile = new THREE.Mesh(this.#tileMesh, t.coverage === "partial_curated_snapshot" ? this.#land : this.#empty);
        tile.scale.set(size, size, 1);
        tile.rotateX(-Math.PI / 2);
        tile.position.set(x,0,z);
        this.#tiles.add(tile);
      }
      const border = new THREE.LineLoop(this.#tileOutline, this.#border);
      border.scale.set(size,1,size);
      border.position.set(x,0,z);
      this.#tiles.add(border);
    }
    const [x,z] = [(w.center_xz[0] + .5) * size, (w.center_xz[1] + .5) * size];
    const previous = this.#center;
    this.#center = [x,z];
    if (!this.#firstPerson) {
    if (previous) {
      this.#camera.position.x += x - previous[0];
      this.#camera.position.z += z - previous[1];
    } else {
      this.#camera.position.set(x+146,220,z+203);
    }
    this.#controls.target.set(x, 0, z);
    this.#controls.update();
    }
    this.#queueDraw();
    return {
      buildings: w.buildings.length - [...this.#skipped].filter(k => k.startsWith("b:")).length,
      roads: w.roads_typed.length - [...this.#skipped].filter(k => k.startsWith("r:")).length,
      rendered: new Set(w.buildings.filter(f => this.#objects.has("b:" + f.id)).map(f => f.id)),
    };
  }

  setTerrain(terrain: Terrain | null) {
    if (this.#terrainMesh) {
      this.#terrainMesh.removeFromParent();
      this.#terrainMesh.geometry.dispose();
      this.#terrainMesh=null;
    }
    this.#terrain=terrain;
    this.#layers.visible=!terrain;
    this.#tiles.visible=!terrain;
    this.onTerrain(null);
    const canvas=this.#renderer.domElement;
    if(terrain){
      const {grid_n:n,width_m:w,depth_m:d,center_m:[x0,z0],elevation_m:y}=terrain;
      const base=y[Math.floor(n/2)][Math.floor(n/2)], flat=y.flat();
      const lo=Math.min(...flat), span=Math.max(1,Math.max(...flat)-lo), pos=[],col=[],indices=[];
      const low=new THREE.Color(0x346982), high=new THREE.Color(0xe1bd80);
      for(let j=0;j<n;j++)for(let i=0;i<n;i++){
        pos.push(x0+(i/(n-1)-.5)*w,y[j][i]-base,z0+(j/(n-1)-.5)*d);
        const t=low.clone().lerp(high,(y[j][i]-lo)/span);
        col.push(t.r,t.g,t.b);
        if(j<n-1&&i<n-1){const k=j*n+i;indices.push(k,k+n,k+1,k+n,k+n+1,k+1);}
      }
      const geom=new THREE.BufferGeometry();
      geom.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));
      geom.setAttribute("color",new THREE.Float32BufferAttribute(col,3));
      geom.setIndex(indices);geom.computeVertexNormals();
      this.#terrainMesh=new THREE.Mesh(geom,this.#terrainMaterial);
      this.#scene.add(this.#terrainMesh);
      canvas.dataset.terrainTriangles=String(indices.length/3);
    }else delete canvas.dataset.terrainTriangles;
    this.#queueDraw();
  }

  select(id: string | null): PreviewSelection | null {
    const old = this.#selected && this.#objects.get("b:" + this.#selected);
    if (old) old.mesh.material = this.#building;
    const next = id && this.#objects.get("b:" + id);
    this.#selected = next ? id : null;
    if (next) next.mesh.material = this.#selection;
    this.#queueDraw();
    return next && id ? { id, serial: next.serial } : null;
  }

  reset() {
    this.setTerrain(null);
    for (const key of this.#objects.keys()) this.#drop(key);
    this.#skipped.clear();
    this.#tiles.clear();
    this.#center = null;
    if (this.#firstPerson) this.setFirstPerson(null);
    this.#scope = "";
    this.#selected = null;
    this.#queueDraw();
  }

  dispose() {
    this.reset();
    cancelAnimationFrame(this.#raf);
    this.#ro.disconnect();
    this.#controls.dispose();
    const r = this.#renderer;
    r.domElement.removeEventListener("pointerdown", this.#down);
    r.domElement.removeEventListener("pointerup", this.#up);
    r.domElement.removeEventListener("pointermove", this.#look);
    r.domElement.removeEventListener("pointercancel", this.#cancel);
    r.domElement.removeEventListener("lostpointercapture", this.#cancel);
    r.domElement.removeEventListener("webglcontextlost", this.#lost);
    this.#tileMesh.dispose();
    this.#tileOutline.dispose();
    for (const m of [this.#building, this.#selection, this.#road, this.#land, this.#empty, this.#border, this.#terrainMaterial]) m.dispose();
    r.dispose();
    r.forceContextLoss();
    r.domElement.remove();
  }
}

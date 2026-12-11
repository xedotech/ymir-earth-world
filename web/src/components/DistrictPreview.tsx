import PreviewTerrainRelief from "./PreviewTerrainRelief";
import {parseTerrain, terrainProbe, type Terrain, type TerrainProbe} from "./previewTerrain";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Box, Layers3, LocateFixed } from "lucide-react";
import { DistrictWindowLoader, type DistrictGeometryWindow, type DistrictWindowManifest } from "../districtWindows";
import { DistrictPreviewScene, type PreviewSelection } from "./districtPreviewScene";
import "./districtPreview.css";

const districts = {
  london_southbank: "London · South Bank",
  lagos_victoria_island: "Lagos · Victoria Island",
  sf_embarcadero: "San Francisco · Embarcadero",
  tokyo_shibuya: "Tokyo · Shibuya",
  sydney_harbour: "Sydney · Circular Quay",
  saopaulo_paulista: "São Paulo · Avenida Paulista",
} as const;
type District = keyof typeof districts;
type XZ = readonly [number, number];
type Manifest = DistrictWindowManifest & {
  tile_size_m: number;
  tile_extent_inclusive_xz: readonly [number, number, number, number];
  attribution: string;
  snapshot_utc: string | null;
};
type View = {
  w: DistrictGeometryWindow;
  buildings: number;
  roads: number;
  rendered: ReadonlySet<string>;
};
const nav = [
  { label: "Move north", icon: ArrowUp, dx: 0, dz: -1 },
  { label: "Move west", icon: ArrowLeft, dx: -1, dz: 0 },
  { label: "Move south", icon: ArrowDown, dx: 0, dz: 1 },
  { label: "Move east", icon: ArrowRight, dx: 1, dz: 0 },
] as const;
const walkInput: Record<string, string> = {
  w: "w", s: "s", a: "a", d: "d",
  arrowup: "w", arrowdown: "s", arrowleft: "a", arrowright: "d",
};
function tileAt(w: DistrictGeometryWindow, [x,z]: XZ) {
  return w.tiles.find(t => t.xz[0] === x && t.xz[1] === z)?.coverage;
}
const coverageCopy = {
  partial_curated_snapshot: "Mapped",
  no_features_in_snapshot: "No records",
  outside_snapshot_extent: "Outside snapshot",
} as const;

function normalizeDistrict(s: string | null): District {
  return s && Object.hasOwn(districts, s) ? s as District : "london_southbank";
}
function inExtent([x,z]: XZ, m: Manifest) {
  const [west,north,east,south] = m.tile_extent_inclusive_xz;
  return x >= west && z >= north && x <= east && z <= south;
}

export default function DistrictPreview({ initialDistrict }: { initialDistrict: string | null }) {
  const [district, setDistrict] = useState(normalizeDistrict(initialDistrict));
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [selected, setSelected] = useState<PreviewSelection | null>(null);
  const [pending, setPending] = useState<XZ | null>([0,0]);
  const [error, setError] = useState("");
  const [graphicsError, setGraphicsError] = useState("");
  const [reload, setReload] = useState(0);
  const [terrainOn, setTerrainOn] = useState(false);
  const [terrain, setTerrainData] = useState<Terrain|null>(null);
  const [probe, setProbe] = useState<TerrainProbe|null>(null);
  const [terrainError, setTerrainError] = useState("");
  const [walking, setWalking] = useState(false);
  const [walkNotice, setWalkNotice] = useState("");
  const walkPosition = useRef<XZ | null>(null);
  const keys = useRef(new Set<string>());
  const committed = useRef<DistrictGeometryWindow | null>(null);
  const busy = useRef(false);
  const mount = useRef<HTMLDivElement>(null);
  const scene = useRef<DistrictPreviewScene | null>(null);
  const loader = useRef<DistrictWindowLoader | null>(null);
  const selection = useRef<string | null>(null);
  const generation = useRef(0);
  const focused = useRef<XZ>([0,0]);
  const failed = useRef<XZ | null>(null);

  function choose(id: string | null) {
    const picked = scene.current?.select(id) ?? null;
    selection.current = picked?.id ?? null;
    setSelected(picked);
  }
  useEffect(() => {
    if (!mount.current) return;
    let effectScene: DistrictPreviewScene;
    try {
      effectScene = new DistrictPreviewScene(mount.current, choose,
        () => setGraphicsError("The browser lost its graphics context. Reload to reopen the 3D view."), setProbe);
    } catch {
      setGraphicsError("3D graphics are unavailable in this browser. The full lab link is still available.");
      return;
    }
    scene.current = effectScene;
    return () => {
      scene.current = null;
      effectScene.dispose();
    };
  }, []);

  async function move(m: Manifest, target: XZ) {
    const useLoader = loader.current;
    if (!useLoader || !inExtent(target, m)) return;
    const ticket = ++generation.current;
    focused.current = target;
    busy.current = true;
    failed.current = null;
    if (!walkPosition.current) setWalkNotice("");
    setPending(target);
    setError("");
    try {
      const w = await useLoader.load(target[0], target[1], 1);
      if (!w || generation.current !== ticket) return;
      committed.current = w;
      const renderer = scene.current;
      const status = renderer?.apply(w, m.tile_size_m);
      if (walkPosition.current && renderer?.insideRenderedBuilding(walkPosition.current)) {
        walkPosition.current = null;
        keys.current.clear();
        renderer.setFirstPerson(null);
        setWalking(false);
        setWalkNotice("The new geometry covers the camera position. Returned to orbit.");
      }
      if (status) {
        setView({ w, ...status });
        choose(selection.current);
      } else {
        setView({ w, buildings: 0, roads: 0, rendered: new Set() });
      }
    } catch {
      if (generation.current !== ticket) return;
      focused.current = useLoader.current?.center_xz ?? [0,0];
      failed.current = target;
      setError("That window didn’t load. The last confirmed geometry stays visible.");
    } finally {
      if (generation.current === ticket) { busy.current = false; setPending(null); }
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    loader.current?.clear();
    loader.current = null;
    generation.current++;
    selection.current = null;
    focused.current = [0,0];
    committed.current = null;
    busy.current = false;
    walkPosition.current = null;
    keys.current.clear();
    setWalking(false);
    setWalkNotice("");
    setTerrainOn(false);
    setTerrainData(null);
    setTerrainError("");
    failed.current = null;
    setManifest(null);
    setView(null);
    setSelected(null);
    setPending([0,0]);
    setError("");
    scene.current?.reset();
    void (async () => {
      try {
        const res = await fetch("/api/earth/district-tiles/" + district + "/manifest",
          { signal: controller.signal });
        if (!res.ok) throw new Error("Manifest unavailable");
        const m = await res.json() as Manifest;
        if (controller.signal.aborted) return;
        if (m.district_id !== district || !Number.isFinite(m.tile_size_m) || m.tile_size_m <= 0 ||
          !Array.isArray(m.tile_extent_inclusive_xz) || m.tile_extent_inclusive_xz.length !== 4 ||
          !m.tile_extent_inclusive_xz.every(Number.isInteger) || !inExtent([0,0], m)) {
          throw new Error("Manifest not supported");
        }
        loader.current = new DistrictWindowLoader(m);
        setManifest(m);
        await move(m,[0,0]);
      } catch {
        if (controller.signal.aborted) return;
        setError("The curated snapshot is unavailable. Retry or open the full lab.");
        setPending(null);
      }
    })();
    return () => {
      controller.abort();
      generation.current++;
      loader.current?.clear();
      loader.current = null;
    };
  }, [district, reload]);

  useEffect(()=>{
    if (!terrainOn || !manifest || manifest.district_id!==district) return;
    const ctl=new AbortController();
    setTerrainData(null);
    setProbe(null);
    setTerrainError("");
    const report=async()=>{
      try{
        const res=await fetch("/api/earth/district-tiles/"+district+
          "/terrain?version="+manifest.version,{signal:ctl.signal});
        if(!res.ok)throw Error("Terrain unavailable");
        const parsed=parseTerrain(await res.json(),district,manifest.version);
        if(!parsed)throw Error("Terrain version mismatch");
        if(ctl.signal.aborted)return;
        scene.current?.setTerrain(parsed);
        setTerrainData(parsed);
      }catch{
        if(!ctl.signal.aborted)setTerrainError("Terrain reference unavailable. The footprint view is unchanged.");
      }
    };
    void report();
    return ()=>{ctl.abort();scene.current?.setTerrain(null);};
  },[district, manifest, terrainOn]);

  function toggleWalk() {
    if (walkPosition.current) {
      walkPosition.current = null;
      keys.current.clear();
      scene.current?.setFirstPerson(null);
      setWalking(false);
      setWalkNotice("");
    } else {
      const w = committed.current;
      if (terrainOn || !manifest || !w || busy.current || failed.current ||
        tileAt(w, w.center_xz) !== "partial_curated_snapshot") return;
      const start: XZ = [(w.center_xz[0] + .5) * manifest.tile_size_m,
        (w.center_xz[1] + .5) * manifest.tile_size_m];
      const renderer = scene.current;
      if (!renderer?.canStartWalk(start)) {
        setWalkNotice("This cell’s center is obstructed in the preview. Try another cell.");
        return;
      }
      setWalkNotice("");
      walkPosition.current = start;
      renderer.setFirstPerson(start);
      setWalking(true);
      mount.current?.focus();
    }
  }
  useEffect(() => {
    if (!walking || !manifest) return;
    let frame = 0, last = 0, notice = "";
    const show = (next: string) => {
      if (next !== notice) { notice = next; setWalkNotice(next); }
    };
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const dt = last ? Math.min(.05, (now - last) / 1000) : 0;
      last = now;
      const p = walkPosition.current, w = committed.current, renderer = scene.current;
      if (!dt || !p || !w || !renderer) return;
      if (busy.current || failed.current) {
        show(busy.current ? "Waiting for the next cell…" : "Movement paused. Retry the next cell or return to orbit.");
        return;
      }
      const k = keys.current;
      const forward = Number(k.has("w")) - Number(k.has("s"));
      const right = Number(k.has("d")) - Number(k.has("a"));
      const speed = Math.hypot(forward, right);
      if (!speed) { show(""); return; }
      const [dx, dz] = renderer.walkVector(forward / speed, right / speed);
      const next: XZ = [p[0] + dx * 8 * dt, p[1] + dz * 8 * dt];
      const size = manifest.tile_size_m;
      const cell: XZ = [Math.floor(next[0] / size), Math.floor(next[1] / size)];
      const px = Math.floor(p[0] / size), pz = Math.floor(p[1] / size);
      if (!tileAt(w, cell) && (px !== w.center_xz[0] || pz !== w.center_xz[1])) {
        void move(manifest, [px,pz]);
        show("Waiting for the next cell…");
        return;
      }
      if (tileAt(w, cell) !== "partial_curated_snapshot" ||
        (px !== cell[0] && pz !== cell[1] &&
         (tileAt(w, [px,cell[1]]) !== "partial_curated_snapshot" ||
          tileAt(w, [cell[0],pz]) !== "partial_curated_snapshot"))) {
        show("Snapshot coverage ends here.");
        return;
      }
      if ((cell[0] !== px || cell[1] !== pz) &&
        (cell[0] !== w.center_xz[0] || cell[1] !== w.center_xz[1])) {
        // Hold at the old position until the target window verifies and renders.
        // On resume the next frame still advances at most 0.4 m.
        void move(manifest, cell);
        show("Waiting for the next cell…");
        return;
      }
      if (renderer.blockedWalk(p,next)) {
        show("A rendered wall blocks the camera.");
        return;
      }
      walkPosition.current = next;
      renderer.walkAt(next);
      show("");
    };
    const clear = () => keys.current.clear();
    window.addEventListener("blur", clear);
    document.addEventListener("visibilitychange", clear);
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      clear();
      window.removeEventListener("blur", clear);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [walking, manifest]);
  const current = view?.w.center_xz;
  const shift = (dx: number, dz: number) => {
    if (!manifest || graphicsError || walkPosition.current) return;
    const [x,z] = focused.current;
    void move(manifest, [x+dx,z+dz]);
  };
  const sourceBuilding = view?.w.buildings.find(f => f.id === selected?.id);
  const name = typeof sourceBuilding?.name === "string" && sourceBuilding.name ? sourceBuilding.name : selected?.id;
  const requested = pending ?? current ?? [0,0];
  const retry = () => {
    if (failed.current && manifest) void move(manifest, failed.current);
    else setReload(r => r+1);
  };

  return (
    <main className="yp-shell" data-testid="district-preview" data-snapshot={view?.w.district_id}
      data-window={current?.join(",")} data-membership={view?.w.membership_sha256}>
      <header className="yp-header">
        <a href="/lab?district=london" className="yp-back"><ArrowLeft size={16} /> Full lab</a>
        <span className="yp-brand"><Box size={19} /> YMIR WORLD</span>
        <span className="yp-badge">EXPERIMENTAL VIEW</span>
      </header>
      <section className="yp-intro">
        <div>
          <div className="yp-kicker"><Layers3 size={15} /> DISTRICT STREAMING</div>
          <h1>{districts[district]}</h1>
          <p>Explore building footprints and roads in 3D as nearby geometry loads.</p>
        </div>
        <label className="yp-picker">Curated district
          <select aria-label="Curated district" value={district} onChange={e => {
            const next = normalizeDistrict(e.target.value);
            setDistrict(next);
            const url = new URL(window.location.href);
            url.searchParams.set("previewDistrict", next);
            window.history.replaceState(null, "", url);
          }}>
            {Object.entries(districts).map(([id,label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
      </section>
      <div className="yp-work">
        <div className="yp-stage">
          <div className="yp-viewport" ref={mount} tabIndex={0} data-testid="preview-viewport"
            aria-label={walking ? "First-person view. WASD or arrow keys move; Escape returns to orbit." : "3D model. Arrow keys change the active cell."}
            data-buildings={view?.buildings ?? 0} data-roads={view?.roads ?? 0}
            onBlur={() => keys.current.clear()}
            onKeyUp={e => keys.current.delete(walkInput[e.key.toLowerCase()])}
            onKeyDown={e => {
              if (walking) {
                if (e.key === "Escape") { e.preventDefault(); toggleWalk(); return; }
                const input = walkInput[e.key.toLowerCase()];
                if (input && !e.ctrlKey && !e.metaKey && !e.altKey) {
                  e.preventDefault(); keys.current.add(input);
                }
                return;
              }
              const mapping: Record<string, readonly [number, number]> = {
                ArrowUp: [0,-1], ArrowDown: [0,1], ArrowLeft: [-1,0], ArrowRight: [1,0],
              };
              const delta = mapping[e.key];
              if (delta) { e.preventDefault(); shift(...delta); }
            }} />
          <div className="yp-overlay">
            <div><span className="yp-dot" /> {terrain ? "Coarse terrain reference" : current ? `Cell ${current[0]}, ${current[1]}` : "No confirmed cell"}</div>
            <div className="yp-desktop-help">{walking ? "WASD / arrows to move • Drag to look" : "Drag to orbit • Scroll to zoom"}</div>
            <div className="yp-mobile-help">{walking ? "Drag to look • Keyboard to move" : "Drag to orbit • Pinch to zoom"}</div>
          </div>
          {graphicsError && <div className="yp-graphics-error" role="alert">{graphicsError}</div>}
        </div>
        <aside className="yp-panel" aria-label="Geometry controls">
          <div className="yp-panel-section">
            <div className="yp-panel-label"><LocateFixed size={16} /> MOVE ACROSS THE GRID</div>
            <div className="yp-nav">
              {nav.map(({label, icon: Icon, dx, dz}) => (
                <button key={label} aria-label={label} title={label}
                  disabled={walking || !!graphicsError || !manifest || !inExtent([requested[0]+dx,requested[1]+dz],manifest)}
                  onClick={() => shift(dx,dz)}><Icon size={19} /></button>
              ))}
            </div>
            <button type="button" className="yp-walk-toggle" aria-pressed={walking} onClick={toggleWalk}
              disabled={!walking && (terrainOn || !!graphicsError || !view || !!pending || !!error ||
                tileAt(view.w, view.w.center_xz) !== "partial_curated_snapshot")}>
              {walking ? "Return to orbit" : "First-person view"}
            </button>
            {(walking || walkNotice) && <div className="yp-status" role="status" data-testid="preview-walk-status">
              {walkNotice || "Keyboard required. The eye-level camera stops at rendered walls."}
            </div>}
            <div className="yp-status" role="status" data-testid="preview-status">
              {pending ? `Loading cell ${pending.join(", ")}…` : view ? `${view.buildings} buildings · ${view.roads} roads loaded` : "Geometry not loaded"}
            </div>
            {error && <div className="yp-error" role="alert">{error} <button onClick={retry}>Retry</button></div>}
            <div className="yp-grid" aria-label="Coverage of the loaded window">
              {Array.from({ length: 9 }, (_, i) => {
                const w = view?.w;
                if (!w) return <span key={i}>—</span>;
                const x = w.center_xz[0] - 1 + i % 3;
                const z = w.center_xz[1] - 1 + Math.floor(i/3);
                const t = w.tiles.find(v => v.xz[0] === x && v.xz[1] === z)!;
                const center = x === w.center_xz[0] && z === w.center_xz[1];
                return <span key={i} data-coverage={t.coverage} data-center={center}
                  title={`Cell ${x}, ${z}: ${coverageCopy[t.coverage]}`}>{coverageCopy[t.coverage]}</span>;
              })}
            </div>
          </div>
          <div className="yp-panel-section">
            <button type="button" className="yp-walk-toggle" aria-pressed={terrainOn}
              disabled={walking || !manifest || !view || !!graphicsError}
              onClick={()=>{setTerrainData(null);setProbe(null);setTerrainOn(v=>!v);}}>
              {terrainOn ? "Return to footprints" : "Open terrain reference"}
            </button>
            {terrainOn && !terrain && <div className="yp-status" role="status">
              {terrainError || "Reading the stored elevation grid…"}
            </div>}
            {terrainOn && terrain && <section className="yp-limit" aria-label="Terrain reference evidence"
              data-testid="preview-terrain" data-sample-sha256={terrain.sample_sha256}>
              <strong>Coarse elevation reference</strong>
              <p>{terrain.attribution}. {terrain.grid_n} × {terrain.grid_n} samples.
                Display heights are relative to the middle sample at natural scale.
                Click terrain or sample the current cell center.</p>
              <button type="button" className="yp-walk-toggle" disabled={!current || !manifest} onClick={()=>{
                if(current&&manifest){const size=manifest.tile_size_m;
                  setProbe(terrainProbe(terrain,(current[0]+.5)*size,(current[1]+.5)*size));
                }
              }}>Sample current cell center</button>
              <div className="yp-status" role="status" data-testid="preview-terrain-probe"
                data-probe={probe ? [probe.x,probe.z,probe.elevation].join(",") : undefined}>
                {probe ? `${probe.elevation.toFixed(2)} m as stored · x ${probe.x.toFixed(1)}, z ${probe.z.toFixed(1)} m`
                  : "No sampled point. Outside the stored grid, elevation is unavailable."}
              </div>
              <p>Interpolation only. Vertical datum is not verified here. No road grade, survey, clearance or walking simulation.</p>
              {district==="sf_embarcadero" && manifest && <PreviewTerrainRelief key={manifest.version} version={manifest.version} />}
            </section>}
          </div>
          <div className="yp-panel-section">
            <label className="yp-panel-label" htmlFor="yp-building">INSPECT A BUILDING</label>
            <select id="yp-building" data-testid="preview-building" value={selected?.id ?? ""}
              disabled={!!terrain || !view || !view.rendered.size} onChange={e => choose(e.target.value || null)}>
              <option value="">Pick in 3D or choose below</option>
              {view?.w.buildings.filter(f => view.rendered.has(f.id)).map(f =>
                <option key={f.id} value={f.id}>{typeof f.name === "string" && f.name ? f.name : f.id}</option>)}
            </select>
            {!terrain && selected && sourceBuilding && <div className="yp-picked" data-testid="preview-selected"
              data-id={selected.id} data-instance={selected.serial}>
              <strong>{name}</strong>
              <span>{sourceBuilding.height_m as number} m · source height</span>
              <small>{selected.id}</small>
            </div>}
          </div>
          <div className="yp-panel-section yp-limit">
            <strong>Geometry preview only</strong>
            <p>Flat roofs on level ground. The camera stops at rendered walls only. This footprint view has no terrain, interiors, surveyed clearance or pedestrian physics. Missing records don’t mean empty land.</p>
            {manifest && <p className="yp-source">{manifest.attribution}<br />
              {manifest.snapshot_utc ? `${manifest.snapshot_utc.slice(0,10)} · ` : ""}
              Snapshot {manifest.version.slice(0,10)}</p>}
          </div>
        </aside>
      </div>
    </main>
  );
}

import { useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Boxes, RotateCcw, Upload, X, Download } from "lucide-react";
import { api } from "../api";
import type { BuildingFootprint, PackRunResult } from "../types";
import { RoofViewport } from "./RoofViewport";
import { exportRoof } from "./exportRoof";
import "./RoofStudio.css";

type Grid = { district_id: string; building_id: string; clearance_mm: number; gap_mm: number; rotate: boolean };
type Layout = {
  grid: Grid; polygon_m: number[][]; centers_m: number[][]; width_m: number; length_m: number;
  height_m: number; slots_sha256: string;
  source: { building_name: string; snapshot_utc: string; attribution: string;
    module: { name: string; source: string; properties: { rated_power: { value: number } } } };
};
type Design = {
  roof_design: Grid & { slots_sha256: string; excluded: number[] };
  daily_load_kwh: number; battery_kwh: number;
};
type Props = { district: string; buildings: BuildingFootprint[]; selected: BuildingFootprint | null; onRun: () => void };
const pretty = new Intl.NumberFormat("en-US", {maximumFractionDigits: 2});

function reason(error: unknown) {
  const fallback = error instanceof Error ? error.message : "Could not process this roof.";
  try {
    const { detail } = JSON.parse(fallback);
    return typeof detail === "string" ? detail : "Check the dimensions and building selection.";
  } catch { return fallback; }
}

function exportDesign(design: Design) {
  const file = JSON.stringify({schema: "ymir.roof.v1", ...design}, null, 2);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([file], {type: "application/json"}));
  link.download = "ymir-" + design.roof_design.building_id + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function EnergyResults({result}: {result: PackRunResult}) {
  const metric = (index: number) => {
    const q = result.claims[index].quantity;
    return pretty.format(q.value) + (q.uncertainty ? " ± " + pretty.format(q.uncertainty) : "");
  };
  return <section data-testid="roof-results" className="roof-results" aria-live="polite">
    <h3>June 2026 · modeled kWh</h3>
    <table><thead><tr><th>Array</th><th>Solar</th><th>Imported</th><th>Unserved</th></tr></thead>
      <tbody><tr><th>None</th><td>0</td><td>{metric(2)}</td><td>{metric(4)}</td></tr>
      <tr><th>Design</th><td>{metric(1)}</td><td>{metric(3)}</td><td>{metric(5)}</td></tr></tbody></table>
    <p>Same battery and demand. Generated weather, modeled district grid and no diesel. ± shows the effect of the module power tolerance only.</p>
    <a data-testid="roof-proof" download href={"/api/proofpack/" + encodeURIComponent(result.run_id) + "/json"}>
      <Download size={14}/> Download Proof Pack
    </a>
  </section>;
}

export function RoofStudio({district, buildings, selected, onRun}: Props) {
  const roofs = useMemo(() => buildings.filter(b => b.roof_shape === "flat")
    .sort((a,b) => Number(Boolean(b.name))-Number(Boolean(a.name)) || a.id.localeCompare(b.id)), [buildings]);
  const candidate = roofs.find(b => b.id === selected?.id);
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [layout,setLayout] = useState<Layout>();
  const [grid,setGrid] = useState<Grid>({district_id: district, building_id: "", clearance_mm: 1000, gap_mm: 50, rotate: false});
  const [excluded,setExcluded] = useState<number[]>([]);
  const [battery,setBattery] = useState("30");
  const [load,setLoad] = useState("65");
  const [result,setResult] = useState<PackRunResult>();
  const [undo,setUndo] = useState<number[][]>([]);
  const [notice,setNotice] = useState("");
  const modified = !layout || Object.keys(grid).some(key => grid[key as keyof Grid] !== layout.grid[key as keyof Grid]);
  const count = (layout?.centers_m.length ?? 0)-excluded.length;
  const peak = count*(layout?.source.module.properties.rated_power.value ?? 0)/1000;
  const validInputs = Number(load)>=1 && Number(load)<=30000 && Number(battery)>=1 && Number(battery)<=20000;
  function invalidate() { setResult(undefined); setError(""); setNotice(""); }
  function edit(next: number[]) {
    if (busy || modified) return;
    invalidate();
    setUndo(history => [...history.slice(-29),excluded]);
    setExcluded(next);
  }
  function toggle(index: number) {
    edit(excluded.includes(index) ? excluded.filter(i => i!==index) : [...excluded,index].sort((a,b)=>a-b));
  }
  async function build(next: Grid, imported?: Design) {
    setBusy(true); setError(""); setNotice("");
    try {
      const fresh = await api.roofLayout<Layout>(next);
      const holes = imported?.roof_design.excluded ?? [];
      if (imported && (fresh.slots_sha256 !== imported.roof_design.slots_sha256 ||
          !Array.isArray(holes) || holes.some((n,i) => !Number.isInteger(n) || n < 0 ||
            n >= fresh.centers_m.length || (i>0 && holes[i-1]>=n)))) {
        throw new Error("This design does not match the current footprint or grid.");
      }
      setGrid(next); setLayout(fresh); setExcluded(holes); setUndo([]); setResult(undefined);
      if (imported) {
        setLoad(String(imported.daily_load_kwh)); setBattery(String(imported.battery_kwh));
        setNotice("Design loaded. Run the comparison to calculate fresh results.");
      }
    } catch (error) { setError(reason(error)); }
    finally { setBusy(false); }
  }
  function launch() {
    dialog.current?.showModal(); setOpen(true);
    if (busy) return;
    const fallback = roofs.find(b=>b.footprint_m2>300 && b.footprint_m2<1800) ?? roofs[0];
    if (!layout || (candidate && candidate.id !== layout.grid.building_id)) {
      const next = {...grid, building_id:(candidate ?? fallback).id};
      setGrid(next); void build(next);
    }
  }
  function design(): Design {
    return {roof_design:{...layout!.grid,slots_sha256:layout!.slots_sha256,excluded},
      battery_kwh:Number(battery),daily_load_kwh:Number(load)};
  }
  async function restore(file?: File) {
    if (!file || busy) return;
    try {
      if (file.size > 256*1024) throw new Error("Choose a roof design or roof proof under 256 KiB.");
      const doc = JSON.parse(await file.text());
      const data: Design = doc?.schema === "ymir.roof.v1" ? doc : doc?.pack_id==="energy_microgrid" ? doc.inputs : null;
      const config = data?.roof_design;
      if (!config || !Number.isFinite(data.battery_kwh) || data.battery_kwh<1 || data.battery_kwh>20000 ||
          !Number.isFinite(data.daily_load_kwh) || data.daily_load_kwh<1 || data.daily_load_kwh>30000 ||
          !Array.isArray(config.excluded)) throw new Error("Choose a Ymir roof design or roof Proof Pack.");
      if (config.district_id !== district) throw new Error("Open the original district before loading this design.");
      if (!roofs.some(b=>b.id===config.building_id)) throw new Error("Building unavailable in this district.");
      const {district_id,building_id,clearance_mm,gap_mm,rotate} = config;
      await build({district_id,building_id,clearance_mm,gap_mm,rotate}, data);
    } catch (error) { setError(reason(error)); }
  }
  async function run(e: FormEvent) {
    e.preventDefault();
    if (modified || busy || !validInputs || peak<0.5 || peak>5000) return;
    setBusy(true); invalidate();
    try {
      const output = await api.runPack("energy_microgrid", design());
      if (output.claims.length !== 6 || !output.envelope_inside || output.checks.some(c=>!c.passed) ||
          output.inputs.module_count!==count || Math.abs(output.claims[0].quantity.value-peak)>1e-6) {
        throw new Error("Layout or energy checks failed.");
      }
      setResult(output); onRun();
    } catch (error) { setError(reason(error)); }
    finally { setBusy(false); }
  }
  async function saveModel() {
    if (!layout || busy || modified) return;
    setBusy(true); setError("");
    try { await exportRoof(layout,excluded); }
    catch (error) { setError(reason(error)); }
    finally { setBusy(false); }
  }
  if (!roofs.length) return null;
  return <>
    <button type="button" className="pill-btn primary roof-open" data-testid="roof-open" onClick={launch}>
      <Boxes size={14}/> {candidate ? "Design on selected roof" : "Design a rooftop array"}
    </button>
    {createPortal(<dialog className="roof-studio" data-testid="roof-studio" ref={dialog}
      aria-labelledby="roof-title" onClose={()=>setOpen(false)} onKeyDown={e=>e.stopPropagation()}>
      <header><div><small>YMIR WORLD / DESIGN</small><h2 id="roof-title">Rooftop solar</h2></div>
        <button className="roof-close" data-testid="roof-close" title="Close editor" aria-label="Close editor" onClick={()=>dialog.current?.close()}><X size={19}/></button>
      </header>
      <div className="roof-body">
        <main>
          <div className="roof-stage">
            {open && layout && <RoofViewport polygon={layout.polygon_m} centers={layout.centers_m}
              width={layout.width_m} length={layout.length_m} height={layout.height_m} excluded={excluded} onToggle={toggle}/>}
            {(!layout || modified) && <div className="roof-mask">{busy ? "Fitting panels…" : "Build the grid to preview this footprint"}</div>}
          </div>
          <div className="roof-footer">
            <div><b data-testid="roof-count">{modified?"—":count}</b> of {modified?"—":layout?.centers_m.length} panels</div>
            <div><b data-testid="roof-peak">{modified?"—":pretty.format(peak)}</b> kWp</div>
            <button disabled={busy || modified || !undo.length} onClick={()=>{invalidate();setExcluded(undo[undo.length-1]);setUndo(undo.slice(0,-1));}} data-testid="roof-undo">
              <RotateCcw size={13}/> Undo</button>
            <button disabled={busy || modified || !excluded.length} onClick={()=>edit([])}>Restore all</button>
            <button disabled={busy || modified || !count} onClick={()=>void saveModel()} data-testid="roof-glb">
              <Download size={13}/> 3D model · GLB
            </button>
          </div>
          <p>Click a panel to remove or restore it. Drag to orbit and scroll to zoom. Use arrow keys and Enter on the canvas.</p>
        </main>
        <aside>
          <form onSubmit={e=>{e.preventDefault();void build(grid);}}>
            <fieldset disabled={busy}>
              <legend>01 &nbsp; Footprint</legend>
              <label>Building · {roofs.length} mapped flat roofs
                <select data-testid="roof-building" value={grid.building_id} onChange={e=>{invalidate();setGrid({...grid,building_id:e.target.value});}}>
                  {roofs.map(b => <option key={b.id} value={b.id}>{b.name ? b.name+" · " : ""}{b.id} · {Math.round(b.footprint_m2)} m²</option>)}
                </select>
              </label>
              <div className="roof-pair">{(["clearance_mm","gap_mm"] as const).map(key=>
                <label key={key}>{key==="gap_mm"?"Panel gap":"Edge margin"} · mm
                  <input data-testid={"roof-"+key} type="number" min={0} max={key==="gap_mm"?2000:10000} required
                    value={Number.isNaN(grid[key])?"":grid[key]} onChange={e=>{invalidate();setGrid({...grid,[key]:e.target.valueAsNumber});}}/>
                </label>)}</div>
              <label className="roof-check"><input data-testid="roof-rotate" type="checkbox" checked={grid.rotate}
                onChange={e=>{invalidate();setGrid({...grid,rotate:e.target.checked});}}/> Rotate modules 90°</label>
              <button data-testid="roof-build" disabled={!modified} type="submit">Build grid</button>
              {modified && layout && <p>Rebuilding clears panel removals. <button type="button" onClick={()=>{setGrid(layout.grid);invalidate();}}>Keep current grid</button></p>}
            </fieldset>
          </form>
          <form onSubmit={run}>
            <fieldset disabled={busy || modified}>
              <legend>02 &nbsp; Compare with no array</legend>
              <div className="roof-pair">
                <label>Battery · kWh<input type="number" min={1} max={20000} step="any" required value={battery}
                  data-testid="roof-battery" onChange={e=>{invalidate();setBattery(e.target.value);}}/></label>
                <label>Load · kWh/day<input type="number" min={1} max={30000} step="any" required value={load}
                  data-testid="roof-load" onChange={e=>{invalidate();setLoad(e.target.value);}}/></label>
              </div>
              {!modified && (peak<0.5 || peak>5000) && <p role="status">Select a layout between 0.5 and 5,000 kWp. Try a different margin or building.</p>}
              <button data-testid="roof-run" className="roof-action" type="submit" disabled={peak<0.5 || peak>5000 || !validInputs}>
                {busy?"Working…":"Run energy comparison"}
              </button>
            </fieldset>
          </form>
          {error && <p role="alert" data-testid="roof-error">{error}</p>}
          {notice && <p role="status">{notice}</p>}
          {result && <EnergyResults result={result}/>}
          <div className="roof-pair">
            <button disabled={busy || modified || !validInputs} onClick={()=>exportDesign(design())} data-testid="roof-save"><Download size={14}/> Save design</button>
            <button disabled={busy} onClick={()=>picker.current?.click()}><Upload size={14}/> Open design</button>
            <input hidden ref={picker} type="file" accept=".json" data-testid="roof-file" onChange={e=>{void restore(e.target.files?.[0]);e.target.value="";}}/>
          </div>
          <p>Save before switching sites. Opening a design or roof proof imports inputs only and replaces this draft.</p>
          {layout && !modified && <div className="roof-source">
            <a href={layout.source.module.source} target="_blank" rel="noreferrer">{layout.source.module.name} ↗</a>
            <p>Horizontal modules · {layout.width_m} × {layout.length_m} m including dimensional tolerance. Generic silicon performance model.</p>
            <p>Concept only. Flat roof assumed. Obstructions, shadows, access rules and structural capacity need separate checks.</p>
            <p>{layout.source.attribution} · {layout.source.snapshot_utc.slice(0,10)}</p>
          </div>}
        </aside>
      </div>
    </dialog>,document.body)}
  </>;
}

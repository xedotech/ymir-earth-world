import {useEffect,useState} from "react";

type Profile={z_m:number; x_m:number[]; stored_rel_m:number[]; usgs_rel_m:number[]};
type Relief={profiles:Profile[]; source_snapshot_sha256:string; sources:{reference_fetched_date:string}};
const num=(x:unknown):x is number=>typeof x==="number"&&Number.isFinite(x)&&Math.abs(x)<1e4;
function verify(value:unknown,version:string):Relief|null{
  if(!value||typeof value!=="object")return null;
  const v=value as Record<string,unknown>,s=v.sources as Record<string,unknown>|null|undefined;
  if(v.schema!=="ymir.terrain-relief-reference.v1"||v.district_id!=="sf_embarcadero"||v.version!==version||
    typeof v.source_snapshot_sha256!=="string"||!/^[a-f0-9]{64}$/.test(v.source_snapshot_sha256)||
    !s||s.datum!=="separate_anchor_zero_no_vertical_transform"||s.reference_type!=="different_product_not_ground_truth"||
    typeof s.reference_fetched_date!=="string"||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s.reference_fetched_date)||
    !Array.isArray(v.profiles)||v.profiles.length!==6)return null;
  if(!v.profiles.every(p=>p&&num(p.z_m)&&Array.isArray(p.x_m)&&p.x_m.length===7&&p.x_m.every((x:unknown,i:number)=>num(x)&&(!i||x>p.x_m[i-1]))&&
    ["stored_rel_m","usgs_rel_m"].every(k=>Array.isArray(p[k])&&p[k].length===7&&p[k][0]===0&&p[k].every(num))))return null;
  return v as Relief;
}
export default function PreviewTerrainRelief({version}:{version:string}){
  const [open,setOpen]=useState(false),[relief,setRelief]=useState<Relief|null>(null),[error,setError]=useState(false),[pick,setPick]=useState(0);
  useEffect(()=>{
    if(!open)return;
    const ctl=new AbortController();
    async function load(){
      try{
        const r=await fetch("/api/earth/district-tiles/sf_embarcadero/terrain-relief?version="+version,{signal:ctl.signal});
        const d=r.ok?verify(await r.json(),version):null;
        if(!ctl.signal.aborted){setRelief(d);setError(!d);}
      }catch{if(!ctl.signal.aborted)setError(true);}
    }
    void load();return ()=>ctl.abort();
  },[open,version]);
  const q=relief?.profiles[pick];
  const heights=q?[...q.stored_rel_m,...q.usgs_rel_m]:[0,1];
  const lo=Math.min(...heights,0),hi=Math.max(...heights,lo+.5);
  const px=(x:number)=>q?12+216*(x-q.x_m[0])/(q.x_m[6]-q.x_m[0]):12;
  const py=(y:number)=>78-64*(y-lo)/(hi-lo);
  const line=(h:number[])=>q?h.map((y,i)=>`${px(q.x_m[i])},${py(y)}`).join(" "):"";
  const diff=(x:number)=>Math.abs(x).toFixed(2);
  return <section className="yp-relief" aria-label="Independent elevation product comparison">
    <button type="button" className="yp-walk-toggle" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
      {open?"Hide USGS comparison":"Compare relative elevation with USGS"}
    </button>
    {open && <div data-testid="preview-relief">
      {(!q||!relief) ? <p role="status">{error?"Comparison unavailable for this snapshot.":"Loading the saved USGS comparison…"}</p> :
        <>
          <p>Each surface starts at zero at its first sample. The vertical datums are not aligned. Surface and bare-earth elevations are different measurements.</p>
          <label>East–west profile
            <select value={pick} onChange={e=>setPick(Number(e.target.value))}>
              {relief.profiles.map((p,i)=><option key={p.z_m} value={i}>z {p.z_m} m</option>)}
            </select>
          </label>
          <svg className="yp-relief-chart" viewBox="0 0 240 92" role="img" aria-label="Comparison of two relative elevation profiles">
            <line x1="12" x2="228" y1={py(0)} y2={py(0)} stroke="#54717b" strokeDasharray="4 4"/>
            <polyline points={line(q.stored_rel_m)} fill="none" stroke="#85d7bc" strokeWidth="2"/>
            <polyline points={line(q.usgs_rel_m)} fill="none" stroke="#fac188" strokeWidth="2"/>
          </svg>
          <p><span className="yp-relief-stored">Stored surface</span> · <span className="yp-relief-usgs">USGS bare earth</span></p>
          <p data-testid="preview-relief-gap">Largest relative difference: {diff(Math.max(...q.stored_rel_m.map((x,i)=>Math.abs(x-q.usgs_rel_m[i]))))} m.</p>
          <details><summary>Seven matched coordinates</summary>
            <table><thead><tr><th>x (m)</th><th>Stored Δm</th><th>USGS Δm</th></tr></thead>
            <tbody>{q.x_m.map((x,i)=><tr key={x}><td>{x}</td><td>{q.stored_rel_m[i].toFixed(2)}</td><td>{q.usgs_rel_m[i].toFixed(2)}</td></tr>)}</tbody></table>
          </details>
          <p><a href="https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer">USGS 3DEP export</a>, retrieved {relief.sources.reference_fetched_date}. Not a survey match, road grade, or walking clearance.</p>
        </>}
    </div>}
  </section>;
}

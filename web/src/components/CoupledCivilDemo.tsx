import { useEffect, useRef, useState } from "react";
import { Download, Layers } from "lucide-react";
import { api, BackendOfflineError, originOf, requireRun } from "../api";
import type { CoupledBinding, CoupledContextResponse, CoupledRunResult, PackRunResult } from "../types";

import { beamRevision, bindBeamResult, DEFAULT_HEIGHT_M, DEFLECTION_GAIN, type CivilBeamState } from "./civilBeam";

const CHAIN = "cfd_to_fea_reliability";
type Step = CoupledRunResult["steps"][number];
interface CivilRun {
  location: string;
  cfd: PackRunResult;
  fea: PackRunResult;
  binding: CoupledBinding | null;
  contextId?: string;
  beamResult: NonNullable<CivilBeamState["result"]>;
}

function civilNode(out: CoupledRunResult, node: string, pack: string): [Step, PackRunResult] {
  const step = out.steps?.find(s => s.node_id === node);
  const result = requireRun(out.results?.[node], pack);
  if (!step || step.pack_id !== pack || step.run_id !== result.run_id)
    throw new Error("The live API did not return both matching solver nodes.");
  return [step, result];
}

function recordedBinding(
  record: CoupledContextResponse, cfdStep: Step, feaStep: Step, cfd: PackRunResult, fea: PackRunResult, locationId: string,
): CoupledBinding | null {
  const ctx = record?.context;
  if (originOf(record) !== "live" || record?.ancestry?.status !== "recorded" || record.context_id !== feaStep.context_id ||
      !ctx || ctx.chain_id !== CHAIN || ctx.location_id !== locationId || ctx.node_id !== "fea" || ctx.run_id !== fea.run_id ||
      !Array.isArray(ctx.bindings) || ctx.bindings.length !== 1) return null;
  const binding = ctx.bindings[0];
  const claim = binding && cfd.claims.find(c => c.claim_id === binding.source_claim_id);
  if (!binding || binding.source_node !== "cfd" || binding.source_context_id !== cfdStep.context_id ||
      binding.target_node !== "fea" || binding.target_param !== "tip_load_N" ||
      binding.source_unit !== "N" || binding.target_unit !== "N" || !claim || claim.quantity.unit !== binding.source_unit ||
      claim.trust !== binding.source_trust || !Number.isFinite(binding.transferred_value) ||
      binding.transferred_value !== claim.quantity.value || binding.transferred_value !== fea.inputs.tip_load_N)
    return null;
  return binding;
}

function NodeEvidence({ label, result }: { label: string; result: PackRunResult }) {
  return (
    <div className="coupled-node">
      <strong>{label}</strong>
      <span>{result.claims[0].statement}: <b>{result.claims[0].quantity.value} {result.claims[0].quantity.unit}</b></span>
      <span>{result.envelope_inside ? "Inside the solver's stated input limits." : "Outside the solver's stated input limits."}</span>
      <code>Run: {result.run_id}</code>
    </div>
  );
}

export function CoupledCivilDemo({ locationId, districtId, districtLabel, disabled, onRun, onBeamChange, canViewBeam, onViewBeam }: {
  locationId: string; districtId: string | null; districtLabel?: string; disabled: boolean; onRun: () => void;
  onBeamChange: (next: CivilBeamState | null) => void; canViewBeam: boolean; onViewBeam: () => void;
}) {
  const [re, setRe] = useState(100);
  const [speed, setSpeed] = useState(18);
  const [heightM, setHeightM] = useState(DEFAULT_HEIGHT_M);
  const [history, setHistory] = useState<number[]>([]);
  const revision = beamRevision(locationId, heightM);
  const [pending, setPending] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [run, setRun] = useState<CivilRun | null>(null);
  const [runError, setRunError] = useState("");
  const [exportError, setExportError] = useState("");
  const request = useRef<AbortController | null>(null);
  const download = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); download.current?.abort(); }, []);
  useEffect(() => {
    onBeamChange({ locationId, districtId, revision, heightM, result: run?.beamResult ?? null });
  }, [onBeamChange, locationId, districtId, revision, heightM, run]);
  useEffect(() => () => onBeamChange(null), [onBeamChange]);

  const edit = (next: number) => {
    if (!Number.isFinite(next) || next === heightM) return;
    setHistory(prev => [...prev.slice(-7), heightM]);
    setHeightM(next);
    clear();
  };
  const undo = () => {
    if (!history.length) return;
    setHeightM(history[history.length - 1]);
    setHistory(prev => prev.slice(0, -1));
    clear();
  };

  const clear = () => {
    setRun(null);
    setRunError("");
    setExportError("");
  };

  const solve = async () => {
    if (pending || downloading) return;
    const ctl = new AbortController();
    request.current?.abort();
    request.current = ctl;
    clear();
    setPending(true);
    try {
      const out = await api.runCoupledChain(CHAIN, locationId, { reynolds_number: re, lid_velocity_m_s: speed, beam_height_m: heightM }, ctl.signal);
      if (originOf(out) !== "live" || out?.chain_id !== CHAIN || out.location_id !== locationId)
        throw new Error("The requested live chain result was not returned.");
      const [cfdStep, cfd] = civilNode(out, "cfd", "cfd_navier_stokes_2d");
      const [feaStep, fea] = civilNode(out, "fea", "structural_fea_2d");
      if (cfd.inputs.reynolds_number !== re || cfd.inputs.lid_velocity_m_s !== speed || typeof out.location !== "string")
        throw new Error("The solver returned results for different inputs.");
      let binding: CoupledBinding | null = null;
      if (out.ancestry_status === "recorded" && /^ctx_[a-f0-9]{64}$/.test(feaStep.context_id || "") &&
          /^ctx_[a-f0-9]{64}$/.test(cfdStep.context_id || "")) {
        try {
          const context = await api.coupledContext(feaStep.context_id!, ctl.signal);
          binding = recordedBinding(context, cfdStep, feaStep, cfd, fea, locationId);
        } catch {
          // A live numerical result is still displayable; no ancestry link is available.
        }
      }
      if (ctl.signal.aborted) return;
      const contextId = binding ? feaStep.context_id : undefined;
      const beamResult = bindBeamResult(fea, heightM, contextId);
      setRun({ location: out.location, cfd, fea, binding, contextId, beamResult });
      onRun();
    } catch (error) {
      if (!ctl.signal.aborted)
        setRunError(error instanceof BackendOfflineError ? "This demo needs a live solver. There is no recorded replay for this chain." :
          "No usable live chain result was received for these inputs.");
    } finally {
      if (!ctl.signal.aborted) setPending(false);
    }
  };

  const exportProof = async () => {
    if (!run?.contextId || downloading) return;
    const ctl = new AbortController();
    download.current = ctl;
    setExportError("");
    setDownloading(true);
    try {
      const bundle = await api.coupledProofPack(run.fea.run_id, run.contextId, ctl.signal);
      if (ctl.signal.aborted) return;
      if (originOf(bundle) !== "live" || bundle?.ancestry?.status !== "recorded" || bundle.ancestry.context_id !== run.contextId)
        throw new Error("The export did not include this chain record.");
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${run.fea.run_id}_${run.contextId}_proofpack.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!ctl.signal.aborted) setExportError("The API did not return a Proof Pack for this exact chain record. Nothing was downloaded.");
    } finally {
      if (!ctl.signal.aborted) setDownloading(false);
    }
  };

  return (
    <section className="card coupled-demo" aria-label="Airflow to structure demo" aria-busy={pending}>
      <div className="card-title"><span><Layers size={12} /> Airflow to structure</span></div>
      <p className="evidence-note">A 2D cavity run estimates an air load and passes it to a cantilever model. The prescribed speed is not measured district wind.</p>
      <div className="coupled-controls">
        <label>Airflow speed
          <select value={speed} disabled={pending || downloading} onChange={e => { setSpeed(Number(e.target.value)); clear(); }}>
            <option value={12}>12 m/s</option>
            <option value={18}>18 m/s</option>
          </select>
        </label>
        <label>Reynolds number
          <select value={re} disabled={pending || downloading} onChange={e => { setRe(Number(e.target.value)); clear(); }}>
            <option value={100}>100</option>
            <option value={160}>160</option>
          </select>
        </label>
      </div>
      <div className="coupled-controls">
        <label>Beam section depth
          <select value={heightM} disabled={pending || downloading} onChange={e => edit(Number(e.target.value))}>
            <option value={0.08}>80 mm</option><option value={0.12}>120 mm</option>
            <option value={0.18}>180 mm</option><option value={0.24}>240 mm</option>
          </select>
        </label>
        <button type="button" className="pill-btn" onClick={undo} disabled={!history.length || pending || downloading}>Undo beam edit</button>
        <button type="button" className="pill-btn" onClick={onViewBeam} disabled={!canViewBeam}>View test beam</button>
      </div>
      <p className="evidence-note">{districtLabel ? `Synthetic beam study in ${districtLabel}, not an existing structure.` : "Numerical study only at this location. The in-scene beam is available in London South Bank and Lagos Victoria Island."} Beam revision: <code>{revision}</code>. The solid beam is drawn at model scale; the orange modeled curve is exaggerated {DEFLECTION_GAIN}×.</p>
      {!run && <p className="evidence-note" role="status">No current solver result for this beam and load.</p>}
      <button type="button" className="pill-btn primary" disabled={disabled || pending || downloading} onClick={solve}>
        {pending ? "Running airflow and structure…" : "Run airflow → structure"}
      </button>
      {runError && <p className="evidence-note" role="alert">{runError}</p>}
      {run && (
        <section className="coupled-evidence" aria-label="Coupled run evidence">
          <strong>Live numerical run · {run.location}</strong>
          <span>Beam revision: <code>{revision}</code> · Tip deflection {run.beamResult.deflectionMm} mm</span>
          <span>Independent field validation: not established. These are model results, not a structural safety assessment.</span>
          <NodeEvidence label="Source: airflow model" result={run.cfd} />
          <NodeEvidence label="Destination: cantilever model" result={run.fea} />
          {run.binding ? (
            <div className="coupled-node coupled-binding">
              <strong>Recorded model handoff</strong>
              <span>{run.binding.transferred_value} {run.binding.target_unit} from airflow → cantilever tip load.</span>
              <span>Source claim status: {run.binding.source_trust.toLowerCase()} (solver checks, not field evidence).</span>
              <details>
                <summary>Inspect source claim and run records</summary>
                <code>Source claim: {run.binding.source_claim_id}</code>
                <code>Source record: {run.binding.source_context_id}</code>
                <code>Destination record: {run.contextId}</code>
              </details>
              <button type="button" className="pill-btn" disabled={downloading} onClick={exportProof}>
                <Download size={12} /> {downloading ? "Checking export…" : "Download context-bound Proof Pack JSON"}
              </button>
              {exportError && <p role="alert" className="evidence-note">{exportError}</p>}
            </div>
          ) : <strong>Chain ancestry unavailable. No context-bound Proof Pack can be offered.</strong>}
        </section>
      )}
    </section>
  );
}

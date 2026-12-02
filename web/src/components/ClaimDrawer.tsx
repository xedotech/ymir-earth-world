import React, { useState } from "react";
import { CheckCircle2, Download, FileCheck, ShieldCheck, Upload, X, XCircle } from "lucide-react";
import { api } from "../api";
import type { Claim, RealityGapEntry } from "../types";

interface ClaimDrawerProps {
  mode: "claim" | "ledger" | "gap" | "connectors" | null;
  selectedClaim: Claim | null;
  allClaims: Claim[];
  realityGaps: RealityGapEntry[];
  onClose: () => void;
  onSelectClaim: (c: Claim) => void;
  onRefreshGaps: () => void;
}

export const ClaimDrawer: React.FC<ClaimDrawerProps> = ({
  mode,
  selectedClaim,
  allClaims,
  realityGaps,
  onClose,
  onSelectClaim,
  onRefreshGaps,
}) => {
  const [verifyMsg, setVerifyMsg] = useState<string>("");
  const [csvMsg, setCsvMsg] = useState<string>("");
  const [manifestJson, setManifestJson] = useState<string>("");

  if (!mode) return null;

  const loadManifest = async () => {
    const data = await api.agentToolsManifest();
    setManifestJson(JSON.stringify(data, null, 2));
  };

  const handleTamperVerify = async (runId: string, tamper: boolean) => {
    try {
      const res = await fetch(api.proofPackJsonUrl(runId));
      const bundle = (await res.json()) as Record<string, unknown>;
      if (tamper) {
        const inputs = { ...(bundle.inputs as Record<string, unknown>) };
        const firstNumKey = Object.keys(inputs).find((k) => typeof inputs[k] === "number");
        if (firstNumKey) inputs[firstNumKey] = Number(inputs[firstNumKey]) + 0.001;
        bundle.inputs = inputs;
      }
      const report = await api.verifyProofPack(bundle);
      setVerifyMsg(
        `${report.verified ? "PASS" : "TAMPER DETECTED"}: ${String(report.reason)} (manifest=${String(report.manifest_intact)}, outputs=${String(report.outputs_match)})`
      );
    } catch (e) {
      setVerifyMsg(`Error: ${String(e)}`);
    }
  };

  const handleSampleFieldCsv = async () => {
    const sample = "timestamp,predicted,measured\n2026-01,94.2,91.8\n2026-02,92.8,89.5\n2026-03,91.1,87.4\n2026-04,89.6,85.2\n";
    const file = new File([sample], "field_bms_sample.csv", { type: "text/csv" });
    try {
      const rep = await api.calibrateCsv("battery_electrochem", "Harsh-Climate Field BMS Telemetry (LFP 30kWh)", file);
      setCsvMsg(`Calibrated: MAE = ${rep.mae_pct}% (max err ${rep.max_error_pct}%, status=${rep.calibrated ? "CALIBRATED" : "NEEDS TUNING"})`);
      onRefreshGaps();
    } catch (e) {
      setCsvMsg(`Upload failed: ${String(e)}`);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const rep = await api.calibrateCsv("energy_microgrid", file.name, file);
      setCsvMsg(`Calibrated '${file.name}': MAE = ${rep.mae_pct}% (${rep.calibrated ? "CALIBRATED" : "OUT OF TOLERANCE"})`);
      onRefreshGaps();
    } catch (err) {
      setCsvMsg(`CSV error: ${String(err)}`);
    }
  };

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <div className="drawer-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <div>
            <div className="font-display" style={{ fontSize: 18, fontWeight: 700 }}>
              {mode === "claim" && "Zoom to Source · Claim Provenance"}
              {mode === "ledger" && "Append-Only Claim Ledger"}
              {mode === "gap" && "Public Reality-Gap Meter & Field Calibration"}
              {mode === "connectors" && "External AI Agent Connectors (MCP / REST)"}
            </div>
            <div style={{ fontSize: 11, color: "var(--ymir-cream-dim)" }}>
              Every numeric figure is solver-authored, unit-checked, and SHA-256 hashed.
            </div>
          </div>
          <button className="pill-btn" onClick={onClose} aria-label="Close drawer">
            <X size={15} />
          </button>
        </div>

        <div className="panel-scroll">
          {mode === "claim" && selectedClaim && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>{selectedClaim.claim_id}</span>
                  <span className={`badge badge-${selectedClaim.trust.toLowerCase()}`}>{selectedClaim.trust}</span>
                </div>
                <div style={{ fontSize: 14, marginBottom: 8 }}>{selectedClaim.statement}</div>
                <div className="font-mono" style={{ fontSize: 22, fontWeight: 700, color: "var(--ymir-cyan)" }}>
                  {selectedClaim.quantity.value} ± {selectedClaim.quantity.uncertainty} {selectedClaim.quantity.unit}
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                  <span className="badge badge-calibrated">{selectedClaim.calibration}</span>
                  <span className="badge badge-speculative">{selectedClaim.provenance.fidelity_rung}</span>
                  {selectedClaim.world_kind === "HYPOTHESIS" && <span className="badge badge-hypothesis">HYPOTHESIS WORLD</span>}
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Solver & Cryptographic Provenance</span>
                </div>
                <div className="font-mono" style={{ fontSize: 11, lineHeight: 1.7, color: "var(--ymir-cream-dim)" }}>
                  <div>Solver: {selectedClaim.provenance.solver} ({selectedClaim.provenance.solver_version})</div>
                  <div>Wall Time: {selectedClaim.provenance.wall_time_ms} ms</div>
                  <div>Envelope: {selectedClaim.envelope_status}</div>
                  <div>inputs_sha256: {selectedClaim.provenance.inputs_sha256.slice(0, 32)}…</div>
                  <div>outputs_sha256: {selectedClaim.provenance.outputs_sha256.slice(0, 32)}…</div>
                </div>
              </div>

              <div className="card">
                <div className="card-title">Verification Harness Checks</div>
                {selectedClaim.checks.map((ch) => (
                  <div key={ch.name} style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 6, fontSize: 12 }}>
                    {ch.passed ? <CheckCircle2 size={15} color="#34d399" /> : <XCircle size={15} color="#f87171" />}
                    <div>
                      <div className="font-mono" style={{ fontSize: 11, fontWeight: 600 }}>{ch.name}</div>
                      <div style={{ color: "var(--ymir-cream-dim)", fontSize: 11 }}>{ch.detail}</div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="card">
                <div className="card-title">Proof Pack Export & Independent Tamper Test</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <a className="pill-btn primary" href={api.proofPackPdfUrl(selectedClaim.run_id)} target="_blank" rel="noreferrer">
                    <Download size={13} /> Download PDF
                  </a>
                  <a className="pill-btn" href={api.proofPackJsonUrl(selectedClaim.run_id)} target="_blank" rel="noreferrer">
                    <Download size={13} /> Export JSON
                  </a>
                  <button className="pill-btn" onClick={() => handleTamperVerify(selectedClaim.run_id, false)}>
                    <FileCheck size={13} /> Rerun & Verify
                  </button>
                  <button className="pill-btn" onClick={() => handleTamperVerify(selectedClaim.run_id, true)}>
                    <ShieldCheck size={13} /> Test 1-Byte Tamper
                  </button>
                </div>
                {verifyMsg && (
                  <div className="font-mono" style={{ marginTop: 8, fontSize: 11, color: verifyMsg.startsWith("PASS") ? "var(--ymir-green)" : "var(--ymir-red)" }}>
                    {verifyMsg}
                  </div>
                )}
              </div>
            </>
          )}

          {mode === "ledger" &&
            allClaims.map((c) => (
              <button
                key={c.claim_id}
                className="kpi-tile"
                style={{ width: "100%" }}
                onClick={() => onSelectClaim(c)}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="font-mono" style={{ fontSize: 10, color: "var(--ymir-amber)" }}>
                    {c.claim_id} · {c.provenance.pack_id}
                  </span>
                  <span className={`badge badge-${c.trust.toLowerCase()}`}>{c.trust}</span>
                </div>
                <div style={{ fontSize: 12, marginTop: 4 }}>{c.statement}</div>
                <div className="font-mono" style={{ fontSize: 13, color: "var(--ymir-cyan)", marginTop: 3 }}>
                  {c.quantity.value} ± {c.quantity.uncertainty} {c.quantity.unit}
                </div>
              </button>
            ))}

          {mode === "gap" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>Upload Field Telemetry CSV (BMS / Inverter / Sensor Calibration)</span>
                </div>
                <p style={{ fontSize: 12, color: "var(--ymir-cream-dim)", marginTop: 0 }}>
                  Close the reality gap with real-world measurements. CSV columns: <code className="font-mono">predicted,measured</code>.
                </p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <label className="pill-btn primary">
                    <Upload size={13} /> Upload CSV
                    <input type="file" accept=".csv" style={{ display: "none" }} onChange={handleCsvUpload} />
                  </label>
                  <button className="pill-btn" onClick={handleSampleFieldCsv}>
                    Run Sample Harsh-Climate BMS CSV
                  </button>
                </div>
                {csvMsg && <div className="font-mono" style={{ marginTop: 8, fontSize: 11, color: "var(--ymir-cyan)" }}>{csvMsg}</div>}
              </div>

              {realityGaps.map((g) => (
                <div key={g.gap_id} className="card">
                  <div className="card-title">
                    <span>{g.pack_id}</span>
                    <span className={`badge ${g.calibrated ? "badge-calibrated" : "badge-warn"}`}>
                      {g.calibrated ? `CALIBRATED · MAE ${g.mae_pct}%` : `GAP ${g.mae_pct}%`}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{g.anchor_name}</div>
                  <div style={{ fontSize: 11, color: "var(--ymir-cream-dim)", margin: "4px 0" }}>{g.anchor_source}</div>
                  <div className="font-mono" style={{ fontSize: 11, color: "var(--ymir-amber)" }}>
                    MAE: {g.mae_pct}% · Max Error: {g.max_error_pct}% · RMSE: {g.rmse}
                  </div>
                </div>
              ))}
            </>
          )}

          {mode === "connectors" && (
            <div className="card">
              <div className="card-title">
                <span>MCP / REST Tool Bridge for External AI Agents</span>
                <button className="pill-btn" onClick={loadManifest}>Load Live Manifest</button>
              </div>
              <p style={{ fontSize: 12, color: "var(--ymir-cream-dim)" }}>
                External AI agents (Claude, Codex, Gemini, custom researcher agents) connect to{" "}
                <code className="font-mono">GET /api/agents/tools</code> and execute governed physics packs via{" "}
                <code className="font-mono">POST /api/agents/call</code>. Every tool call is tier-screened and committed to the append-only Claim Ledger.
              </p>
              <pre
                className="font-mono dark-scroll"
                style={{
                  background: "rgba(0,0,0,0.52)",
                  padding: 10,
                  borderRadius: 8,
                  fontSize: 10.5,
                  maxHeight: 420,
                  overflowY: "auto",
                  overflowX: "hidden",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  color: "var(--ymir-cyan)",
                }}
              >
                {manifestJson || 'Click "Load Live Manifest" to inspect all 19 registered scientific tool contracts.'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

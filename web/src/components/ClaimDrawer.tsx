import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  FileCheck,
  KeyRound,
  ShieldCheck,
  Trash2,
  Upload,
  X,
  XCircle,
} from "lucide-react";
import { api, getStoredApiKey, setStoredApiKey } from "../api";
import type { ApiKeyRecord, Claim, RealityGapEntry } from "../types";

interface ClaimDrawerProps {
  mode: "claim" | "ledger" | "gap" | "connectors" | "cloud" | null;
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

  const [comparison, setComparison] = useState<
    Awaited<ReturnType<typeof api.batteryReferenceComparison>> | null
  >(null);
  const [comparisonUnavailable, setComparisonUnavailable] = useState(false);

  useEffect(() => {
    if (mode !== "gap") return;
    let active = true;
    setComparison(null);
    setComparisonUnavailable(false);
    api.batteryReferenceComparison().then((result) => {
      if (active) setComparison(result);
    }).catch(() => {
      if (active) setComparisonUnavailable(true);
    });
    return () => { active = false; };
  }, [mode]);

  // Cloud & API Key Manager States
  const [keysData, setKeysData] = useState<{
    require_auth: boolean;
    database_backend: string;
    keys: ApiKeyRecord[];
  } | null>(null);
  const [ownerName, setOwnerName] = useState<string>("Lab Researcher");
  const [orgName, setOrgName] = useState<string>("Ymir Partner Lab");
  const [keyTier, setKeyTier] = useState<string>("T1_VERIFIED_PRO");
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<ApiKeyRecord | null>(null);
  const [activeKeyInput, setActiveKeyInput] = useState<string>(() => getStoredApiKey());
  const [cloudMsg, setCloudMsg] = useState<string>("");

  const refreshKeys = () => {
    api
      .listApiKeys()
      .then(setKeysData)
      .catch((e) => setCloudMsg(`Error loading keys: ${String(e)}`));
  };

  useEffect(() => {
    if (mode === "cloud") {
      refreshKeys();
    }
  }, [mode]);

  if (!mode) return null;

  const loadManifest = async () => {
    const data = await api.agentToolsManifest();
    setManifestJson(JSON.stringify(data, null, 2));
  };

  const handleCreateKey = async () => {
    try {
      const created = await api.createApiKey(ownerName, orgName, keyTier);
      setNewlyCreatedKey(created);
      setCloudMsg(`Issued key ${created.key_id}. Copy and save it now — only the SHA-256 hash is stored.`);
      refreshKeys();
    } catch (e) {
      setCloudMsg(`Failed to create key: ${String(e)}`);
    }
  };

  const handleUseKeyInBrowser = (secret: string) => {
    setStoredApiKey(secret);
    setActiveKeyInput(secret);
    navigator.clipboard?.writeText(secret).catch(() => {});
    setCloudMsg("API key copied and activated for live browser requests (X-Ymir-API-Key).");
  };

  const handleRevokeKey = async (keyId: string) => {
    try {
      await api.revokeApiKey(keyId);
      setCloudMsg(`Revoked key ${keyId}. Requests with this key will now return HTTP 401.`);
      refreshKeys();
    } catch (e) {
      setCloudMsg(`Revoke failed: ${String(e)}`);
    }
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
              {mode === "cloud" && "API Keys, Multi-Tenant Auth & Cloud Alpha"}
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

              <div className="card">
                <div className="card-title">NASA B0005 measured capacity</div>
                <p>Full battery model: not comparable. Cell parameters and full test conditions aren’t matched.</p>
                {comparison && (
                  <p>
                    Across {comparison.all_after_baseline.count} discharges after baseline, the standalone curve’s
                    mean error was {comparison.all_after_baseline.quadratic.mae_percentage_points.toFixed(2)}
                    {" percentage points (no-fade baseline: "}
                    {comparison.all_after_baseline.no_fade.mae_percentage_points.toFixed(2)}
                    {"). This check does not calibrate the battery model."}
                  </p>
                )}
                {comparisonUnavailable && <p>Measured comparison unavailable. No bundled result was substituted.</p>}
              </div>

              {realityGaps.map((g) => {
                const legacyBattery = g.pack_id === "battery_electrochem" &&
                  g.anchor_name === "NASA PCoE B0005 18650 Capacity Fade (168 cycles)";
                return (
                <div key={g.gap_id} className="card">
                  <div className="card-title">
                    <span>{g.pack_id}</span>
                    <span className={`badge ${g.calibrated && !legacyBattery ? "badge-calibrated" : "badge-warn"}`}>
                      {legacyBattery ? "LEGACY BUNDLED CHECK" :
                        g.calibrated ? `CALIBRATED · MAE ${g.mae_pct}%` : `GAP ${g.mae_pct}%`}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{g.anchor_name}</div>
                  <div style={{ fontSize: 11, color: "var(--ymir-cream-dim)", margin: "4px 0" }}>{g.anchor_source}</div>
                  <div className="font-mono" style={{ fontSize: 11, color: "var(--ymir-amber)" }}>
                    MAE: {g.mae_pct}% · Max Error: {g.max_error_pct}% · RMSE: {g.rmse}
                  </div>
                </div>
                );
              })}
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
                <code className="font-mono">GET /api/agents/tools</code> and execute governed physics packs &amp; EPC quote audits via{" "}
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
                {manifestJson || 'Click "Load Live Manifest" to inspect all 27 registered scientific tool contracts.'}
              </pre>
            </div>
          )}

          {mode === "cloud" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span><Cloud size={12} /> Cloud Infrastructure Status</span>
                  <span className="badge badge-calibrated">{keysData?.database_backend || "sqlite-wal"}</span>
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
                  <span className={`badge ${keysData?.require_auth ? "badge-verified" : "badge-warn"}`}>
                    AUTH: {keysData?.require_auth ? "ENFORCED (YMIR_REQUIRE_AUTH=true)" : "OPEN ALPHA (OPTIONAL KEY)"}
                  </span>
                  <span className="badge badge-verified">POSTGRES + SQLITE WAL READY</span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ymir-cream-dim)", lineHeight: 1.5 }}>
                  One-click deploy manifests included: <code className="font-mono">render.yaml</code>,{" "}
                  <code className="font-mono">fly.toml</code>, <code className="font-mono">Dockerfile</code>, and{" "}
                  <code className="font-mono">docker-compose.yml</code> (PostgreSQL 16 + append-only trigger).
                </div>
              </div>

              <div className="card">
                <div className="card-title">
                  <span><KeyRound size={12} /> Issue Multi-Tenant API Key</span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 8 }}>
                  <div>
                    <div className="control-label"><span>Owner</span></div>
                    <input type="text" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} placeholder="Owner name" />
                  </div>
                  <div>
                    <div className="control-label"><span>Organization</span></div>
                    <input type="text" value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="Organization" />
                  </div>
                </div>
                <div className="control-row">
                  <div className="control-label"><span>Access Tier</span></div>
                  <select value={keyTier} onChange={(e) => setKeyTier(e.target.value)}>
                    <option value="T1_VERIFIED_PRO">T1_VERIFIED_PRO (Full R&D + Quote Audit)</option>
                    <option value="T0_OPEN">T0_OPEN (Standard Public Quota)</option>
                  </select>
                </div>
                <button className="pill-btn primary" style={{ width: "100%", justifyContent: "center" }} onClick={handleCreateKey}>
                  <KeyRound size={13} /> Generate SHA-256 API Key
                </button>

                {newlyCreatedKey?.api_key && (
                  <div style={{ marginTop: 10, padding: 8, borderRadius: 8, background: "rgba(52, 211, 153, 0.1)", border: "1px solid rgba(52, 211, 153, 0.4)" }}>
                    <div style={{ fontSize: 10, color: "var(--ymir-green)", fontWeight: 700, marginBottom: 4 }}>
                      NEW SECRET KEY (SHOWN ONCE):
                    </div>
                    <div className="font-mono" style={{ fontSize: 11, wordBreak: "break-all", marginBottom: 6 }}>
                      {newlyCreatedKey.api_key}
                    </div>
                    <button className="pill-btn primary" style={{ fontSize: 11, padding: "4px 8px" }} onClick={() => handleUseKeyInBrowser(newlyCreatedKey.api_key!)}>
                      <Copy size={12} /> Copy &amp; Activate in Browser
                    </button>
                  </div>
                )}

                <div style={{ marginTop: 10, paddingTop: 8, borderTop: "1px solid rgba(255,255,255,0.08)" }}>
                  <div className="control-label"><span>Active Browser Header (X-Ymir-API-Key)</span></div>
                  <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                    <input
                      type="text"
                      value={activeKeyInput}
                      onChange={(e) => setActiveKeyInput(e.target.value)}
                      placeholder="Optional ymir_... key"
                    />
                    <button
                      className="pill-btn"
                      onClick={() => {
                        setStoredApiKey(activeKeyInput);
                        setCloudMsg(activeKeyInput.trim() ? "Saved active X-Ymir-API-Key header." : "Cleared browser API key header.");
                      }}
                    >
                      Apply
                    </button>
                  </div>
                </div>
                {cloudMsg && <div className="font-mono" style={{ marginTop: 8, fontSize: 11, color: "var(--ymir-cyan)" }}>{cloudMsg}</div>}
              </div>

              <div className="card">
                <div className="card-title">
                  <span>Registered Keys &amp; Call Metering ({keysData?.keys.length || 0})</span>
                </div>
                {(keysData?.keys || []).length === 0 ? (
                  <div style={{ fontSize: 11.5, color: "var(--ymir-cream-dim)" }}>
                    No API keys issued yet. Generate one above to test metered authentication.
                  </div>
                ) : (
                  (keysData?.keys || []).map((k) => (
                    <div
                      key={k.key_id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 8,
                        padding: "7px 0",
                        borderBottom: "1px solid rgba(255,255,255,0.06)",
                        fontSize: 11.5,
                      }}
                    >
                      <div>
                        <div className="font-mono" style={{ fontSize: 11, color: "var(--ymir-amber)" }}>
                          {k.key_prefix} · {k.owner_name} ({k.organization})
                        </div>
                        <div style={{ display: "flex", gap: 6, marginTop: 3 }}>
                          <span className={`badge ${k.active ? "badge-verified" : "badge-rejected"}`}>
                            {k.active ? "ACTIVE" : "REVOKED"}
                          </span>
                          <span className="badge badge-calibrated">{k.calls_used} CALLS</span>
                          <span className="badge badge-speculative">{k.tier}</span>
                        </div>
                      </div>
                      {k.active && (
                        <button
                          className="pill-btn"
                          style={{ padding: "4px 7px", fontSize: 10.5 }}
                          onClick={() => handleRevokeKey(k.key_id)}
                          title="Revoke key"
                        >
                          <Trash2 size={12} color="#f87171" /> Revoke
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

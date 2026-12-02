import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Atom,
  Bot,
  Car,
  Cpu,
  Dna,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  Gauge,
  Globe,
  Pause,
  Play,
  Plug,
  RefreshCw,
  RotateCcw,
  Shield,
  Smartphone,
  Sparkles,
  Wind,
  Zap,
} from "lucide-react";
import { api } from "./api";
import { ClaimDrawer } from "./components/ClaimDrawer";
import { MiniLineChart, WaferDieMap } from "./components/MiniChart";
import { WorldViewport3D } from "./components/WorldViewport3D";
import type {
  AgentTurn,
  BootstrapData,
  Claim,
  EarthLocation,
  PackRunResult,
  RealityGapEntry,
  WorldSceneId,
} from "./types";

const SCENES: Array<{ id: WorldSceneId; label: string; icon: React.ReactNode; defaultPack: string }> = [
  { id: "earth", label: "Earth & Orbit", icon: <Globe size={14} />, defaultPack: "orbital_satellite" },
  { id: "microgrid", label: "Energy & Grid", icon: <Zap size={14} />, defaultPack: "energy_microgrid" },
  { id: "ev_lab", label: "EV Vehicle", icon: <Car size={14} />, defaultPack: "ev_vehicle" },
  { id: "euv_foundry", label: "EUV Foundry", icon: <Cpu size={14} />, defaultPack: "semiconductor_euv" },
  { id: "device_qual", label: "Device Qual", icon: <Smartphone size={14} />, defaultPack: "reliability_mechanics" },
  { id: "quantum_atoms", label: "Quantum & MD", icon: <Atom size={14} />, defaultPack: "quantum_states" },
  { id: "wind_tunnel", label: "Aero & EM", icon: <Wind size={14} />, defaultPack: "aerodynamics_thermo" },
  { id: "bio_health", label: "Bio & Health", icon: <Dna size={14} />, defaultPack: "biology_biophysics" },
];

export const App: React.FC = () => {
  const [boot, setBoot] = useState<BootstrapData | null>(null);
  const [sceneId, setSceneId] = useState<WorldSceneId>("microgrid");
  const [leftTab, setLeftTab] = useState<"lab" | "crew" | "discover" | "all">("lab");
  const [selectedLocId, setSelectedLocId] = useState<string>("lagos");
  const [liveLoc, setLiveLoc] = useState<EarthLocation | null>(null);
  const [hudVisible, setHudVisible] = useState<boolean>(true);

  // Global Time-Warp Control
  const [timeProgress, setTimeProgress] = useState<number>(0.35);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [timeSpeed, setTimeSpeed] = useState<number>(1);

  // Solver & Campaign States
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>("");
  const [activeResult, setActiveResult] = useState<PackRunResult | null>(null);
  const [energyCamp, setEnergyCamp] = useState<Record<string, unknown> | null>(null);
  const [deviceCamp, setDeviceCamp] = useState<Record<string, unknown> | null>(null);
  const [agentTranscript, setAgentTranscript] = useState<AgentTurn[]>([]);
  const [agentAuditOk, setAgentAuditOk] = useState<boolean>(true);

  // Interactive Scene Parameters
  const [pvKwp, setPvKwp] = useState<number>(15);
  const [battKwh, setBattKwh] = useState<number>(30);
  const [dailyLoad, setDailyLoad] = useState<number>(65);
  const [chem, setChem] = useState<string>("lfp_cell");
  const [evCd, setEvCd] = useState<number>(0.22);
  const [evKwh, setEvKwh] = useState<number>(75);
  const [euvNA, setEuvNA] = useState<number>(0.55);
  const [euvDose, setEuvDose] = useState<number>(45);
  const [dropHeight, setDropHeight] = useState<number>(1.5);
  const [underfill, setUnderfill] = useState<boolean>(false);
  const [aoaDeg, setAoaDeg] = useState<number>(5.5);
  const [airspeed, setAirspeed] = useState<number>(45);
  const [quantumN, setQuantumN] = useState<number>(2);
  const [satAltKm, setSatAltKm] = useState<number>(550);
  const [bioTempC, setBioTempC] = useState<number>(45);

  // Discovery Lab States
  const [synthPreset, setSynthPreset] = useState<string>("co2_to_methanol");
  const [synthTempK, setSynthTempK] = useState<number>(500);
  const [synthResult, setSynthResult] = useState<Record<string, unknown> | null>(null);
  const [invResult, setInvResult] = useState<Record<string, unknown> | null>(null);
  const [customPackId, setCustomPackId] = useState<string>("hypothesis_relativity");

  // Claim Ledger & Drawers
  const [drawerMode, setDrawerMode] = useState<"claim" | "ledger" | "gap" | "connectors" | null>(null);
  const [selectedClaim, setSelectedClaim] = useState<Claim | null>(null);
  const [allClaims, setAllClaims] = useState<Claim[]>([]);
  const [realityGaps, setRealityGaps] = useState<RealityGapEntry[]>([]);

  useEffect(() => {
    api.bootstrap().then((d) => {
      setBoot(d);
      setRealityGaps(d.reality_gaps);
      const def = d.locations.find((l) => l.location_id === "lagos") || d.locations[0];
      if (def) setLiveLoc(def);
    });
    api.listClaims(60).then(setAllClaims).catch(() => {});
  }, []);

  // Time-Warp animation loop
  useEffect(() => {
    if (!isPlaying) return;
    const id = window.setInterval(() => {
      setTimeProgress((p) => (p >= 1 ? 0 : Math.min(1, p + 0.008 * timeSpeed)));
    }, 60);
    return () => window.clearInterval(id);
  }, [isPlaying, timeSpeed]);

  const currentLoc = useMemo(() => {
    if (liveLoc && liveLoc.location_id === selectedLocId) return liveLoc;
    return boot?.locations.find((l) => l.location_id === selectedLocId) || null;
  }, [boot, liveLoc, selectedLocId]);

  const refreshClaims = () => api.listClaims(60).then(setAllClaims).catch(() => {});

  const runCurrentScene = async (overrideScene?: WorldSceneId, overrideLocId?: string) => {
    const sc = overrideScene || sceneId;
    const lid = overrideLocId || selectedLocId;
    setBusy(true);
    setErrorMsg("");
    try {
      if (sc === "microgrid") {
        const camp = await api.runEnergyCampaign({
          location_id: lid,
          pv_kwp: pvKwp,
          battery_kwh: battKwh,
          daily_load_kwh: dailyLoad,
          chemistry: chem,
        });
        setEnergyCamp(camp);
        const base = camp.baseline as Record<string, unknown>;
        setActiveResult(base.battery as PackRunResult);
      } else if (sc === "device_qual") {
        const camp = await api.runDeviceCampaign({
          location_id: lid,
          drop_height_m: dropHeight,
          has_corner_underfill: underfill,
        });
        setDeviceCamp(camp);
        const base = camp.baseline as Record<string, unknown>;
        setActiveResult(base.result as PackRunResult);
      } else if (sc === "ev_lab") {
        const res = await api.runPack("ev_vehicle", {
          location_id: lid,
          cd: evCd,
          battery_kwh: evKwh,
          chemistry: chem === "lead_acid_tubular" ? "lfp_cell" : chem,
        });
        setActiveResult(res);
      } else if (sc === "euv_foundry") {
        const res = await api.runPack("semiconductor_euv", {
          numerical_aperture: euvNA,
          resist_dose_mJ_cm2: euvDose,
        });
        setActiveResult(res);
      } else if (sc === "earth") {
        const res = await api.runPack("orbital_satellite", {
          altitude_km: satAltKm,
        });
        setActiveResult(res);
      } else if (sc === "quantum_atoms") {
        const res = await api.runPack("quantum_states", { quantum_n: quantumN, omega_THz: 5.0 });
        const chemRes = await api.runPack("chemistry_kinetics_md", { temperature_K: 350.0, n_atoms: 25 });
        setActiveResult({ ...res, series: { ...res.series, md_frames: chemRes.series.md_frames, box_L: chemRes.series.box_L } });
      } else if (sc === "wind_tunnel") {
        const res = await api.runPack("aerodynamics_thermo", {
          location_id: lid,
          angle_of_attack_deg: aoaDeg,
          airspeed_m_s: airspeed,
        });
        setActiveResult(res);
      } else if (sc === "bio_health") {
        const res = await api.runPack("biology_biophysics", { temperature_C: bioTempC });
        setActiveResult(res);
      }
      refreshClaims();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  // Run initial Slice 1 microgrid solve on first load
  useEffect(() => {
    if (boot && !activeResult) {
      runCurrentScene("microgrid", "lagos");
    }
  }, [boot]);

  const handleSelectScene = (nextScene: WorldSceneId) => {
    setSceneId(nextScene);
    setLeftTab("lab");
    runCurrentScene(nextScene, selectedLocId);
  };

  const handleSelectLocation = async (locId: string, fetchLive = false) => {
    setSelectedLocId(locId);
    try {
      const loc = await api.location(locId, fetchLive);
      setLiveLoc(loc);
    } catch {
      /* fallback to boot list */
    }
    runCurrentScene(sceneId, locId);
  };

  const handleRunCrew = async (mission: string) => {
    setBusy(true);
    setErrorMsg("");
    try {
      const out = await api.runAgentMission(mission, selectedLocId);
      setAgentTranscript(out.transcript as AgentTurn[]);
      setAgentAuditOk(Boolean(out.ledger_audit_all_grounded));
      refreshClaims();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRunSynth = async () => {
    setBusy(true);
    try {
      const presets: Record<string, { r: Record<string, number>; p: Record<string, number> }> = {
        co2_to_methanol: { r: { CO2: 1, H2: 3 }, p: { CH3OH: 1, H2O: 1 } },
        haber_bosch_green: { r: { N2: 1, H2: 3 }, p: { NH3: 2 } },
        mineral_carbon_capture: { r: { CaO: 1, CO2: 1 }, p: { CaCO3: 1 } },
        water_electrolysis: { r: { H2O: 2 }, p: { H2: 2, O2: 1 } },
        unbalanced_alchemy: { r: { H2O: 1 }, p: { H2: 2, O2: 1 } },
      };
      const sel = presets[synthPreset] || presets.co2_to_methanol;
      const out = await api.synthesize(sel.r, sel.p, synthTempK);
      setSynthResult(out);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRunInverse = async (domain: string) => {
    setBusy(true);
    try {
      const out = await api.inverseDesign(
        domain,
        domain === "ev_vehicle" ? "range_km" : "eol_months",
        domain === "ev_vehicle" ? 440 : 60,
        selectedLocId
      );
      setInvResult(out);
      refreshClaims();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleRunAnyPack = async () => {
    setBusy(true);
    setErrorMsg("");
    try {
      const res = await api.runPack(customPackId, { location_id: selectedLocId });
      setActiveResult(res);
      refreshClaims();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const openClaimDetail = (c: Claim) => {
    setSelectedClaim(c);
    setDrawerMode("claim");
  };

  // Simulated clock readout for Honest Dual Clocks
  const simClockLabel = useMemo(() => {
    if (sceneId === "microgrid") return `Year ${(timeProgress * 5).toFixed(2)} / 5.00`;
    if (sceneId === "ev_lab") return `Year ${(timeProgress * 10).toFixed(1)} / 10.0`;
    if (sceneId === "euv_foundry") return `Wafer Exposure Scan ${Math.round(timeProgress * 100)}%`;
    if (sceneId === "device_qual") return `Month ${Math.round(timeProgress * 36)} / 36`;
    if (sceneId === "quantum_atoms") return `t = ${(timeProgress * 250).toFixed(1)} µs`;
    if (sceneId === "wind_tunnel") return `Flow & FDTD Pulse ${(timeProgress * 100).toFixed(0)} ms`;
    if (sceneId === "bio_health") return `t = ${(timeProgress * 12).toFixed(1)} hr`;
    return `LEO Orbit Phase ${(timeProgress * 360).toFixed(0)}°`;
  }, [sceneId, timeProgress]);

  const energyBaseline = energyCamp?.baseline as Record<string, unknown> | undefined;
  const energyEcon = energyBaseline?.economics as PackRunResult | undefined;
  const energyMicro = energyBaseline?.microgrid as PackRunResult | undefined;
  const energyFixes = (energyCamp?.counterfactuals as Array<Record<string, unknown>> | undefined) || [];
  const deviceFixes = (deviceCamp?.counterfactuals as Array<Record<string, unknown>> | undefined) || [];

  return (
    <div className="app-shell">
      {/* FULL-SCREEN INTERACTIVE 3D WORLD VIEWPORT */}
      <WorldViewport3D
        sceneId={sceneId}
        locations={boot?.locations || []}
        selectedLocation={currentLoc}
        onSelectLocation={(id) => handleSelectLocation(id, false)}
        timeProgress={timeProgress}
        isPlaying={isPlaying}
        activeResult={activeResult}
        underfillEnabled={underfill}
        aoaDeg={aoaDeg}
      />

      {/* TOP BAR */}
      <header className="top-bar">
        <div className="brand-lockup">
          <div className="brand-mark">Y</div>
          <div>
            <div className="font-display" style={{ fontSize: 16, fontWeight: 700, lineHeight: 1.1 }}>
              Ymir World
            </div>
            <div className="font-mono" style={{ fontSize: 10, color: "var(--ymir-amber)" }}>
              FAIL VIRTUALLY · SHIP ONCE
            </div>
          </div>
        </div>

        <nav className="scene-nav">
          {SCENES.map((s) => (
            <button
              key={s.id}
              className={`scene-btn ${sceneId === s.id ? "active" : ""}`}
              onClick={() => handleSelectScene(s.id)}
            >
              {s.icon}
              {s.label}
            </button>
          ))}
        </nav>

        <div className="top-actions">
          <button className="pill-btn" style={{ padding: "5px 8px", fontSize: 11 }} onClick={() => setDrawerMode("gap")} title="Public Reality-Gap Meter">
            <Gauge size={13} color="#4fd1e0" /> Gap ({realityGaps.length})
          </button>
          <button className="pill-btn" style={{ padding: "5px 8px", fontSize: 11 }} onClick={() => setDrawerMode("ledger")} title="Append-Only Claim Ledger">
            <Shield size={13} color="#34d399" /> Ledger ({allClaims.length})
          </button>
          <button className="pill-btn" style={{ padding: "5px 8px", fontSize: 11 }} onClick={() => setDrawerMode("connectors")} title="External AI Agent MCP Connectors">
            <Plug size={13} color="#d48a28" /> MCP
          </button>
          <button className="pill-btn" style={{ padding: "5px 8px" }} onClick={() => setHudVisible((v) => !v)} title="Toggle 3D Immersion Mode">
            {hudVisible ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        </div>
      </header>

      <div className="center-hint font-mono">
        DRAG TO ORBIT · SCROLL TO ZOOM · WASD TO FLY · {currentLoc ? `${currentLoc.name.toUpperCase()} (${currentLoc.ambient_temp_mean_C}°C · ${currentLoc.relative_humidity_pct}% RH)` : "EARTH"}
      </div>

      {/* LEFT FLOATING LAB CONTROLS / MULTI-AGENT CREW / DISCOVERY */}
      <aside className={`hud-left ${!hudVisible ? "hud-collapsed" : ""}`}>
        <div className="panel-tabs">
          <button className={`tab-chip ${leftTab === "lab" ? "active" : ""}`} onClick={() => setLeftTab("lab")}>
            Physics Lab
          </button>
          <button className={`tab-chip ${leftTab === "crew" ? "active" : ""}`} onClick={() => setLeftTab("crew")}>
            AI Crew
          </button>
          <button className={`tab-chip ${leftTab === "discover" ? "active" : ""}`} onClick={() => setLeftTab("discover")}>
            Discover
          </button>
          <button className={`tab-chip ${leftTab === "all" ? "active" : ""}`} onClick={() => setLeftTab("all")}>
            17 Packs
          </button>
        </div>

        <div className="panel-scroll">
          {/* Earth Location Selector */}
          <div className="card">
            <div className="card-title">
              <span>Earth Environment Anchor</span>
              <button
                className="pill-btn"
                style={{ padding: "2px 7px", fontSize: 10 }}
                onClick={() => handleSelectLocation(selectedLocId, true)}
              >
                <RefreshCw size={10} /> Live Weather/FX
              </button>
            </div>
            <select value={selectedLocId} onChange={(e) => handleSelectLocation(e.target.value, false)}>
              {(boot?.locations || []).map((l) => (
                <option key={l.location_id} value={l.location_id}>
                  {l.name}, {l.country} ({l.ambient_temp_mean_C}°C · {l.relative_humidity_pct}% RH)
                </option>
              ))}
            </select>
            {currentLoc && (
              <div className="font-mono" style={{ fontSize: 10, color: "var(--ymir-cream-dim)", marginTop: 6 }}>
                {currentLoc.climate_tag} · Grid {currentLoc.grid_uptime_hours_per_day}h/d · {currentLoc.local_currency} {currentLoc.fx_local_per_usd}/USD
              </div>
            )}
          </div>

          {leftTab === "lab" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>Real Solver Parameters</span>
                  <span className="badge badge-verified">NO MOCKS</span>
                </div>

                {sceneId === "microgrid" && (
                  <>
                    <div className="control-row">
                      <div className="control-label"><span>Solar Array (pvlib)</span><strong>{pvKwp} kWp</strong></div>
                      <input type="range" min={3} max={100} value={pvKwp} onChange={(e) => setPvKwp(Number(e.target.value))} />
                    </div>
                    <div className="control-row">
                      <div className="control-label"><span>Battery Bank (PyBaMM)</span><strong>{battKwh} kWh</strong></div>
                      <input type="range" min={5} max={250} step={5} value={battKwh} onChange={(e) => setBattKwh(Number(e.target.value))} />
                    </div>
                    <div className="control-row">
                      <div className="control-label"><span>Daily Site Load</span><strong>{dailyLoad} kWh/d</strong></div>
                      <input type="range" min={10} max={300} step={5} value={dailyLoad} onChange={(e) => setDailyLoad(Number(e.target.value))} />
                    </div>
                    <div className="control-row">
                      <div className="control-label"><span>Cell Chemistry</span><strong>{chem}</strong></div>
                      <select value={chem} onChange={(e) => setChem(e.target.value)}>
                        <option value="lfp_cell">LiFePO4 (LFP) — High Thermal Stability</option>
                        <option value="nmc_cell">NMC811 — Higher Density, Faster Heat Fade</option>
                        <option value="na_ion_cell">Sodium-Ion — Low Thermal Runaway Risk</option>
                        <option value="lead_acid_tubular">Tubular Lead-Acid — Harsh-Heat Trap</option>
                      </select>
                    </div>
                  </>
                )}

                {sceneId === "ev_lab" && (
                  <>
                    <div className="control-row">
                      <div className="control-label"><span>Aero Drag Coefficient Cd</span><strong>{evCd.toFixed(2)}</strong></div>
                      <input type="range" min={0.18} max={0.42} step={0.01} value={evCd} onChange={(e) => setEvCd(Number(e.target.value))} />
                    </div>
                    <div className="control-row">
                      <div className="control-label"><span>Battery Pack Capacity</span><strong>{evKwh} kWh</strong></div>
                      <input type="range" min={40} max={140} step={5} value={evKwh} onChange={(e) => setEvKwh(Number(e.target.value))} />
                    </div>
                  </>
                )}

                {sceneId === "euv_foundry" && (
                  <>
                    <div className="control-row">
                      <div className="control-label"><span>Numerical Aperture (NA)</span><strong>{euvNA.toFixed(2)}</strong></div>
                      <input type="range" min={0.33} max={0.65} step={0.02} value={euvNA} onChange={(e) => setEuvNA(Number(e.target.value))} />
                    </div>
                    <div className="control-row">
                      <div className="control-label"><span>Resist Dose (Shot Noise)</span><strong>{euvDose} mJ/cm²</strong></div>
                      <input type="range" min={15} max={100} step={5} value={euvDose} onChange={(e) => setEuvDose(Number(e.target.value))} />
                    </div>
                  </>
                )}

                {sceneId === "device_qual" && (
                  <>
                    <div className="control-row">
                      <div className="control-label"><span>JESD22-B111 Drop Height</span><strong>{dropHeight.toFixed(1)} m</strong></div>
                      <input type="range" min={0.5} max={2.5} step={0.1} value={dropHeight} onChange={(e) => setDropHeight(Number(e.target.value))} />
                    </div>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, marginBottom: 8, cursor: "pointer" }}>
                      <input type="checkbox" checked={underfill} onChange={(e) => setUnderfill(e.target.checked)} />
                      Enable Corner BGA Epoxy Underfill (+$0.45 BOM)
                    </label>
                  </>
                )}

                {sceneId === "wind_tunnel" && (
                  <>
                    <div className="control-row">
                      <div className="control-label"><span>Angle of Attack (AoA)</span><strong>{aoaDeg}°</strong></div>
                      <input type="range" min={-4} max={14} step={0.5} value={aoaDeg} onChange={(e) => setAoaDeg(Number(e.target.value))} />
                    </div>
                    <div className="control-row">
                      <div className="control-label"><span>Airspeed</span><strong>{airspeed} m/s</strong></div>
                      <input type="range" min={15} max={180} step={5} value={airspeed} onChange={(e) => setAirspeed(Number(e.target.value))} />
                    </div>
                  </>
                )}

                {sceneId === "quantum_atoms" && (
                  <div className="control-row">
                    <div className="control-label"><span>Quantum Eigenstate n</span><strong>n = {quantumN}</strong></div>
                    <input type="range" min={0} max={5} step={1} value={quantumN} onChange={(e) => setQuantumN(Number(e.target.value))} />
                  </div>
                )}

                {sceneId === "earth" && (
                  <div className="control-row">
                    <div className="control-label"><span>LEO Satellite Altitude</span><strong>{satAltKm} km</strong></div>
                    <input type="range" min={350} max={1200} step={25} value={satAltKm} onChange={(e) => setSatAltKm(Number(e.target.value))} />
                  </div>
                )}

                {sceneId === "bio_health" && (
                  <div className="control-row">
                    <div className="control-label"><span>Bioreactor Temp (PETase)</span><strong>{bioTempC}°C</strong></div>
                    <input type="range" min={20} max={68} step={1} value={bioTempC} onChange={(e) => setBioTempC(Number(e.target.value))} />
                  </div>
                )}

                <button
                  className="pill-btn primary"
                  style={{ width: "100%", justifyContent: "center", padding: "9px 12px" }}
                  disabled={busy}
                  onClick={() => runCurrentScene()}
                >
                  <Activity size={14} /> {busy ? "Solving Physics..." : "Run Real Solver & Commit Ledger"}
                </button>
              </div>

              {errorMsg && (
                <div className="card" style={{ borderColor: "var(--ymir-red)", color: "var(--ymir-red)", fontSize: 11 }}>
                  {errorMsg}
                </div>
              )}
            </>
          )}

          {leftTab === "crew" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>Autonomous Specialist Lab Crew</span>
                  <span className={`badge ${agentAuditOk ? "badge-verified" : "badge-rejected"}`}>
                    {agentAuditOk ? "0 HALLUCINATED #s" : "AUDIT FAIL"}
                  </span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("microgrid_bankability")}>
                    <Bot size={12} /> Microgrid R&D
                  </button>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("tesla_ev")}>
                    <Car size={12} /> New EV Design
                  </button>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("euv_foundry")}>
                    <Cpu size={12} /> High-NA EUV
                  </button>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("phone_qualification")}>
                    <Smartphone size={12} /> Device Qual
                  </button>
                </div>
              </div>

              {agentTranscript.map((turn, idx) => (
                <div key={idx} className="card" style={{ borderLeft: `3px solid ${turn.agent.color}` }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
                    <strong style={{ color: turn.agent.color }}>
                      {turn.agent.name} · {turn.agent.role}
                    </strong>
                    <span className={`badge badge-${turn.badge.toLowerCase()}`}>{turn.badge}</span>
                  </div>
                  <div style={{ fontSize: 12, lineHeight: 1.4 }}>{turn.message}</div>
                </div>
              ))}
            </>
          )}

          {leftTab === "discover" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span><FlaskConical size={12} /> Civilian Chemical Synthesis Mixer</span>
                </div>
                <div className="control-row">
                  <select value={synthPreset} onChange={(e) => setSynthPreset(e.target.value)}>
                    <option value="co2_to_methanol">CO2 + 3 H2 → CH3OH + H2O (Green Methanol)</option>
                    <option value="haber_bosch_green">N2 + 3 H2 → 2 NH3 (Green Ammonia)</option>
                    <option value="mineral_carbon_capture">CaO + CO2 → CaCO3 (Carbon Capture)</option>
                    <option value="water_electrolysis">2 H2O → 2 H2 + O2 (Green Hydrogen)</option>
                    <option value="unbalanced_alchemy">Test Violation: H2O → 2 H2 + O2 (Unbalanced!)</option>
                  </select>
                </div>
                <div className="control-row">
                  <div className="control-label"><span>Reactor Temperature</span><strong>{synthTempK} K</strong></div>
                  <input type="range" min={298} max={1200} step={10} value={synthTempK} onChange={(e) => setSynthTempK(Number(e.target.value))} />
                </div>
                <button className="pill-btn primary" style={{ width: "100%", justifyContent: "center" }} onClick={handleRunSynth}>
                  Verify Atom Balance & Gibbs ΔG(T)
                </button>
                {synthResult && (
                  <div style={{ marginTop: 8, fontSize: 11.5 }}>
                    <span className={`badge badge-${String(synthResult.trust).toLowerCase()}`}>{String(synthResult.trust)}</span>
                    <div style={{ marginTop: 5, color: "var(--ymir-cream-dim)" }}>{String(synthResult.diagnosis)}</div>
                  </div>
                )}
              </div>

              <div className="card">
                <div className="card-title">
                  <span><Sparkles size={12} /> Solver-Verified Inverse Design</span>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button className="pill-btn" style={{ flex: 1 }} onClick={() => handleRunInverse("battery_electrochem")}>
                    Find 60+ Mo Battery
                  </button>
                  <button className="pill-btn" style={{ flex: 1 }} onClick={() => handleRunInverse("ev_vehicle")}>
                    Find 440+ km EV
                  </button>
                </div>
                {invResult && (
                  <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 5 }}>
                    {((invResult.candidates as Array<Record<string, unknown>>) || []).map((c, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", fontSize: 11, padding: "4px 6px", background: "rgba(255,255,255,0.03)", borderRadius: 6 }}>
                        <span>{String(c.label)}</span>
                        <span className={`badge badge-${String(c.trust).toLowerCase()}`}>{String(c.metric_value)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {leftTab === "all" && (
            <div className="card">
              <div className="card-title">Universal 17-Pack Kernel Runner</div>
              <select value={customPackId} onChange={(e) => setCustomPackId(e.target.value)} style={{ marginBottom: 8 }}>
                {(boot?.packs || []).map((p) => (
                  <option key={p.pack_id} value={p.pack_id}>
                    [{p.domain.toUpperCase()}] {p.name}
                  </option>
                ))}
              </select>
              <button className="pill-btn primary" style={{ width: "100%", justifyContent: "center" }} onClick={handleRunAnyPack}>
                Execute Pack & Record Ledger
              </button>
              <div style={{ marginTop: 10, fontSize: 11, color: "var(--ymir-cream-dim)" }}>
                Includes: Electromagnetics FDTD, Healthcare PK & Genetics, SymPy Exact Math, Quantum States, Circuits MNA, Orbital Satellite, & Hypothesis Relativity.
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* RIGHT FLOATING CLAIM LEDGER TELEMETRY, CHARTS, VIRTUAL COMPANY & PROOF PACK */}
      <aside className={`hud-right ${!hudVisible ? "hud-collapsed" : ""}`}>
        <div className="panel-header">
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--ymir-amber)" }}>
              {activeResult ? activeResult.pack_id.toUpperCase() : "WORLD TELEMETRY"}
            </div>
            <div style={{ fontSize: 10, color: "var(--ymir-cream-dim)" }}>
              Click any metric to Zoom to Source · Proof Pack ready
            </div>
          </div>
          {activeResult && (
            <div style={{ display: "flex", gap: 5 }}>
              <a className="pill-btn primary" style={{ padding: "4px 8px", fontSize: 11 }} href={api.proofPackPdfUrl(activeResult.run_id)} target="_blank" rel="noreferrer">
                <Download size={12} /> PDF
              </a>
              <a className="pill-btn" style={{ padding: "4px 8px", fontSize: 11 }} href={api.proofPackJsonUrl(activeResult.run_id)} target="_blank" rel="noreferrer">
                JSON
              </a>
            </div>
          )}
        </div>

        <div className="panel-scroll">
          {activeResult && (
            <>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <span className={`badge ${activeResult.world_kind === "HYPOTHESIS" ? "badge-hypothesis" : "badge-verified"}`}>
                  {activeResult.world_kind}
                </span>
                <span className="badge badge-calibrated">{activeResult.calibration_status}</span>
                <span className="badge badge-speculative">{activeResult.fidelity_rung}</span>
              </div>

              <div className="kpi-grid">
                {activeResult.claims.slice(0, 6).map((c) => (
                  <button key={c.claim_id} className="kpi-tile" onClick={() => openClaimDetail(c)}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-amber)" }}>{c.claim_id}</span>
                      <span className={`badge badge-${c.trust.toLowerCase()}`}>{c.trust}</span>
                    </div>
                    <div className="kpi-val">
                      {c.quantity.value} <span style={{ fontSize: 11, fontWeight: 400 }}>{c.quantity.unit}</span>
                    </div>
                    <div className="kpi-label">{c.statement}</div>
                  </button>
                ))}
              </div>

              {/* Domain-Specific Real Solver Charts */}
              {activeResult.pack_id === "battery_electrochem" && Array.isArray(activeResult.series.months) && (
                <MiniLineChart
                  title="PyBaMM Coupled 5-Year Battery SOH"
                  xData={activeResult.series.months as number[]}
                  series={[{ label: "SOH %", values: activeResult.series.soh_pct as number[], color: "#4fd1e0" }]}
                  xLabel="mo"
                  yUnit="%"
                  markerX={timeProgress * 60}
                />
              )}

              {sceneId === "microgrid" && energyMicro && Array.isArray(energyMicro.series.window_hours) && (
                <MiniLineChart
                  title="72h Cloudy Blackout Stress Dispatch (pvlib)"
                  xData={energyMicro.series.window_hours as number[]}
                  series={[
                    { label: "PV kW", values: energyMicro.series.pv_kw as number[], color: "#d48a28" },
                    { label: "Load kW", values: energyMicro.series.load_kw as number[], color: "#f9f0e0" },
                    { label: "Diesel kW", values: energyMicro.series.diesel_kw as number[], color: "#f87171" },
                  ]}
                  xLabel="hr"
                  yUnit="kW"
                />
              )}

              {sceneId === "microgrid" && energyEcon && (
                <div className="card">
                  <div className="card-title">
                    <span>Virtual Company Economics (1,000-Trial MC)</span>
                    <span className={`badge ${energyEcon.series.verdict === "BANKABLE_GO" ? "badge-verified" : "badge-warn"}`}>
                      {String(energyEcon.series.verdict)}
                    </span>
                  </div>
                  <div className="font-mono" style={{ fontSize: 11.5, lineHeight: 1.6 }}>
                    <div>LCOE (P10–P50–P90): ${String(energyEcon.series.lcoe_p10)} / <strong>${String(energyEcon.series.lcoe_p50)}</strong> / ${String(energyEcon.series.lcoe_p90)} /kWh</div>
                    <div>5-Yr TCO (P50): <strong>${Number(energyEcon.series.tco_p50).toLocaleString()}</strong> ({String(energyEcon.series.local_currency)} {Number(energyEcon.series.tco_p50_local).toLocaleString()})</div>
                  </div>
                </div>
              )}

              {sceneId === "microgrid" && energyFixes.length > 0 && (
                <div className="card">
                  <div className="card-title">AI Scientist Counterfactual Fixes</div>
                  {energyFixes.map((f, i) => (
                    <div key={i} style={{ marginBottom: 7, paddingBottom: 7, borderBottom: "1px solid rgba(255,255,255,0.06)", fontSize: 11 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <strong>{String(f.label)}</strong>
                        <span className={`badge badge-${String(f.critic_verdict).toLowerCase()}`}>{String(f.critic_verdict)}</span>
                      </div>
                      <div style={{ color: "var(--ymir-cream-dim)", marginTop: 2 }}>{String(f.critic_note)}</div>
                    </div>
                  ))}
                </div>
              )}

              {activeResult.pack_id === "ev_vehicle" && Array.isArray(activeResult.series.years) && (
                <MiniLineChart
                  title="10-Year EV Real-World Range Ageing"
                  xData={activeResult.series.years as number[]}
                  series={[{ label: "Range km", values: activeResult.series.range_by_yr_km as number[], color: "#34d399" }]}
                  xLabel="yr"
                  yUnit="km"
                  markerX={timeProgress * 10}
                />
              )}

              {activeResult.pack_id === "semiconductor_euv" && Array.isArray(activeResult.series.wafer_map) && (
                <WaferDieMap grid={activeResult.series.wafer_map as number[][]} />
              )}

              {activeResult.pack_id === "reliability_mechanics" && Array.isArray(activeResult.series.months) && (
                <>
                  <MiniLineChart
                    title="Competing-Risks Weibull Failure Curve"
                    xData={activeResult.series.months as number[]}
                    series={[{ label: "Cum. Fail %", values: activeResult.series.weibull_failure_pct as number[], color: "#c75b17" }]}
                    xLabel="mo"
                    yUnit="%"
                    markerX={timeProgress * 36}
                  />
                  {deviceFixes.length > 0 && (
                    <div className="card">
                      <div className="card-title">Ranked Engineering Fixes</div>
                      {deviceFixes.map((f, i) => (
                        <div key={i} style={{ marginBottom: 6, fontSize: 11 }}>
                          <div style={{ display: "flex", justifyContent: "space-between" }}>
                            <strong>{String(f.label)}</strong>
                            <span className={`badge badge-${String(f.critic_verdict).toLowerCase()}`}>{String(f.critic_verdict)}</span>
                          </div>
                          <div style={{ color: "var(--ymir-cream-dim)" }}>{String(f.critic_note)}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}

              {activeResult.pack_id === "quantum_states" && Array.isArray(activeResult.series.x_grid) && (
                <MiniLineChart
                  title={`Schrödinger Probability Density |ψ_${quantumN}(x)|²`}
                  xData={activeResult.series.x_grid as number[]}
                  series={[{ label: "|ψ|²", values: activeResult.series.psi_prob_density as number[], color: "#c084fc" }]}
                  xLabel="x"
                  yUnit="prob"
                />
              )}

              {activeResult.pack_id === "aerodynamics_thermo" && Array.isArray(activeResult.series.aoa_sweep) && (
                <MiniLineChart
                  title="Finite-Wing Lift Polar C_L(AoA)"
                  xData={activeResult.series.aoa_sweep as number[]}
                  series={[{ label: "C_L", values: activeResult.series.cl_sweep as number[], color: "#4fd1e0" }]}
                  xLabel="deg"
                  yUnit="C_L"
                  markerX={aoaDeg}
                />
              )}

              {activeResult.pack_id === "biology_biophysics" && Array.isArray(activeResult.series.hh_time_ms) && (
                <MiniLineChart
                  title="Hodgkin-Huxley 1952 Action Potential"
                  xData={activeResult.series.hh_time_ms as number[]}
                  series={[{ label: "V_m (mV)", values: activeResult.series.hh_voltage_mV as number[], color: "#34d399" }]}
                  xLabel="ms"
                  yUnit="mV"
                />
              )}

              <div className="card">
                <div className="card-title">Solver Summary</div>
                <div style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--ymir-cream-dim)" }}>{activeResult.summary}</div>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* BOTTOM GLOBAL TIME-WARP CONTROL HUD */}
      <footer className="time-hud">
        <button className="pill-btn primary" onClick={() => setIsPlaying((p) => !p)} title="Play/Pause Time-Warp">
          {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          {isPlaying ? "Pause" : "Time-Warp"}
        </button>
        <button className="pill-btn" onClick={() => setTimeProgress(0)} title="Reset Clock">
          <RotateCcw size={14} />
        </button>

        <div style={{ flex: 1 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 3 }}>
            <span className="font-mono" style={{ color: "var(--ymir-amber)", fontWeight: 700 }}>
              SIM CLOCK: {simClockLabel}
            </span>
            <span className="font-mono" style={{ color: "var(--ymir-cream-dim)" }}>
              WALL SOLVE: {activeResult ? `${activeResult.wall_time_ms} ms` : "—"} · DUAL CLOCK
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={timeProgress}
            onChange={(e) => setTimeProgress(Number(e.target.value))}
          />
        </div>

        <select
          style={{ width: 92 }}
          value={timeSpeed}
          onChange={(e) => setTimeSpeed(Number(e.target.value))}
          aria-label="Time speed"
        >
          <option value={0.4}>1x Real</option>
          <option value={1}>10x</option>
          <option value={2.5}>1 Mo/s</option>
          <option value={5}>1 Yr/s</option>
        </select>
      </footer>

      {/* CLAIM LEDGER / REALITY-GAP / MCP CONNECTORS DRAWER */}
      <ClaimDrawer
        mode={drawerMode}
        selectedClaim={selectedClaim}
        allClaims={allClaims}
        realityGaps={realityGaps}
        onClose={() => setDrawerMode(null)}
        onSelectClaim={(c) => {
          setSelectedClaim(c);
          setDrawerMode("claim");
        }}
        onRefreshGaps={() => api.realityGaps().then(setRealityGaps)}
      />
    </div>
  );
};

export default App;

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Atom,
  Bot,
  Box,
  Car,
  CloudRain,
  Cpu,
  Dna,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FlaskConical,
  Footprints,
  Gauge,
  Globe,
  KeyRound,
  Pause,
  Play,
  Plug,
  RefreshCw,
  RotateCcw,
  Shield,
  Smartphone,
  Sparkles,
  Sun,
  Upload,
  Wind,
  X,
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
  QuoteAuditResult,
  RealityGapEntry,
  WorldSceneId,
} from "./types";

const SCENES: Array<{ id: WorldSceneId; label: string; icon: React.ReactNode }> = [
  { id: "earth", label: "Earth & Orbit", icon: <Globe size={13} /> },
  { id: "microgrid", label: "Energy & Grid", icon: <Zap size={13} /> },
  { id: "ev_lab", label: "EV Vehicle", icon: <Car size={13} /> },
  { id: "euv_foundry", label: "EUV Foundry", icon: <Cpu size={13} /> },
  { id: "device_qual", label: "Device Qual", icon: <Smartphone size={13} /> },
  { id: "quantum_atoms", label: "Quantum & MD", icon: <Atom size={13} /> },
  { id: "wind_tunnel", label: "Aero & EM", icon: <Wind size={13} /> },
  { id: "bio_health", label: "Bio & Health", icon: <Dna size={13} /> },
];

export const App: React.FC = () => {
  const [boot, setBoot] = useState<BootstrapData | null>(null);
  const [sceneId, setSceneId] = useState<WorldSceneId>("microgrid");
  const [leftTab, setLeftTab] = useState<"lab" | "quote" | "crew" | "discover" | "all">("lab");
  const [selectedLocId, setSelectedLocId] = useState<string>("lagos");
  const [liveLoc, setLiveLoc] = useState<EarthLocation | null>(null);
  const [hudVisible, setHudVisible] = useState<boolean>(true);

  // 3D Studio Controls (Day/Night Sun, Weather Particles, First-Person Walk, Custom glTF Import/UE5 Export)
  const [sunHour, setSunHour] = useState<number>(13.5);
  const [weatherEnabled, setWeatherEnabled] = useState<boolean>(true);
  const [walkMode, setWalkMode] = useState<boolean>(false);
  const [customModelUrl, setCustomModelUrl] = useState<string | null>(null);
  const [customModelName, setCustomModelName] = useState<string>("");
  const [studioToast, setStudioToast] = useState<string>("");
  const exportGlbRef = useRef<(() => void) | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Real EPC Quote & BMS Underwriting States
  const [qProject, setQProject] = useState<string>("Commercial Clinic Microgrid");
  const [qVendor, setQVendor] = useState<string>("Submitted Solar EPC Quote");
  const [qCurrency, setQCurrency] = useState<string>("USD");
  const [qAmount, setQAmount] = useState<number>(36500);
  const [qPvKwp, setQPvKwp] = useState<number>(15);
  const [qBattKwh, setQBattKwh] = useState<number>(25);
  const [qInvKva, setQInvKva] = useState<number>(15);
  const [qChem, setQChem] = useState<string>("nmc_cell");
  const [qLoad, setQLoad] = useState<number>(65);
  const [qClaimedYrs, setQClaimedYrs] = useState<number>(5);
  const [qRoomTemp, setQRoomTemp] = useState<number>(40);
  const [qHasDiesel, setQHasDiesel] = useState<boolean>(true);
  const [qBmsCsv, setQBmsCsv] = useState<string>("");
  const [qBmsFileName, setQBmsFileName] = useState<string>("");
  const [quoteResult, setQuoteResult] = useState<QuoteAuditResult | null>(null);

  // Dual-domain sub-mode selectors for compound tabs
  const [quantumSub, setQuantumSub] = useState<"quantum" | "chemistry">("quantum");
  const [aeroSub, setAeroSub] = useState<"aero" | "em">("aero");
  const [bioSub, setBioSub] = useState<"bio" | "health">("bio");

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

  // Guard against double-invocation / stale overlapping requests
  const initStartedRef = useRef<boolean>(false);
  const reqSeqRef = useRef<number>(0);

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
  const [emFreqGHz, setEmFreqGHz] = useState<number>(2.4);
  const [emEpsR, setEmEpsR] = useState<number>(4.4);
  const [quantumN, setQuantumN] = useState<number>(2);
  const [chemTempK, setChemTempK] = useState<number>(350);
  const [satAltKm, setSatAltKm] = useState<number>(550);
  const [bioTempC, setBioTempC] = useState<number>(45);
  const [pkDoseMg, setPkDoseMg] = useState<number>(500);

  // Discovery Lab States
  const [synthPreset, setSynthPreset] = useState<string>("co2_to_methanol");
  const [synthTempK, setSynthTempK] = useState<number>(500);
  const [synthResult, setSynthResult] = useState<Record<string, unknown> | null>(null);
  const [invResult, setInvResult] = useState<Record<string, unknown> | null>(null);
  const [customPackId, setCustomPackId] = useState<string>("hypothesis_relativity");

  // Claim Ledger & Drawers
  const [drawerMode, setDrawerMode] = useState<"claim" | "ledger" | "gap" | "connectors" | "cloud" | null>(null);
  const [selectedClaim, setSelectedClaim] = useState<Claim | null>(null);
  const [allClaims, setAllClaims] = useState<Claim[]>([]);
  const [claimsTotal, setClaimsTotal] = useState<number>(0);
  const [realityGaps, setRealityGaps] = useState<RealityGapEntry[]>([]);

  const showStudioToast = useCallback((msg: string) => {
    setStudioToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setStudioToast(""), 4200);
  }, []);

  const handleToggleWalkMode = useCallback(() => {
    setWalkMode((prev) => {
      const next = !prev;
      showStudioToast(next ? "Walk Mode ON (Eye-level 1.65m · Drag to look · WASD/Arrows to walk · F to exit)" : "Orbital Camera restored");
      return next;
    });
  }, [showStudioToast]);

  const handleImportGlb = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (customModelUrl) URL.revokeObjectURL(customModelUrl);
    const url = URL.createObjectURL(file);
    setCustomModelUrl(url);
    setCustomModelName(file.name);
    e.target.value = "";
  };

  const handleClearCustomModel = () => {
    if (customModelUrl) URL.revokeObjectURL(customModelUrl);
    setCustomModelUrl(null);
    setCustomModelName("");
    showStudioToast("Removed custom 3D glTF model");
  };

  const handleQuotePreset = (kind: "overpriced_trap" | "bankable_lfp") => {
    if (kind === "overpriced_trap") {
      setQProject("Hospital Backup Quote (Trap Check)");
      setQVendor("EPC Bid #A");
      setQCurrency("USD");
      setQAmount(38500);
      setQPvKwp(15);
      setQBattKwh(25);
      setQInvKva(12);
      setQChem("nmc_cell");
      setQLoad(70);
      setQClaimedYrs(5);
      setQRoomTemp(42);
      setQHasDiesel(true);
    } else {
      setQProject("Bankable Cooled LFP Microgrid");
      setQVendor("EPC Bid #B");
      setQCurrency("USD");
      setQAmount(26500);
      setQPvKwp(18);
      setQBattKwh(35);
      setQInvKva(18);
      setQChem("lfp_cell");
      setQLoad(60);
      setQClaimedYrs(5);
      setQRoomTemp(26);
      setQHasDiesel(true);
    }
  };

  const handleQuoteBmsFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setQBmsCsv(String(reader.result || ""));
      setQBmsFileName(file.name);
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleAttachSampleBms = () => {
    setQBmsCsv("month,soh_pct\n0,100.0\n6,94.1\n12,88.2\n18,82.5\n24,76.8\n");
    setQBmsFileName("sample_site_bms_log.csv");
  };

  const handleRunQuoteAudit = async () => {
    setBusy(true);
    setErrorMsg("");
    try {
      const res = await api.auditQuote({
        project_name: qProject,
        epc_vendor: qVendor,
        location_id: selectedLocId,
        currency: qCurrency,
        quoted_total_amount: qAmount,
        pv_kwp: qPvKwp,
        battery_kwh: qBattKwh,
        inverter_kva: qInvKva,
        chemistry: qChem,
        daily_load_kwh: qLoad,
        installer_claimed_life_years: qClaimedYrs,
        inverter_room_temp_C: qRoomTemp,
        has_diesel_backup: qHasDiesel,
        bms_csv_text: qBmsCsv || null,
      });
      setQuoteResult(res);
      refreshClaims();
      if (qBmsCsv) api.realityGaps().then(setRealityGaps).catch(() => {});
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const refreshClaims = () => {
    api.listClaims(60).then(setAllClaims).catch(() => {});
    api.countClaims().then((r) => setClaimsTotal(r.total_claims)).catch(() => {});
  };

  useEffect(() => {
    if (initStartedRef.current) return;
    initStartedRef.current = true;
    api.bootstrap().then((d) => {
      setBoot(d);
      setRealityGaps(d.reality_gaps);
      setClaimsTotal(d.claims_total || 0);
      const def = d.locations.find((l) => l.location_id === "lagos") || d.locations[0];
      if (def) setLiveLoc(def);
      runCurrentScene("microgrid", "lagos");
    });
    refreshClaims();
  }, []);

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

  const runCurrentScene = async (
    overrideScene?: WorldSceneId,
    overrideLocId?: string,
    subOverride?: { quantum?: "quantum" | "chemistry"; aero?: "aero" | "em"; bio?: "bio" | "health" }
  ) => {
    const sc = overrideScene || sceneId;
    const lid = overrideLocId || selectedLocId;
    const qSub = subOverride?.quantum || quantumSub;
    const aSub = subOverride?.aero || aeroSub;
    const bSub = subOverride?.bio || bioSub;

    const mySeq = ++reqSeqRef.current;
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
        if (mySeq !== reqSeqRef.current) return;
        setEnergyCamp(camp);
        const base = camp.baseline as Record<string, unknown>;
        setActiveResult(base.battery as PackRunResult);
      } else if (sc === "device_qual") {
        const camp = await api.runDeviceCampaign({
          location_id: lid,
          drop_height_m: dropHeight,
          has_corner_underfill: underfill,
        });
        if (mySeq !== reqSeqRef.current) return;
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
        if (mySeq !== reqSeqRef.current) return;
        setActiveResult(res);
      } else if (sc === "euv_foundry") {
        const res = await api.runPack("semiconductor_euv", {
          numerical_aperture: euvNA,
          resist_dose_mJ_cm2: euvDose,
        });
        if (mySeq !== reqSeqRef.current) return;
        setActiveResult(res);
      } else if (sc === "earth") {
        const res = await api.runPack("orbital_satellite", { altitude_km: satAltKm });
        if (mySeq !== reqSeqRef.current) return;
        setActiveResult(res);
      } else if (sc === "quantum_atoms") {
        if (qSub === "chemistry") {
          const res = await api.runPack("chemistry_kinetics_md", { temperature_K: chemTempK, n_atoms: 25 });
          if (mySeq !== reqSeqRef.current) return;
          setActiveResult(res);
        } else {
          const [res, chemRes] = await Promise.all([
            api.runPack("quantum_states", { quantum_n: quantumN, omega_THz: 5.0 }),
            api.runPack("chemistry_kinetics_md", { temperature_K: chemTempK, n_atoms: 25 }),
          ]);
          if (mySeq !== reqSeqRef.current) return;
          setActiveResult({
            ...res,
            series: { ...res.series, md_frames: chemRes.series.md_frames, box_L: chemRes.series.box_L },
          });
        }
      } else if (sc === "wind_tunnel") {
        if (aSub === "em") {
          const res = await api.runPack("electromagnetics", {
            frequency_GHz: emFreqGHz,
            dielectric_eps_r: emEpsR,
          });
          if (mySeq !== reqSeqRef.current) return;
          setActiveResult(res);
        } else {
          const res = await api.runPack("aerodynamics_thermo", {
            location_id: lid,
            angle_of_attack_deg: aoaDeg,
            airspeed_m_s: airspeed,
          });
          if (mySeq !== reqSeqRef.current) return;
          setActiveResult(res);
        }
      } else if (sc === "bio_health") {
        if (bSub === "health") {
          const res = await api.runPack("genetics_healthcare", { dose_mg: pkDoseMg });
          if (mySeq !== reqSeqRef.current) return;
          setActiveResult(res);
        } else {
          const res = await api.runPack("biology_biophysics", { temperature_C: bioTempC });
          if (mySeq !== reqSeqRef.current) return;
          setActiveResult(res);
        }
      }
      refreshClaims();
    } catch (e) {
      if (mySeq === reqSeqRef.current) setErrorMsg(String(e));
    } finally {
      if (mySeq === reqSeqRef.current) setBusy(false);
    }
  };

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
    const mySeq = ++reqSeqRef.current;
    setBusy(true);
    setErrorMsg("");
    try {
      const res = await api.runPack(customPackId, { location_id: selectedLocId });
      if (mySeq !== reqSeqRef.current) return;
      setActiveResult(res);
      refreshClaims();
    } catch (e) {
      if (mySeq === reqSeqRef.current) setErrorMsg(String(e));
    } finally {
      if (mySeq === reqSeqRef.current) setBusy(false);
    }
  };

  const openClaimDetail = (c: Claim) => {
    setSelectedClaim(c);
    setDrawerMode("claim");
  };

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

  const activeWeatherLabel = useMemo(() => {
    if (!currentLoc || sceneId === "earth") return "Clear";
    if (currentLoc.ambient_temp_mean_C <= 10) return "Snow";
    if (currentLoc.relative_humidity_pct >= 76) return "Rain";
    if (currentLoc.dust_soiling_loss_pct >= 7 && currentLoc.relative_humidity_pct < 55) return "Dust";
    return "Breeze";
  }, [currentLoc, sceneId]);

  const sunClockText = useMemo(() => {
    const hh = Math.floor(sunHour) % 24;
    const mm = Math.round((sunHour - Math.floor(sunHour)) * 60) % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }, [sunHour]);

  const showEnergyWidgets = sceneId === "microgrid" && activeResult?.pack_id === "battery_electrochem";
  const showQuotePanel = leftTab === "quote" && quoteResult !== null;
  const energyBaseline = energyCamp?.baseline as Record<string, unknown> | undefined;
  const energyEcon = energyBaseline?.economics as PackRunResult | undefined;
  const energyMicro = energyBaseline?.microgrid as PackRunResult | undefined;
  const energyFixes = (energyCamp?.counterfactuals as Array<Record<string, unknown>> | undefined) || [];
  const deviceFixes = (deviceCamp?.counterfactuals as Array<Record<string, unknown>> | undefined) || [];

  return (
    <div className="app-shell">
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
        sunHour={sunHour}
        weatherEnabled={weatherEnabled}
        walkMode={walkMode}
        onToggleWalkMode={handleToggleWalkMode}
        customModelUrl={customModelUrl}
        exportGlbRef={exportGlbRef}
        onStudioToast={showStudioToast}
      />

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
          <button className="pill-btn" style={{ padding: "5px 7px", fontSize: 11 }} onClick={() => setDrawerMode("gap")} title="Public Reality-Gap Meter">
            <Gauge size={13} color="#4fd1e0" /> Gap ({realityGaps.length})
          </button>
          <button className="pill-btn" style={{ padding: "5px 7px", fontSize: 11 }} onClick={() => setDrawerMode("ledger")} title="Append-Only Claim Ledger">
            <Shield size={13} color="#34d399" /> Ledger ({claimsTotal})
          </button>
          <button className="pill-btn" style={{ padding: "5px 7px", fontSize: 11 }} onClick={() => setDrawerMode("connectors")} title="External AI Agent MCP Connectors">
            <Plug size={13} color="#d48a28" /> MCP
          </button>
          <button className="pill-btn" style={{ padding: "5px 7px", fontSize: 11 }} onClick={() => setDrawerMode("cloud")} title="API Keys & Public Cloud Alpha">
            <KeyRound size={13} color="#c084fc" /> Keys
          </button>
          <button className="pill-btn" style={{ padding: "5px 7px" }} onClick={() => setHudVisible((v) => !v)} title="Toggle 3D Immersion Mode" aria-label="Toggle 3D Immersion Mode">
            {hudVisible ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        </div>
      </header>

      <div className="center-hint font-mono">
        {walkMode
          ? `WALK MODE (1.65m EYE LEVEL) · DRAG TO LOOK · WASD TO WALK · PRESS F TO EXIT`
          : `DRAG TO ORBIT · WASD TO FLY · F TO WALK · ${currentLoc ? `${currentLoc.name.toUpperCase()} (${currentLoc.ambient_temp_mean_C}°C · ${activeWeatherLabel.toUpperCase()})` : "EARTH"}`}
      </div>

      {studioToast && <div className="studio-toast font-mono">{studioToast}</div>}

      {/* LEFT FLOATING LAB CONTROLS / QUOTE AUDITOR / MULTI-AGENT CREW / DISCOVERY */}
      <aside className={`hud-left ${!hudVisible ? "hud-collapsed" : ""}`}>
        <div className="panel-tabs">
          <button className={`tab-chip ${leftTab === "lab" ? "active" : ""}`} onClick={() => setLeftTab("lab")}>Lab</button>
          <button className={`tab-chip ${leftTab === "quote" ? "active" : ""}`} onClick={() => setLeftTab("quote")}>Quote</button>
          <button className={`tab-chip ${leftTab === "crew" ? "active" : ""}`} onClick={() => setLeftTab("crew")}>Crew</button>
          <button className={`tab-chip ${leftTab === "discover" ? "active" : ""}`} onClick={() => setLeftTab("discover")}>Discover</button>
          <button className={`tab-chip ${leftTab === "all" ? "active" : ""}`} onClick={() => setLeftTab("all")}>17 Packs</button>
        </div>

        <div className="panel-scroll">
          <div className="card">
            <div className="card-title">
              <span>Earth Environment Anchor</span>
              <button className="pill-btn" style={{ padding: "2px 7px", fontSize: 10 }} onClick={() => handleSelectLocation(selectedLocId, true)}>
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
                    <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                      <button className={`tab-chip ${aeroSub === "aero" ? "active" : ""}`} onClick={() => { setAeroSub("aero"); runCurrentScene("wind_tunnel", selectedLocId, { aero: "aero" }); }}>Aerodynamics</button>
                      <button className={`tab-chip ${aeroSub === "em" ? "active" : ""}`} onClick={() => { setAeroSub("em"); runCurrentScene("wind_tunnel", selectedLocId, { aero: "em" }); }}>Maxwell FDTD EM</button>
                    </div>
                    {aeroSub === "aero" ? (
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
                    ) : (
                      <>
                        <div className="control-row">
                          <div className="control-label"><span>Carrier Frequency</span><strong>{emFreqGHz} GHz</strong></div>
                          <input type="range" min={0.4} max={40} step={0.4} value={emFreqGHz} onChange={(e) => setEmFreqGHz(Number(e.target.value))} />
                        </div>
                        <div className="control-row">
                          <div className="control-label"><span>Dielectric Slab ε_r</span><strong>{emEpsR}</strong></div>
                          <input type="range" min={1.2} max={16} step={0.2} value={emEpsR} onChange={(e) => setEmEpsR(Number(e.target.value))} />
                        </div>
                      </>
                    )}
                  </>
                )}

                {sceneId === "quantum_atoms" && (
                  <>
                    <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                      <button className={`tab-chip ${quantumSub === "quantum" ? "active" : ""}`} onClick={() => { setQuantumSub("quantum"); runCurrentScene("quantum_atoms", selectedLocId, { quantum: "quantum" }); }}>Quantum Qubit</button>
                      <button className={`tab-chip ${quantumSub === "chemistry" ? "active" : ""}`} onClick={() => { setQuantumSub("chemistry"); runCurrentScene("quantum_atoms", selectedLocId, { quantum: "chemistry" }); }}>Chemistry & MD</button>
                    </div>
                    {quantumSub === "quantum" ? (
                      <div className="control-row">
                        <div className="control-label"><span>Quantum Eigenstate n</span><strong>n = {quantumN}</strong></div>
                        <input type="range" min={0} max={5} step={1} value={quantumN} onChange={(e) => setQuantumN(Number(e.target.value))} />
                      </div>
                    ) : (
                      <div className="control-row">
                        <div className="control-label"><span>Reactor & MD Temp</span><strong>{chemTempK} K</strong></div>
                        <input type="range" min={120} max={900} step={10} value={chemTempK} onChange={(e) => setChemTempK(Number(e.target.value))} />
                      </div>
                    )}
                  </>
                )}

                {sceneId === "earth" && (
                  <div className="control-row">
                    <div className="control-label"><span>LEO Satellite Altitude</span><strong>{satAltKm} km</strong></div>
                    <input type="range" min={350} max={1200} step={25} value={satAltKm} onChange={(e) => setSatAltKm(Number(e.target.value))} />
                  </div>
                )}

                {sceneId === "bio_health" && (
                  <>
                    <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                      <button className={`tab-chip ${bioSub === "bio" ? "active" : ""}`} onClick={() => { setBioSub("bio"); runCurrentScene("bio_health", selectedLocId, { bio: "bio" }); }}>PETase & Neuron</button>
                      <button className={`tab-chip ${bioSub === "health" ? "active" : ""}`} onClick={() => { setBioSub("health"); runCurrentScene("bio_health", selectedLocId, { bio: "health" }); }}>Clinical PK & Genetics</button>
                    </div>
                    {bioSub === "bio" ? (
                      <div className="control-row">
                        <div className="control-label"><span>Bioreactor Temp (PETase)</span><strong>{bioTempC}°C</strong></div>
                        <input type="range" min={20} max={68} step={1} value={bioTempC} onChange={(e) => setBioTempC(Number(e.target.value))} />
                      </div>
                    ) : (
                      <div className="control-row">
                        <div className="control-label"><span>Oral Clinical Dose</span><strong>{pkDoseMg} mg</strong></div>
                        <input type="range" min={50} max={1200} step={50} value={pkDoseMg} onChange={(e) => setPkDoseMg(Number(e.target.value))} />
                      </div>
                    )}
                  </>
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

          {leftTab === "quote" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span><FileSpreadsheet size={12} /> Real EPC Quote &amp; BMS Underwriting</span>
                  <span className="badge badge-verified">BANKABLE</span>
                </div>
                <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                  <button className="pill-btn" style={{ flex: 1, fontSize: 10.5, padding: "4px 6px", justifyContent: "center" }} onClick={() => handleQuotePreset("overpriced_trap")}>
                    Load Trap Quote
                  </button>
                  <button className="pill-btn" style={{ flex: 1, fontSize: 10.5, padding: "4px 6px", justifyContent: "center" }} onClick={() => handleQuotePreset("bankable_lfp")}>
                    Load Bankable LFP
                  </button>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 6 }}>
                  <div>
                    <div className="control-label"><span>Project Name</span></div>
                    <input type="text" value={qProject} onChange={(e) => setQProject(e.target.value)} />
                  </div>
                  <div>
                    <div className="control-label"><span>EPC Vendor</span></div>
                    <input type="text" value={qVendor} onChange={(e) => setQVendor(e.target.value)} />
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "88px 1fr", gap: 6, marginBottom: 6 }}>
                  <div>
                    <div className="control-label"><span>Currency</span></div>
                    <select value={qCurrency} onChange={(e) => setQCurrency(e.target.value)}>
                      {Object.keys(boot?.currencies || { USD: 1, NGN: 1580, KES: 129, INR: 84.5, SAR: 3.75, GBP: 0.79, EUR: 0.92 }).map((cur) => (
                        <option key={cur} value={cur}>{cur}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <div className="control-label"><span>Quoted Total ({qCurrency})</span></div>
                    <input type="number" min={100} step={500} value={qAmount} onChange={(e) => setQAmount(Number(e.target.value))} />
                  </div>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginBottom: 6 }}>
                  <div>
                    <div className="control-label"><span>PV kWp</span></div>
                    <input type="number" min={0.5} step={1} value={qPvKwp} onChange={(e) => setQPvKwp(Number(e.target.value))} />
                  </div>
                  <div>
                    <div className="control-label"><span>Batt kWh</span></div>
                    <input type="number" min={1} step={1} value={qBattKwh} onChange={(e) => setQBattKwh(Number(e.target.value))} />
                  </div>
                  <div>
                    <div className="control-label"><span>Inv kVA</span></div>
                    <input type="number" min={1} step={1} value={qInvKva} onChange={(e) => setQInvKva(Number(e.target.value))} />
                  </div>
                </div>

                <div className="control-row">
                  <div className="control-label"><span>Battery Chemistry</span></div>
                  <select value={qChem} onChange={(e) => setQChem(e.target.value)}>
                    <option value="lfp_cell">LiFePO4 (LFP)</option>
                    <option value="nmc_cell">NMC811 Li-ion</option>
                    <option value="na_ion_cell">Sodium-Ion</option>
                    <option value="lead_acid_tubular">Tubular Lead-Acid</option>
                  </select>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginBottom: 6 }}>
                  <div>
                    <div className="control-label"><span>Load kWh/d</span></div>
                    <input type="number" min={1} value={qLoad} onChange={(e) => setQLoad(Number(e.target.value))} />
                  </div>
                  <div>
                    <div className="control-label"><span>Claimed Yrs</span></div>
                    <input type="number" min={1} max={15} step={0.5} value={qClaimedYrs} onChange={(e) => setQClaimedYrs(Number(e.target.value))} />
                  </div>
                  <div>
                    <div className="control-label"><span>Room °C</span></div>
                    <input type="number" min={-5} max={58} value={qRoomTemp} onChange={(e) => setQRoomTemp(Number(e.target.value))} />
                  </div>
                </div>

                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11.5, marginBottom: 8, cursor: "pointer" }}>
                  <input type="checkbox" checked={qHasDiesel} onChange={(e) => setQHasDiesel(e.target.checked)} />
                  Site includes diesel backup generator
                </label>

                <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                  <label className="pill-btn" style={{ fontSize: 10.5, padding: "4px 8px" }}>
                    <Upload size={11} /> BMS CSV
                    <input type="file" accept=".csv" style={{ display: "none" }} onChange={handleQuoteBmsFile} />
                  </label>
                  <button className="pill-btn" style={{ fontSize: 10.5, padding: "4px 8px" }} onClick={handleAttachSampleBms}>
                    Attach Sample BMS CSV
                  </button>
                  {qBmsFileName && (
                    <button
                      className="pill-btn"
                      style={{ fontSize: 10, padding: "3px 6px", color: "var(--ymir-cyan)" }}
                      onClick={() => { setQBmsCsv(""); setQBmsFileName(""); }}
                    >
                      {qBmsFileName} <X size={10} />
                    </button>
                  )}
                </div>

                <button
                  className="pill-btn primary"
                  style={{ width: "100%", justifyContent: "center", padding: "9px 12px" }}
                  disabled={busy}
                  onClick={handleRunQuoteAudit}
                >
                  <Activity size={14} /> {busy ? "Auditing Quote..." : "Run Physics Underwriting Audit"}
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
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("microgrid_bankability")}><Bot size={12} /> Microgrid R&D</button>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("tesla_ev")}><Car size={12} /> New EV Design</button>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("euv_foundry")}><Cpu size={12} /> High-NA EUV</button>
                  <button className="pill-btn" disabled={busy} onClick={() => handleRunCrew("phone_qualification")}><Smartphone size={12} /> Device Qual</button>
                </div>
              </div>

              {agentTranscript.map((turn, idx) => (
                <div key={idx} className="card" style={{ borderLeft: `3px solid ${turn.agent.color}` }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 4 }}>
                    <strong style={{ color: turn.agent.color }}>{turn.agent.name} · {turn.agent.role}</strong>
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
                <div className="card-title"><span><FlaskConical size={12} /> Civilian Chemical Synthesis Mixer</span></div>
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
                <div className="card-title"><span><Sparkles size={12} /> Solver-Verified Inverse Design</span></div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button className="pill-btn" style={{ flex: 1 }} onClick={() => handleRunInverse("battery_electrochem")}>Find 60+ Mo Battery</button>
                  <button className="pill-btn" style={{ flex: 1 }} onClick={() => handleRunInverse("ev_vehicle")}>Find 440+ km EV</button>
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
                    [{p.domain.toUpperCase()}] {p.pack_id}
                  </option>
                ))}
              </select>
              <button className="pill-btn primary" style={{ width: "100%", justifyContent: "center" }} disabled={busy} onClick={handleRunAnyPack}>
                {busy ? "Solving..." : "Execute Pack & Record Ledger"}
              </button>
              <div style={{ marginTop: 8, fontSize: 11, color: "var(--ymir-cream-dim)" }}>
                {boot?.packs.find((p) => p.pack_id === customPackId)?.name}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* RIGHT FLOATING TELEMETRY, QUOTE UNDERWRITING REPORT & PROOF PACK */}
      <aside className={`hud-right ${!hudVisible ? "hud-collapsed" : ""}`}>
        <div className="panel-header">
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--ymir-amber)" }}>
              {showQuotePanel ? `QUOTE AUDIT · ${quoteResult.audit_id}` : activeResult ? activeResult.pack_id.toUpperCase() : "WORLD TELEMETRY"}
            </div>
            <div style={{ fontSize: 10, color: "var(--ymir-cream-dim)" }}>
              {showQuotePanel ? "pvlib + PyBaMM + 1,000-Trial Monte Carlo Underwriting" : "Click any metric to Zoom to Source · Proof Pack ready"}
            </div>
          </div>
          {showQuotePanel ? (
            <div style={{ display: "flex", gap: 5 }}>
              <a className="pill-btn primary" style={{ padding: "4px 8px", fontSize: 11 }} href={api.quotePdfUrl(quoteResult.audit_id)} target="_blank" rel="noreferrer">
                <Download size={12} /> Bank PDF
              </a>
              <a className="pill-btn" style={{ padding: "4px 8px", fontSize: 11 }} href={api.quoteJsonUrl(quoteResult.audit_id)} target="_blank" rel="noreferrer">
                JSON
              </a>
            </div>
          ) : (
            activeResult && (
              <div style={{ display: "flex", gap: 5 }}>
                <a className="pill-btn primary" style={{ padding: "4px 8px", fontSize: 11 }} href={api.proofPackPdfUrl(activeResult.run_id)} target="_blank" rel="noreferrer">
                  <Download size={12} /> PDF
                </a>
                <a className="pill-btn" style={{ padding: "4px 8px", fontSize: 11 }} href={api.proofPackJsonUrl(activeResult.run_id)} target="_blank" rel="noreferrer">
                  JSON
                </a>
              </div>
            )
          )}
        </div>

        <div className="panel-scroll">
          {showQuotePanel && quoteResult && (
            <>
              <div className={`verdict-banner verdict-${quoteResult.verdict.toLowerCase()}`}>
                <div>
                  <div className="font-mono" style={{ fontSize: 10, opacity: 0.85 }}>BANKABILITY VERDICT</div>
                  <div className="font-display" style={{ fontSize: 16, fontWeight: 700 }}>
                    {quoteResult.verdict.replace(/_/g, " ")}
                  </div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div className="font-mono" style={{ fontSize: 13, fontWeight: 700 }}>
                    {quoteResult.financials.overcharge_pct >= 0 ? "+" : ""}{quoteResult.financials.overcharge_pct}% vs Fair BOM
                  </div>
                  <div className="font-mono" style={{ fontSize: 10.5 }}>
                    Save up to ${quoteResult.financials.max_5yr_savings_usd.toLocaleString()} (5 yr)
                  </div>
                </div>
              </div>

              <div className="kpi-grid">
                <div className="kpi-tile" style={{ cursor: "default" }}>
                  <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-amber)" }}>QUOTED VS FAIR CAPEX</span>
                  <div className="kpi-val">${quoteResult.financials.quoted_usd.toLocaleString()}</div>
                  <div className="kpi-label">Fair benchmark: ${quoteResult.financials.fair_capex_usd.toLocaleString()}</div>
                </div>
                <div className="kpi-tile" style={{ cursor: "default" }}>
                  <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-amber)" }}>PYBAMM LIFE VS CLAIM</span>
                  <div className="kpi-val">{quoteResult.physics_audit.physics_eol_months} mo</div>
                  <div className="kpi-label">Claimed: {quoteResult.physics_audit.installer_claimed_life_months} mo ({quoteResult.physics_audit.peak_cell_temp_C}°C peak)</div>
                </div>
                <div className="kpi-tile" style={{ cursor: "default" }}>
                  <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-amber)" }}>72H BLACKOUT SURVIVAL</span>
                  <div className="kpi-val">{quoteResult.physics_audit.reliability_72h_blackout_pct}%</div>
                  <div className="kpi-label">Solar {quoteResult.physics_audit.solar_fraction_pct}% · Diesel {quoteResult.physics_audit.diesel_liters_per_year} L/yr</div>
                </div>
                <div className="kpi-tile" style={{ cursor: "default" }}>
                  <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-amber)" }}>5-YR TCO (P50 MC)</span>
                  <div className="kpi-val">${quoteResult.financials.tco_5yr_p50_usd.toLocaleString()}</div>
                  <div className="kpi-label">LCOE ${quoteResult.financials.lcoe_p50_usd_kwh}/kWh · {quoteResult.financials.replacements_in_horizon} repl.</div>
                </div>
              </div>

              {Array.isArray(quoteResult.physics_audit.soh_trajectory_months) && (
                <MiniLineChart
                  title="PyBaMM Harsh-Room Battery SOH Trajectory"
                  xData={quoteResult.physics_audit.soh_trajectory_months}
                  series={[{ label: "SOH %", values: quoteResult.physics_audit.soh_trajectory_pct, color: "#f87171" }]}
                  xLabel="mo"
                  yUnit="%"
                />
              )}

              <div className="card">
                <div className="card-title">Engineering &amp; Pricing Red Flags</div>
                {quoteResult.red_flags.map((rf, i) => (
                  <div key={i} style={{ marginBottom: 7, paddingBottom: 7, borderBottom: "1px solid rgba(255,255,255,0.06)", fontSize: 11 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong>{rf.title}</strong>
                      <span className={`badge ${rf.severity === "CRITICAL" ? "badge-rejected" : rf.severity === "WARN" ? "badge-warn" : "badge-verified"}`}>
                        {rf.severity}
                      </span>
                    </div>
                    <div style={{ color: "var(--ymir-cream-dim)", marginTop: 2 }}>{rf.detail}</div>
                  </div>
                ))}
              </div>

              <div className="card">
                <div className="card-title">Solver-Verified Counter-Specs</div>
                {quoteResult.counter_specs.map((cs, i) => (
                  <div key={i} style={{ marginBottom: 7, paddingBottom: 7, borderBottom: "1px solid rgba(255,255,255,0.06)", fontSize: 11 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                      <strong style={{ color: "var(--ymir-cyan)" }}>{cs.label}</strong>
                      <span className="badge badge-verified">
                        {cs.savings_vs_quote_5yr_usd >= 0 ? `Save $${cs.savings_vs_quote_5yr_usd.toLocaleString()}` : `+$${Math.abs(cs.savings_vs_quote_5yr_usd).toLocaleString()}`}
                      </span>
                    </div>
                    <div style={{ color: "var(--ymir-cream-dim)", marginTop: 2 }}>{cs.changes}</div>
                    <div className="font-mono" style={{ fontSize: 10.5, color: "var(--ymir-amber)", marginTop: 3 }}>
                      CAPEX ${cs.capex_usd.toLocaleString()} · Life {cs.eol_months} mo · Rel {cs.reliability_pct}% · 5-Yr TCO ${cs.tco_5yr_usd.toLocaleString()}
                    </div>
                  </div>
                ))}
              </div>

              {quoteResult.bms_calibration && typeof quoteResult.bms_calibration.mae_pct === "number" && (
                <div className="card">
                  <div className="card-title">
                    <span>Uploaded BMS Field Telemetry Audit</span>
                    <span className={`badge ${quoteResult.bms_calibration.calibrated ? "badge-calibrated" : "badge-warn"}`}>
                      MAE {quoteResult.bms_calibration.mae_pct}%
                    </span>
                  </div>
                  <div className="font-mono" style={{ fontSize: 11, color: "var(--ymir-cream-dim)" }}>
                    Points: {quoteResult.bms_calibration.n_points} · Max Err: {quoteResult.bms_calibration.max_error_pct}% · Status: {quoteResult.bms_calibration.calibrated ? "CALIBRATED" : "OUT OF TOLERANCE"}
                  </div>
                </div>
              )}
            </>
          )}

          {!showQuotePanel && activeResult && (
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

              {showEnergyWidgets && energyMicro && Array.isArray(energyMicro.series.window_hours) && (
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

              {showEnergyWidgets && energyEcon && (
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

              {showEnergyWidgets && energyFixes.length > 0 && (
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

              {activeResult.pack_id === "chemistry_kinetics_md" && Array.isArray(activeResult.series.kinetics_time_s) && (
                <MiniLineChart
                  title="Stiff Radau Chemical Kinetics A ⇄ B → C"
                  xData={activeResult.series.kinetics_time_s as number[]}
                  series={[
                    { label: "[A]", values: activeResult.series.conc_A as number[], color: "#f87171" },
                    { label: "[B]", values: activeResult.series.conc_B as number[], color: "#d48a28" },
                    { label: "[C]", values: activeResult.series.conc_C as number[], color: "#34d399" },
                  ]}
                  xLabel="s"
                  yUnit="mol/L"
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

              {activeResult.pack_id === "electromagnetics" && Array.isArray(activeResult.series.fdtd_z_cells) && (
                <MiniLineChart
                  title="1D Maxwell FDTD Electric Field E_z (Dielectric Slab)"
                  xData={activeResult.series.fdtd_z_cells as number[]}
                  series={[{ label: "E_z", values: activeResult.series.fdtd_ez_final as number[], color: "#d48a28" }]}
                  xLabel="cell"
                  yUnit="V/m"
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

              {activeResult.pack_id === "genetics_healthcare" && Array.isArray(activeResult.series.pk_time_h) && (
                <MiniLineChart
                  title="Clinical 2-Compartment Plasma PK Curve"
                  xData={activeResult.series.pk_time_h as number[]}
                  series={[{ label: "Plasma mg/L", values: activeResult.series.pk_conc_mg_L as number[], color: "#4fd1e0" }]}
                  xLabel="hr"
                  yUnit="mg/L"
                />
              )}

              {activeResult.pack_id === "hypothesis_relativity" && Array.isArray(activeResult.series.betas) && (
                <MiniLineChart
                  title="Relativistic Proton Kinetic Energy (γ-1)mc²"
                  xData={activeResult.series.betas as number[]}
                  series={[{ label: "E_k (MeV)", values: activeResult.series.ek_curve_MeV as number[], color: "#c084fc" }]}
                  xLabel="v/c"
                  yUnit="MeV"
                />
              )}

              {activeResult.pack_id === "circuits_technology" && Array.isArray(activeResult.series.rlc_time_ms) && (
                <MiniLineChart
                  title="RLC Output Filter Transient Step Response"
                  xData={activeResult.series.rlc_time_ms as number[]}
                  series={[{ label: "V_out (V)", values: activeResult.series.rlc_voltage_V as number[], color: "#d48a28" }]}
                  xLabel="ms"
                  yUnit="V"
                />
              )}

              {activeResult.pack_id === "mathematics_verifier" && Array.isArray(activeResult.series.time_s) && (
                <MiniLineChart
                  title="SymPy Exact vs 2nd-Order Midpoint ODE"
                  xData={activeResult.series.time_s as number[]}
                  series={[
                    { label: "Exact", values: activeResult.series.exact_x as number[], color: "#4fd1e0" },
                    { label: "Numeric", values: activeResult.series.numeric_x as number[], color: "#d48a28" },
                  ]}
                  xLabel="s"
                  yUnit="x(t)"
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

      <footer className="time-hud">
        <div className="time-row">
          <button className="pill-btn primary" onClick={() => setIsPlaying((p) => !p)} title="Play/Pause Time-Warp">
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
            {isPlaying ? "Pause" : "Time-Warp"}
          </button>
          <button className="pill-btn" onClick={() => setTimeProgress(0)} title="Reset Clock" aria-label="Reset Clock">
            <RotateCcw size={14} />
          </button>

          <div style={{ flex: 1 }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 2 }}>
              <span className="font-mono" style={{ color: "var(--ymir-amber)", fontWeight: 700 }}>
                SIM CLOCK: {simClockLabel}
              </span>
              <span className="font-mono" style={{ color: "var(--ymir-cream-dim)" }}>
                WALL SOLVE: {activeResult ? `${activeResult.wall_time_ms} ms` : "—"} · DUAL CLOCK
              </span>
            </div>
            <input type="range" min={0} max={1} step={0.01} value={timeProgress} onChange={(e) => setTimeProgress(Number(e.target.value))} />
          </div>

          <select style={{ width: 88 }} value={timeSpeed} onChange={(e) => setTimeSpeed(Number(e.target.value))} aria-label="Time speed">
            <option value={0.4}>1x Real</option>
            <option value={1}>10x</option>
            <option value={2.5}>1 Mo/s</option>
            <option value={5}>1 Yr/s</option>
          </select>
        </div>

        <div className="studio-row">
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <button
              className={`pill-btn ${walkMode ? "primary" : ""}`}
              style={{ padding: "4px 8px", fontSize: 11 }}
              onClick={handleToggleWalkMode}
              disabled={sceneId === "earth"}
              title="First-Person Lab Walk Mode (Shortcut: F)"
            >
              <Footprints size={12} /> {walkMode ? "Walking (F)" : "Walk (F)"}
            </button>
            <button
              className={`pill-btn ${weatherEnabled ? "active" : ""}`}
              style={{ padding: "4px 8px", fontSize: 11, borderColor: weatherEnabled ? "var(--ymir-cyan)" : undefined }}
              onClick={() => setWeatherEnabled((w) => !w)}
              title="Toggle Dynamic Earth Climate Weather FX"
            >
              <CloudRain size={12} color={weatherEnabled ? "#4fd1e0" : undefined} /> {weatherEnabled ? `Weather: ${activeWeatherLabel}` : "Weather Off"}
            </button>
            <div className="studio-sun-ctrl font-mono" title="Dynamic Day/Night Sun Elevation">
              <Sun size={12} color="#d48a28" />
              <span>{sunClockText}</span>
              <input
                type="range"
                min={0}
                max={23.5}
                step={0.5}
                value={sunHour}
                onChange={(e) => setSunHour(Number(e.target.value))}
                style={{ width: 92 }}
                aria-label="Sun hour"
              />
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <label className="pill-btn" style={{ padding: "4px 8px", fontSize: 11 }} title="Drop in custom 3D CAD/glTF model (.glb / .gltf)">
              <Upload size={12} /> {customModelName ? customModelName.slice(0, 14) : "Import .GLB"}
              <input type="file" accept=".glb,.gltf" style={{ display: "none" }} onChange={handleImportGlb} />
            </label>
            {customModelUrl && (
              <button className="pill-btn" style={{ padding: "4px 6px", fontSize: 11 }} onClick={handleClearCustomModel} title="Remove custom 3D model">
                <X size={11} />
              </button>
            )}
            <button
              className="pill-btn"
              style={{ padding: "4px 8px", fontSize: 11, borderColor: "rgba(212,138,40,0.55)" }}
              onClick={() => exportGlbRef.current?.()}
              title="Export active 3D scene as .glb for Unreal Engine 5 / Blender / Omniverse"
            >
              <Box size={12} color="#d48a28" /> Export UE5 .GLB
            </button>
          </div>
        </div>
      </footer>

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

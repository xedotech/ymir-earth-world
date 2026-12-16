import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Atom,
  Bot,
  Box,
  Building2,
  Car,
  CheckCircle2,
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
  Info,
  KeyRound,
  Layers,
  Loader2,
  MapPin,
  Pause,
  Play,
  Plug,
  Radio,
  RefreshCw,
  RotateCcw,
  Satellite,
  Search,
  Shield,
  Smartphone,
  Sparkles,
  Sun,
  Upload,
  Video,
  Volume2,
  VolumeX,
  Wind,
  X,
  Zap,
} from "lucide-react";
import { api } from "./api";
import { ClaimDrawer } from "./components/ClaimDrawer";
import { FieldHeatmap2D, MiniLineChart, WaferDieMap } from "./components/MiniChart";
import {
  DEFAULT_GOOGLE_3D_TILES_ASSET_ID,
  isLocalhostOrigin,
  sanitizeTokenMessage,
} from "./components/photorealisticHelpers";
import { WorldViewport3D } from "./components/WorldViewport3D";
import { computeLocalSolarHour } from "./components/solarEphemeris";
import { SiteSourceEvidence } from "./components/SiteSourceEvidence";
import { CoastalTideReplayPanel } from "./components/CoastalTideReplayPanel";
import { ShorelineElevationPanel } from "./components/ShorelineElevationPanel";
import { MicrogridPlansPanel } from "./components/MicrogridPlansPanel";
import { MeterReplayPanel } from "./components/MeterReplayPanel";
import { SolarEvidencePanel } from "./components/SolarEvidencePanel";
import { RoofStudio } from "./components/RoofStudio";
import type { BuildingInteriorLevel } from "./components/realDistrictScene";
import type {
  AgentTurn,
  BootstrapData,
  BuildingFootprint,
  Claim,
  CoupledChainMeta,
  CoupledRunResult,
  DistrictRenderMode,
  EarthLocation,
  InspectableStation,
  IoTStreamStatus,
  LocalCesiumStatus,
  PackRunResult,
  PerfMetrics,
  PhotorealisticDiagnostics,
  PhotorealisticPreset,
  PhotorealisticQuality,
  QuoteAuditResult,
  RealEarthSiteTwin,
  RealityGapEntry,
  WeatherOverride,
  WorldSceneId,
} from "./types";

const PhotorealisticDistrictViewport = lazy(() => import("./components/PhotorealisticDistrictViewport"));

function createMissingTokenDiagnostics(detail?: string, assetId = DEFAULT_GOOGLE_3D_TILES_ASSET_ID): PhotorealisticDiagnostics {
  return {
    state: "missing_token",
    detail:
      detail ||
      "Enter a read-only Cesium ion token in the masked local input or configure gitignored config/cesium.local.json. Existing OSM Real District stays active as fallback.",
    visibleContentTiles: 0,
    visibleTriangles: 0,
    totalLoadedContentTiles: 0,
    failedTilesCount: 0,
    googleAttributionVisible: false,
    attributionSummary: "No Photorealistic tiles loaded (OSM fallback active)",
    tokenSource: "none",
    assetId,
    lastUpdatedUtc: new Date().toISOString(),
  };
}

const SCENES: Array<{ id: WorldSceneId; label: string; icon: React.ReactNode }> = [
  { id: "real_earth", label: "Real District", icon: <Building2 size={12} /> },
  { id: "earth", label: "Globe", icon: <Globe size={12} /> },
  { id: "microgrid", label: "Energy", icon: <Zap size={12} /> },
  { id: "ev_lab", label: "EV", icon: <Car size={12} /> },
  { id: "euv_foundry", label: "EUV", icon: <Cpu size={12} /> },
  { id: "device_qual", label: "Devices", icon: <Smartphone size={12} /> },
  { id: "quantum_atoms", label: "Quantum", icon: <Atom size={12} /> },
  { id: "wind_tunnel", label: "CFD/EM", icon: <Wind size={12} /> },
  { id: "bio_health", label: "Bio/Psych", icon: <Dna size={12} /> },
];

export const App: React.FC = () => {
  const [boot, setBoot] = useState<BootstrapData | null>(null);
  const [sceneId, setSceneId] = useState<WorldSceneId>("real_earth");
  const [leftTab, setLeftTab] = useState<"lab" | "quote" | "crew" | "discover" | "all">("lab");
  const [selectedLocId, setSelectedLocId] = useState<string>("london");
  const [liveLoc, setLiveLoc] = useState<EarthLocation | null>(null);
  const [hudVisible, setHudVisible] = useState<boolean>(true);

  // 3D Studio Controls (Day/Night Sun, Weather FX, Eye-Level Walk, Auto Walkthrough, Spatial Audio, WebM Recording, glTF Bridge)
  const [sunHour, setSunHour] = useState<number>(13.5);
  const [weatherEnabled, setWeatherEnabled] = useState<boolean>(true);
  const [weatherOverride, setWeatherOverride] = useState<WeatherOverride>("auto");
  const [walkMode, setWalkMode] = useState<boolean>(true);
  const [driveMode, setDriveMode] = useState<boolean>(false);
  const [driveCamView, setDriveCamView] = useState<"chase" | "hood">("chase");
  const [headlightsOn, setHeadlightsOn] = useState<boolean>(false);
  const [autoWalk, setAutoWalk] = useState<boolean>(false);
  const [audioEnabled, setAudioEnabled] = useState<boolean>(false);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [perfMetrics, setPerfMetrics] = useState<PerfMetrics | null>(null);
  const [inspectedStation, setInspectedStation] = useState<InspectableStation | null>(null);
  const [selectedBuilding, setSelectedBuilding] = useState<BuildingFootprint | null>(null);
  const [enteredBuilding, setEnteredBuilding] = useState<BuildingFootprint | null>(null);
  const [enteredBuildingLevel, setEnteredBuildingLevel] = useState<BuildingInteriorLevel>("ground");
  const [gpuQualityMode, setGpuQualityMode] = useState<"auto" | "fast_igpu" | "full_pbr">("auto");
  const [buildingMaterialId, setBuildingMaterialId] = useState<
    "steel_304" | "al6061_frame" | "ti_6al4v" | "reinforced_concrete_c40" | "cfrp_t800" | "glulam_timber_gl28"
  >("steel_304");

  const handleInspectBuilding = useCallback((b: BuildingFootprint) => {
    setSelectedBuilding(b);
    if (b.structural_material) {
      setBuildingMaterialId(b.structural_material);
    } else if (b.archetype === "glass_tower" || b.archetype === "modern_grid_tower" || b.archetype === "hyatt_stepped") {
      setBuildingMaterialId("steel_304");
    } else {
      setBuildingMaterialId("reinforced_concrete_c40");
    }
  }, []);
  const [showApprox, setShowApprox] = useState<boolean>(false);
  const [customModelUrl, setCustomModelUrl] = useState<string | null>(null);
  const [customModelName, setCustomModelName] = useState<string>("");
  const [studioToast, setStudioToast] = useState<string>("");
  const exportGlbRef = useRef<(() => void) | null>(null);
  const jumpWaypointRef = useRef<((idx: number) => void) | null>(null);
  const enterBuildingRef = useRef<((b: BuildingFootprint | null, level?: BuildingInteriorLevel) => void) | null>(null);
  const pendingBuildingEnterRef = useRef<{ building: BuildingFootprint; level: BuildingInteriorLevel } | null>(null);
  const pendingWaypointJumpRef = useRef<number | null>(null);
  const recordWalkthroughRef = useRef<((active: boolean) => void) | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Optional Localhost-Only Cesium ion + Google Photorealistic 3D Tiles State (in-memory only; never persisted or logged)
  const localhostAllowedClient = useMemo(() => isLocalhostOrigin(), []);
  const [districtRenderMode, setDistrictRenderMode] = useState<DistrictRenderMode>("osm_fallback");
  const [localCesiumStatus, setLocalCesiumStatus] = useState<LocalCesiumStatus | null>(null);
  const [maskedIonTokenInput, setMaskedIonTokenInput] = useState<string>("");
  const [activeIonToken, setActiveIonToken] = useState<string>("");
  const [activeIonTokenSource, setActiveIonTokenSource] = useState<
    "masked_input" | "local_config_file" | "env" | "none"
  >("none");
  const [photoAssetId, setPhotoAssetId] = useState<number>(DEFAULT_GOOGLE_3D_TILES_ASSET_ID);
  const [photoRetryNonce, setPhotoRetryNonce] = useState<number>(0);
  const [photoQuality, setPhotoQuality] = useState<PhotorealisticQuality>("balanced");
  const [photoDiag, setPhotoDiag] = useState<PhotorealisticDiagnostics>(() =>
    createMissingTokenDiagnostics()
  );
  const photoFlyToStationRef = useRef<((station: InspectableStation) => void) | null>(null);
  const photoFlyToWaypointRef = useRef<((idx: number) => void) | null>(null);
  const photoFlyToPresetRef = useRef<((preset: PhotorealisticPreset) => void) | null>(null);
  const photoResetViewRef = useRef<(() => void) | null>(null);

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

  // Discovery Lab, Real-Earth Site Twin, Coupled DAGs & Live IoT Telemetry States
  const [synthPreset, setSynthPreset] = useState<string>("co2_to_methanol");
  const [synthTempK, setSynthTempK] = useState<number>(500);
  const [synthResult, setSynthResult] = useState<Record<string, unknown> | null>(null);
  const [invResult, setInvResult] = useState<Record<string, unknown> | null>(null);
  const [customPackId, setCustomPackId] = useState<string>("cfd_navier_stokes_2d");
  const [earthSearch, setEarthSearch] = useState<string>("San Francisco — Embarcadero & Ferry Building");
  const [siteTwin, setSiteTwin] = useState<RealEarthSiteTwin | null>(null);
  const districtGeometry = siteTwin?.geometry_source ??
    (siteTwin?.district_id === "sf_embarcadero" ? "curated_osm" : siteTwin?.osm_live ? "live_osm" : "synthetic_preview");
  const districtHasMappedGeometry = districtGeometry === "curated_osm" || districtGeometry === "live_osm";
  const districtHasSolverStation = Boolean(siteTwin?.inspectable_stations?.length);
  const districtGeometryLabel = {
    curated_osm: "Curated OSM district",
    live_osm: "Mapped OSM geometry",
    no_mapped_features: "No mapped geometry in this area",
    synthetic_preview: "Generated preview geometry",
  }[districtGeometry];
  const [siteLabel, setSiteLabel] = useState<string>("San Francisco — Embarcadero & Ferry Building");
  const [tideOffsetM, setTideOffsetM] = useState<number>(0);
  const handleTideLevelChange = useCallback((lvl: number | null) => setTideOffsetM(lvl ?? 0), []);
  const [coupledChains, setCoupledChains] = useState<CoupledChainMeta[]>([]);
  const [selectedChain, setSelectedChain] = useState<string>("atomic_to_grid_economics");
  const [coupledResult, setCoupledResult] = useState<CoupledRunResult | null>(null);
  const [iotStatus, setIotStatus] = useState<IoTStreamStatus | null>(null);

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
    setDriveMode(false);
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
      const def = d.locations.find((l) => l.location_id === "london") || d.locations[0];
      if (def) setLiveLoc(def);
      // Launch directly into flagship playable ground-level Real District (SF Embarcadero & Ferry Building)
      api
        .siteTwin(37.7953, -122.3942, 340)
        .then((twin) => {
          setSiteTwin(twin);
          setSiteLabel(twin.name || "San Francisco — Embarcadero & Ferry Building");
          runCurrentScene("real_earth", def?.location_id || "london", undefined, twin);
        })
        .catch(() => {
          runCurrentScene("real_earth", def?.location_id || "london");
        });
    });
    api.coupledChains().then((c) => setCoupledChains(c.chains)).catch(() => {});
    api
      .photorealisticStatus()
      .then((st) => {
        setLocalCesiumStatus(st);
        if (st.asset_id) setPhotoAssetId(st.asset_id);
      })
      .catch(() => {});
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
    subOverride?: { quantum?: "quantum" | "chemistry"; aero?: "aero" | "em"; bio?: "bio" | "health" },
    twinOverride?: RealEarthSiteTwin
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
      } else if (sc === "real_earth") {
        const twin = twinOverride ?? siteTwin ?? (await api.siteTwin(37.7953, -122.3942, 340));
        if (mySeq !== reqSeqRef.current) return;
        setSiteTwin(twin);
        const primaryStation = twin.inspectable_stations?.[0];
        if (!primaryStation) {
          setActiveResult(null);
          showStudioToast("This location has no site solver station.");
          return;
        }
        const res = await api.runPack(primaryStation.pack_id, {
          ...primaryStation.spec,
          ambient_temp_C: twin.ambient_temp_C,
          wind_speed_m_s: twin.wind_speed_m_s,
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
    setDriveMode(false);
    setSelectedBuilding(null);
    setEnteredBuilding(null);
    setTideOffsetM(0);
    setLeftTab("lab");
    runCurrentScene(nextScene, selectedLocId);
  };

  const showEarthDistrict = (twin: RealEarthSiteTwin, name: string) => {
    setSiteTwin(twin);
    setSiteLabel(name);
    setSceneId("real_earth");
    setLeftTab("lab");
    setAutoWalk(false);
    setDriveMode(false);
    setSelectedBuilding(null);
    setEnteredBuilding(null);
    setTideOffsetM(0);
    pendingBuildingEnterRef.current = null;
    setInspectedStation(null);
    setActiveResult(null);
  };

  const handleSelectLocation = async (locId: string, fetchLive = false) => {
    const mySeq = ++reqSeqRef.current;
    setSelectedLocId(locId);
    setBusy(true);
    setErrorMsg("");
    try {
      const loc = await api.location(locId, fetchLive);
      if (mySeq !== reqSeqRef.current) return;
      setLiveLoc(loc);
      if (sceneId === "real_earth") {
        const twin = await api.siteTwin(loc.latitude, loc.longitude, 200);
        if (mySeq !== reqSeqRef.current) return;
        showEarthDistrict(twin, loc.country ? `${loc.name}, ${loc.country}` : loc.name);
      }
    } catch (e) {
      if (sceneId === "real_earth" && mySeq === reqSeqRef.current) setErrorMsg(String(e));
    } finally {
      if (mySeq === reqSeqRef.current) setBusy(false);
    }
    if (sceneId !== "real_earth" && mySeq === reqSeqRef.current) await runCurrentScene(sceneId, locId);
  };

  const handleLoadEarthPlace = async (queryOverride?: string) => {
    const q = (queryOverride ?? earthSearch).trim();
    if (!q) return;
    const mySeq = ++reqSeqRef.current;
    setBusy(true);
    setErrorMsg("");
    try {
      const geo = await api.geocode(q);
      if (mySeq !== reqSeqRef.current) return;
      const top = geo.results[0];
      if (!top) throw new Error("No coordinates found.");
      const twin = await api.siteTwin(top.lat, top.lon, 200);
      if (mySeq !== reqSeqRef.current) return;
      showEarthDistrict(twin, top.name);
      showStudioToast(`Loaded ${top.name}`);
    } catch (e) {
      if (mySeq === reqSeqRef.current) setErrorMsg(String(e));
    } finally {
      if (mySeq === reqSeqRef.current) setBusy(false);
    }
  };

  const handlePickGlobeCoords = async (lat: number, lon: number) => {
    const coordStr = `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
    setEarthSearch(coordStr);
    await handleLoadEarthPlace(coordStr);
  };

  const handleRunCoupledChain = async () => {
    setBusy(true);
    setErrorMsg("");
    try {
      const out = await api.runCoupledChain(selectedChain, selectedLocId);
      setCoupledResult(out);
      refreshClaims();
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleIotPulse = async () => {
    setBusy(true);
    try {
      const st = await api.iotSimulatePulse(`${selectedLocId}-site-01`, selectedLocId);
      setIotStatus(st);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleIotCalibrate = async () => {
    setBusy(true);
    try {
      await api.iotCalibrate(`${selectedLocId}-site-01`);
      api.realityGaps().then(setRealityGaps).catch(() => {});
      showStudioToast("Live IoT stream calibrated against PyBaMM & committed to Reality-Gap Meter");
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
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
      const res = await api.runPack(customPackId, customPackId === "coastal_tide_replay" ? {} : { location_id: selectedLocId });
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

  const isLocalEvaluationAllowed =
    localhostAllowedClient && (localCesiumStatus ? localCesiumStatus.localhost_allowed : true);

  const isPhotorealisticCanvasActive =
    sceneId === "real_earth" &&
    districtRenderMode === "photorealistic" &&
    isLocalEvaluationAllowed &&
    Boolean(siteTwin) &&
    activeIonToken.trim().length > 0;

  const handleLoadIgnoredLocalConfigToken = useCallback(
    async (activatePhotorealistic = true) => {
      if (!localhostAllowedClient) {
        setPhotoDiag(
          createMissingTokenDiagnostics(
            "Photorealistic Cesium ion evaluation is strictly limited to localhost."
          )
        );
        return false;
      }
      try {
        const status = await api.photorealisticStatus();
        setLocalCesiumStatus(status);
        if (status.asset_id) setPhotoAssetId(status.asset_id);
        if (!status.localhost_allowed) {
          setPhotoDiag(
            createMissingTokenDiagnostics(
              "Localhost-only policy blocked local Cesium ion config from a non-localhost origin.",
              status.asset_id
            )
          );
          return false;
        }
        const resolved = await api.resolveLocalCesiumToken();
        if (resolved.asset_id) setPhotoAssetId(resolved.asset_id);
        if (resolved.available && resolved.token) {
          const src = resolved.source === "env" ? "env" : "local_config_file";
          setActiveIonToken(resolved.token);
          setActiveIonTokenSource(src);
          setPhotoDiag({
            state: "loading",
            detail: `Loaded read-only token from ${src === "env" ? "local env" : resolved.config_path}; authenticating with Cesium ion & awaiting visible Google 3D Tiles...`,
            visibleContentTiles: 0,
            visibleTriangles: 0,
            totalLoadedContentTiles: 0,
            failedTilesCount: 0,
            googleAttributionVisible: false,
            attributionSummary: "Waiting for provider attribution credits",
            tokenSource: src,
            assetId: resolved.asset_id || DEFAULT_GOOGLE_3D_TILES_ASSET_ID,
            lastUpdatedUtc: new Date().toISOString(),
          });
          if (activatePhotorealistic) {
            setAutoWalk(false);
            setDistrictRenderMode("photorealistic");
          }
          showStudioToast(`Loaded local Cesium ion config (${resolved.config_path}) — streaming tiles...`);
          return true;
        }
        setPhotoDiag(
          createMissingTokenDiagnostics(
            resolved.config_error ||
              `No token found in ${resolved.config_path}. Paste a read-only Cesium ion token in the masked input or create ${resolved.config_path}.`,
            resolved.asset_id
          )
        );
        return false;
      } catch (err) {
        setPhotoDiag(
          createMissingTokenDiagnostics(
            `Local config check unavailable (${sanitizeTokenMessage(err)}). Use the masked input or OSM fallback district.`
          )
        );
        return false;
      }
    },
    [localhostAllowedClient, showStudioToast]
  );

  const handleSelectDistrictRenderMode = useCallback(
    async (mode: DistrictRenderMode) => {
      if (mode === "osm_fallback") {
        setDistrictRenderMode("osm_fallback");
        showStudioToast("Real District: Existing OSM + DEM + PBR Fallback View active");
        return;
      }

      setAutoWalk(false);
      setDriveMode(false);
      setDistrictRenderMode("photorealistic");

      if (!localhostAllowedClient) {
        setPhotoDiag(
          createMissingTokenDiagnostics(
            "Photorealistic Cesium ion view is restricted to localhost Community evaluation. Showing OSM fallback district."
          )
        );
        return;
      }

      if (activeIonToken.trim().length > 0) {
        return;
      }

      // If user already typed into the masked input, apply it cleanly in memory.
      if (maskedIonTokenInput.trim().length > 0) {
        const tok = maskedIonTokenInput.trim();
        setActiveIonToken(tok);
        setActiveIonTokenSource("masked_input");
        setPhotoDiag({
          state: "loading",
          detail: "Authenticating read-only Cesium ion token from masked input & awaiting visible Google 3D Tiles...",
          visibleContentTiles: 0,
          visibleTriangles: 0,
          totalLoadedContentTiles: 0,
          failedTilesCount: 0,
          googleAttributionVisible: false,
          attributionSummary: "Waiting for provider attribution credits",
          tokenSource: "masked_input",
          assetId: photoAssetId,
          lastUpdatedUtc: new Date().toISOString(),
        });
        return;
      }

      // Otherwise check ignored local config (`config/cesium.local.json`) on localhost.
      await handleLoadIgnoredLocalConfigToken(true);
    },
    [
      localhostAllowedClient,
      activeIonToken,
      maskedIonTokenInput,
      photoAssetId,
      handleLoadIgnoredLocalConfigToken,
      showStudioToast,
    ]
  );

  const handleApplyMaskedIonToken = useCallback(() => {
    if (!localhostAllowedClient) {
      showStudioToast("Photorealistic Cesium ion token entry is strictly localhost-only");
      return;
    }
    const tok = maskedIonTokenInput.trim();
    if (!tok) {
      setActiveIonToken("");
      setActiveIonTokenSource("none");
      setPhotoDiag(
        createMissingTokenDiagnostics(
          "Masked token input is empty. Paste a read-only Cesium ion token or configure config/cesium.local.json.",
          photoAssetId
        )
      );
      return;
    }
    setAutoWalk(false);
    setActiveIonToken(tok);
    setActiveIonTokenSource("masked_input");
    setPhotoRetryNonce((n) => n + 1);
    setDistrictRenderMode("photorealistic");
    setPhotoDiag({
      state: "loading",
      detail: "Authenticating read-only Cesium ion token (in-memory only) & streaming Google Photorealistic 3D Tiles...",
      visibleContentTiles: 0,
      visibleTriangles: 0,
      totalLoadedContentTiles: 0,
      failedTilesCount: 0,
      googleAttributionVisible: false,
      attributionSummary: "Waiting for provider attribution credits",
      tokenSource: "masked_input",
      assetId: photoAssetId,
      lastUpdatedUtc: new Date().toISOString(),
    });
    showStudioToast("Connecting Cesium ion (read-only token held in memory only)...");
  }, [localhostAllowedClient, maskedIonTokenInput, photoAssetId, showStudioToast]);

  const handleClearIonToken = useCallback(() => {
    setMaskedIonTokenInput("");
    setActiveIonToken("");
    setActiveIonTokenSource("none");
    setPhotoDiag(
      createMissingTokenDiagnostics(
        "Token cleared from memory. Existing OSM Real District is active as fallback.",
        photoAssetId
      )
    );
    showStudioToast("Cleared in-memory Cesium ion token · OSM fallback active");
  }, [photoAssetId, showStudioToast]);

  const handleInspectStation = useCallback(
    async (station: InspectableStation) => {
      setInspectedStation(station);
      if (isPhotorealisticCanvasActive) {
        photoFlyToStationRef.current?.(station);
      }
      setBusy(true);
      setErrorMsg("");
      try {
        const spec = {
          ...station.spec,
          ...(siteTwin
            ? {
                ambient_temp_C: siteTwin.ambient_temp_C,
                wind_speed_m_s: siteTwin.wind_speed_m_s,
              }
            : {}),
        };
        const res = await api.runPack(station.pack_id, spec);
        setActiveResult(res);
        refreshClaims();
        showStudioToast(`Inspected ${station.short_label} · Solved ${station.pack_id} (${res.wall_time_ms} ms)`);
      } catch (e) {
        setErrorMsg(String(e));
      } finally {
        setBusy(false);
      }
    },
    [siteTwin, showStudioToast, isPhotorealisticCanvasActive]
  );

  const handleEnterGrandNave = useCallback(
    (wpIndexOverride?: number) => {
      const wps = siteTwin?.walk_route || [];
      const idx =
        typeof wpIndexOverride === "number" && wpIndexOverride >= 0
          ? wpIndexOverride
          : wps.findIndex((w) => w.id.endsWith("_interior"));
      if (idx < 0) return;
      setAutoWalk(false);
      setDriveMode(false);
      setSceneId("real_earth");
      setWalkMode(true);
      if (isPhotorealisticCanvasActive || districtRenderMode === "photorealistic") {
        pendingWaypointJumpRef.current = idx;
        setDistrictRenderMode("osm_fallback");
        showStudioToast(
          "Switched to OSM+PBR mode — Google 3D Tiles are exterior photogrammetry shells; entering interior."
        );
      } else {
        jumpWaypointRef.current?.(idx);
      }
    },
    [siteTwin?.walk_route, isPhotorealisticCanvasActive, districtRenderMode, showStudioToast]
  );

  const handleToggleDriveMode = useCallback(() => {
    setAutoWalk(false);
    setSceneId("real_earth");
    if (isPhotorealisticCanvasActive || districtRenderMode === "photorealistic") {
      setDistrictRenderMode("osm_fallback");
      setDriveMode(true);
      showStudioToast("Switched to OSM+PBR · Driving Fastback EV (WASD steer/accel · Space brake · V exit)");
      return;
    }
    setDriveMode((prev) => {
      const next = !prev;
      if (!next) setWalkMode(true);
      showStudioToast(
        next
          ? "Driving Fastback EV (1840 kg · 280 kW · 75 kWh) · WASD/Arrows drive · Space brake · V exit"
          : "Exited EV · Eye-level walk active"
      );
      return next;
    });
  }, [isPhotorealisticCanvasActive, districtRenderMode, showStudioToast]);

  const handleVerifyEvDrive = useCallback(async () => {
    if (!siteTwin) return;
    const speedKmh = Math.max(45, Math.min(130, Math.round(perfMetrics?.vehicleTelemetry?.speedKmh || 70)));
    setBusy(true);
    setErrorMsg("");
    try {
      const res = await api.runPack("ev_vehicle", {
        location_name: siteLabel,
        altitude_m: Math.max(0, siteTwin.elevation_m),
        ambient_temp_C: Math.max(-30, Math.min(55, siteTwin.ambient_temp_C)),
        cd: 0.22,
        curb_mass_kg: 1840,
        battery_kwh: 75,
        motor_power_kW: 280,
        cruise_speed_kmh: speedKmh,
      });
      setActiveResult(res);
      refreshClaims();
      showStudioToast(`EV Trip verified by ev_vehicle RK45 solver (${speedKmh} km/h · ${res.wall_time_ms} ms)`);
    } catch (e) {
      setErrorMsg(String(e));
    } finally {
      setBusy(false);
    }
  }, [siteTwin, siteLabel, perfMetrics?.vehicleTelemetry?.speedKmh, showStudioToast]);

  const handleInspectBuildingMicrogrid = useCallback(
    async (b: BuildingFootprint) => {
      if (!siteTwin) return;
      const pvKwp = Math.max(5, Math.min(4500, Math.round(b.footprint_m2 * 0.35 * 0.21)));
      const battBankKwh = Math.max(20, Math.min(18000, Math.round(pvKwp * 2.1)));
      const dailyKwh = Math.max(30, Math.min(25000, Math.round(pvKwp * 3.1)));
      const label = b.name || `OSM ${b.archetype || "Building"} (${b.id})`;
      setBusy(true);
      setErrorMsg("");
      try {
        const res = await api.runPack("energy_microgrid", {
          location_id: siteTwin.district_id || "district_building",
          location_name: `${label} (${siteLabel})`,
          latitude: siteTwin.lat,
          longitude: siteTwin.lon,
          altitude_m: Math.max(0, siteTwin.elevation_m),
          ambient_temp_C: Math.max(-20, Math.min(55, siteTwin.ambient_temp_C)),
          wind_speed_m_s: siteTwin.wind_speed_m_s,
          pv_kwp: pvKwp,
          battery_kwh: battBankKwh,
          daily_load_kwh: dailyKwh,
          chemistry: "lfp_cell",
        });
        setActiveResult(res);
        refreshClaims();
        showStudioToast(`Simulated ${label}: ${pvKwp} kWp rooftop PV (${res.wall_time_ms} ms)`);
      } catch (e) {
        setErrorMsg(String(e));
      } finally {
        setBusy(false);
      }
    },
    [siteTwin, siteLabel, showStudioToast]
  );

  const handleInspectBuildingFea = useCallback(
    async (
      b: BuildingFootprint,
      matOverride?:
        | "steel_304"
        | "al6061_frame"
        | "ti_6al4v"
        | "reinforced_concrete_c40"
        | "cfrp_t800"
        | "glulam_timber_gl28"
    ) => {
      if (!siteTwin) return;
      const matId = matOverride || buildingMaterialId;
      const label = b.name || `OSM ${b.archetype || "Building"} (${b.id})`;
      const lengthM = Number(Math.min(6.0, Math.max(1.2, Math.sqrt(b.footprint_m2) * 0.14)).toFixed(2));
      const tipLoadN = Math.round(
        Math.min(45000, Math.max(3500, b.height_m * 180 + (siteTwin.wind_speed_m_s || 4) * 950))
      );
      setBusy(true);
      setErrorMsg("");
      try {
        const res = await api.runPack("structural_fea_2d", {
          material_id: matId,
          length_m: lengthM,
          height_m: 0.38,
          thickness_m: 0.06,
          tip_load_N: tipLoadN,
        });
        setActiveResult(res);
        refreshClaims();
        showStudioToast(`Structural FEA (${matId}) for ${label}: ${lengthM} m bay, ${tipLoadN.toLocaleString()} N load (${res.wall_time_ms} ms)`);
      } catch (e) {
        setErrorMsg(String(e));
      } finally {
        setBusy(false);
      }
    },
    [siteTwin, buildingMaterialId, showStudioToast]
  );

  const handleInspectBuildingComfort = useCallback(
    async (b: BuildingFootprint) => {
      if (!siteTwin) return;
      const label = b.name || `OSM ${b.archetype || "Building"} (${b.id})`;
      const indoorTempC = Number(
        (21.5 + Math.max(-2.5, Math.min(3.5, (siteTwin.ambient_temp_C - 21.5) * 0.15))).toFixed(1)
      );
      const indoorRh = Math.round(Math.min(65, Math.max(35, siteTwin.relative_humidity_pct)));
      const altM = Math.max(0, Math.round(siteTwin.elevation_m + b.height_m));
      setBusy(true);
      setErrorMsg("");
      try {
        const res = await api.runPack("human_physiology_cardio", {
          location_name: `${label} (${siteLabel})`,
          altitude_m: altM,
          ambient_temp_C: indoorTempC,
          relative_humidity_pct: indoorRh,
          metabolic_mets: 1.4,
          clothing_clo: 0.7,
        });
        setActiveResult(res);
        refreshClaims();
        showStudioToast(`HVAC Comfort for ${label}: ${indoorTempC}°C / ${indoorRh}% RH (${res.wall_time_ms} ms)`);
      } catch (e) {
        setErrorMsg(String(e));
      } finally {
        setBusy(false);
      }
    },
    [siteTwin, siteLabel, showStudioToast]
  );

  const handleEnterSelectedBuilding = useCallback(
    (b: BuildingFootprint, level: BuildingInteriorLevel = "ground") => {
      setAutoWalk(false);
      setDriveMode(false);
      setSceneId("real_earth");
      setWalkMode(true);
      setEnteredBuilding(b);
      setEnteredBuildingLevel(level);
      if (isPhotorealisticCanvasActive || districtRenderMode === "photorealistic") {
        pendingBuildingEnterRef.current = { building: b, level };
        setDistrictRenderMode("osm_fallback");
        showStudioToast(
          level === "ground"
            ? "Switched to OSM+PBR mode — entering street-level 1F Ground Lobby."
            : "Switched to OSM+PBR mode — entering Sky-Lobby & MEP Engineering Floor."
        );
      } else {
        enterBuildingRef.current?.(b, level);
      }
    },
    [isPhotorealisticCanvasActive, districtRenderMode, showStudioToast]
  );

  const handleExitBuilding = useCallback(() => {
    setEnteredBuilding(null);
    pendingBuildingEnterRef.current = null;
    enterBuildingRef.current?.(null);
  }, []);

  useEffect(() => {
    if (!isPhotorealisticCanvasActive && sceneId === "real_earth" && siteTwin && pendingWaypointJumpRef.current !== null) {
      const targetIdx = pendingWaypointJumpRef.current;
      pendingWaypointJumpRef.current = null;
      setWalkMode(true);
      jumpWaypointRef.current?.(targetIdx);
    }
    if (!isPhotorealisticCanvasActive && sceneId === "real_earth" && siteTwin && pendingBuildingEnterRef.current !== null) {
      const { building, level } = pendingBuildingEnterRef.current;
      pendingBuildingEnterRef.current = null;
      setWalkMode(true);
      enterBuildingRef.current?.(building, level);
    }
  }, [isPhotorealisticCanvasActive, sceneId, siteTwin]);

  const handleToggleAutoWalk = useCallback(() => {
    setAutoWalk((prev) => {
      const next = !prev;
      if (next) {
        setWalkMode(true);
        showStudioToast("Guided district walkthrough started");
      } else {
        showStudioToast("Guided Walkthrough paused");
      }
      return next;
    });
  }, [showStudioToast]);

  const handleToggleRecording = useCallback(() => {
    setIsRecording((prev) => {
      const next = !prev;
      recordWalkthroughRef.current?.(next);
      return next;
    });
  }, []);

  // Expose clean React UI bridge for walkthrough benchmark automation (never exposes any secret token)
  useEffect(() => {
    const wAny = window as unknown as Record<string, unknown>;
    wAny.__ymirUI = {
      setSunHour,
      setWeatherOverride,
      setWeatherEnabled,
      setWalkMode,
      setAutoWalk,
      setHudVisible,
      setAudioEnabled,
      setSceneId,
      setDistrictRenderMode: (mode: DistrictRenderMode) => {
        void handleSelectDistrictRenderMode(mode);
      },
      getDistrictRenderMode: () => districtRenderMode,
      getPhotorealisticDiagnostics: () => ({ ...photoDiag }),
      inspectStationById: (id: string) => {
        const found = siteTwin?.inspectable_stations?.find((s) => s.id === id);
        if (found) void handleInspectStation(found);
      },
      enterGrandNave: () => handleEnterGrandNave(),
      setDriveMode: (on: boolean) => setDriveMode(Boolean(on)),
      setDriveCamView,
      setHeadlightsOn,
      clearInspectedStation: () => setInspectedStation(null),
    };
  }, [siteTwin, handleInspectStation, handleEnterGrandNave, handleSelectDistrictRenderMode, districtRenderMode, photoDiag]);

  const simClockLabel = useMemo(() => {
    if (sceneId === "real_earth") {
      const distLabel =
        siteTwin?.district_id === "sf_embarcadero"
          ? "SF Embarcadero"
          : siteTwin?.district_id === "london_southbank"
          ? "London Thames"
          : siteTwin?.district_id === "tokyo_shibuya"
          ? "Tokyo Shibuya"
          : siteTwin?.district_id === "lagos_victoria_island"
          ? "Lagos VI"
          : siteTwin?.district_id === "sydney_harbour"
          ? "Sydney Harbour"
          : siteTwin?.district_id === "saopaulo_paulista"
          ? "São Paulo"
          : "Real Earth";
      return `${distLabel} (${siteTwin?.lat.toFixed(4) ?? "37.7953"}°, ${siteTwin?.lon.toFixed(4) ?? "-122.3942"}°)`;
    }
    if (sceneId === "microgrid") return `Year ${(timeProgress * 5).toFixed(2)} / 5.00`;
    if (sceneId === "ev_lab") return `Year ${(timeProgress * 10).toFixed(1)} / 10.0`;
    if (sceneId === "euv_foundry") return `Wafer Exposure Scan ${Math.round(timeProgress * 100)}%`;
    if (sceneId === "device_qual") return `Month ${Math.round(timeProgress * 36)} / 36`;
    if (sceneId === "quantum_atoms") return `t = ${(timeProgress * 250).toFixed(1)} µs`;
    if (sceneId === "wind_tunnel") return `Flow & FDTD Pulse ${(timeProgress * 100).toFixed(0)} ms`;
    if (sceneId === "bio_health") return `t = ${(timeProgress * 12).toFixed(1)} hr`;
    return `LEO Orbit Phase ${(timeProgress * 360).toFixed(0)}°`;
  }, [sceneId, timeProgress, siteTwin?.lat, siteTwin?.lon, siteTwin?.district_id]);

  const activeWeatherLabel = useMemo(() => {
    if (weatherOverride !== "auto") {
      return weatherOverride.charAt(0).toUpperCase() + weatherOverride.slice(1);
    }
    if (sceneId === "real_earth" && siteTwin) {
      if ((siteTwin.precipitation_mm ?? 0) >= 0.4) return "Rain";
      if (siteTwin.ambient_temp_C <= 4) return "Snow";
      if (siteTwin.relative_humidity_pct >= 82 && siteTwin.ambient_temp_C <= 19) return "Fog";
      if (siteTwin.relative_humidity_pct >= 78) return "Rain";
      return "Clear";
    }
    if (!currentLoc || sceneId === "earth") return "Clear";
    if (currentLoc.ambient_temp_mean_C <= 10) return "Snow";
    if (currentLoc.relative_humidity_pct >= 76) return "Rain";
    if (currentLoc.dust_soiling_loss_pct >= 7 && currentLoc.relative_humidity_pct < 55) return "Dust";
    return "Breeze";
  }, [currentLoc, sceneId, siteTwin, weatherOverride]);

  const effectiveWeather = useMemo<"clear" | "rain" | "fog" | "dust" | "snow">(() => {
    if (!weatherEnabled) return "clear";
    if (weatherOverride !== "auto") return weatherOverride;
    if (sceneId === "real_earth" && siteTwin) {
      if ((siteTwin.precipitation_mm ?? 0) >= 0.4) return "rain";
      if (siteTwin.ambient_temp_C <= 4) return "snow";
      if (siteTwin.relative_humidity_pct >= 82 && siteTwin.ambient_temp_C <= 19) return "fog";
      if (siteTwin.relative_humidity_pct >= 78) return "rain";
      return "clear";
    }
    if (!currentLoc || sceneId === "earth") return "clear";
    if (currentLoc.ambient_temp_mean_C <= 10) return "snow";
    if (currentLoc.relative_humidity_pct >= 76) return "rain";
    if (currentLoc.dust_soiling_loss_pct >= 7 && currentLoc.relative_humidity_pct < 55) return "dust";
    return "clear";
  }, [weatherEnabled, weatherOverride, sceneId, siteTwin, currentLoc]);

  const sunClockText = useMemo(() => {
    const hh = Math.floor(sunHour) % 24;
    const mm = Math.round((sunHour - Math.floor(sunHour)) * 60) % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
  }, [sunHour]);

  const nearbyStation = useMemo(() => {
    if (!perfMetrics?.nearbyStationId || !siteTwin?.inspectable_stations) return null;
    return siteTwin.inspectable_stations.find((s) => s.id === perfMetrics.nearbyStationId) || null;
  }, [perfMetrics?.nearbyStationId, siteTwin?.inspectable_stations]);

  const nearbyBuilding = useMemo(() => {
    if (!perfMetrics?.nearbyBuildingId || !siteTwin?.buildings) return null;
    return siteTwin.buildings.find((b) => b.id === perfMetrics.nearbyBuildingId) || null;
  }, [perfMetrics?.nearbyBuildingId, siteTwin?.buildings]);

  const showEnergyWidgets = sceneId === "microgrid" && activeResult?.pack_id === "battery_electrochem";
  const showQuotePanel = leftTab === "quote" && quoteResult !== null;
  const energyBaseline = energyCamp?.baseline as Record<string, unknown> | undefined;
  const energyEcon = energyBaseline?.economics as PackRunResult | undefined;
  const energyMicro = energyBaseline?.microgrid as PackRunResult | undefined;
  const energyFixes = (energyCamp?.counterfactuals as Array<Record<string, unknown>> | undefined) || [];
  const deviceFixes = (deviceCamp?.counterfactuals as Array<Record<string, unknown>> | undefined) || [];

  const photoStatusBadge = useMemo(() => {
    if (districtRenderMode !== "photorealistic") {
      return { label: "OSM FALLBACK ACTIVE", cls: "badge-calibrated" };
    }
    switch (photoDiag.state) {
      case "live_tiles":
        return { label: "LIVE GOOGLE 3D TILES", cls: "badge-verified" };
      case "refining_tiles":
        return { label: "REFINING GOOGLE 3D TILES", cls: "badge-calibrated" };
      case "live_tiles_with_errors":
        return { label: "GOOGLE 3D TILES · LOAD ERRORS", cls: "badge-warn" };
      case "tiles_visible_no_attribution":
        return { label: "TILES VISIBLE · AWAITING ATTRIBUTION", cls: "badge-warn" };
      case "loading":
        return { label: "LOADING 3D TILES", cls: "badge-calibrated" };
      case "provider_error":
        return { label: "PROVIDER ERROR", cls: "badge-rejected" };
      default:
        return { label: "MISSING TOKEN · OSM FALLBACK", cls: "badge-warn" };
    }
  }, [districtRenderMode, photoDiag.state]);
  const photoHasAttributedTiles = photoDiag.state === "live_tiles" ||
    photoDiag.state === "refining_tiles" || photoDiag.state === "live_tiles_with_errors";

  return (
    <div className="app-shell">
      {isPhotorealisticCanvasActive && siteTwin ? (
        <Suspense
          fallback={
            <div className="viewport-layer cesium-loading-backdrop">
              <div className="font-mono" style={{ color: "var(--ymir-cyan)", fontSize: 12 }}>
                Loading CesiumJS Photorealistic 3D Tiles renderer...
              </div>
            </div>
          }
        >
          <PhotorealisticDistrictViewport
            key={`cesium-${photoRetryNonce}-${photoAssetId}`}
            siteTwin={siteTwin}
            token={activeIonToken}
            tokenSource={activeIonTokenSource === "none" ? "masked_input" : activeIonTokenSource}
            assetId={photoAssetId}
            sunHour={sunHour}
            sseQuality={photoQuality}
            walkMode={walkMode}
            onToggleWalkMode={handleToggleWalkMode}
            audioEnabled={audioEnabled}
            effectiveWeather={effectiveWeather}
            selectedStationId={inspectedStation?.id ?? null}
            onInspectStation={handleInspectStation}
            onDiagnosticsChange={setPhotoDiag}
            flyToStationRef={photoFlyToStationRef}
            flyToWaypointRef={photoFlyToWaypointRef}
            flyToPresetRef={photoFlyToPresetRef}
            resetViewRef={photoResetViewRef}
          />
        </Suspense>
      ) : (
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
          weatherOverride={weatherOverride}
          walkMode={walkMode}
          onToggleWalkMode={handleToggleWalkMode}
          autoWalk={autoWalk}
          onAutoWalkEnd={() => {
            setAutoWalk(false);
            showStudioToast("Guided district walkthrough complete");
          }}
          driveMode={driveMode}
          onToggleDriveMode={handleToggleDriveMode}
          driveCamView={driveCamView}
          headlightsOn={headlightsOn}
          onToggleDriveCam={() => setDriveCamView((v) => (v === "chase" ? "hood" : "chase"))}
          onToggleHeadlights={() => setHeadlightsOn((v) => !v)}
          audioEnabled={audioEnabled}
          selectedStationId={inspectedStation?.id ?? null}
          onInspectStation={handleInspectStation}
          onPerfUpdate={setPerfMetrics}
          jumpWaypointRef={jumpWaypointRef}
          recordWalkthroughRef={recordWalkthroughRef}
          customModelUrl={customModelUrl}
          exportGlbRef={exportGlbRef}
          onStudioToast={showStudioToast}
          siteTwin={siteTwin}
          onPickGlobeCoords={handlePickGlobeCoords}
          onInspectBuilding={handleInspectBuilding}
          onEnterNearbyBuilding={(b, level) => {
            setSelectedBuilding(b);
            handleEnterSelectedBuilding(b, level ?? "ground");
          }}
          enterBuildingRef={enterBuildingRef}
          onExitBuildingInterior={() => setEnteredBuilding(null)}
          gpuQualityMode={gpuQualityMode}
          tideOffsetM={tideOffsetM}
          onTriggerBuildingEquipment={(kind) => {
            const target = enteredBuilding || selectedBuilding;
            if (!target) return;
            if (kind === "elevator") {
              const nextLevel: BuildingInteriorLevel = enteredBuildingLevel === "ground" ? "sky" : "ground";
              handleEnterSelectedBuilding(target, nextLevel);
              return;
            }
            if (kind === "pv") void handleInspectBuildingMicrogrid(target);
            else if (kind === "fea") void handleInspectBuildingFea(target);
            else void handleInspectBuildingComfort(target);
          }}
        />
      )}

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

      {sceneId === "real_earth" && districtRenderMode === "photorealistic" ? (
        <div className="photo-station-dock" data-testid="photorealistic-station-dock">
          <div className="photo-dock-row">
            <span className={`badge ${photoStatusBadge.cls}`} data-testid="photorealistic-state-badge"
              title={photoDiag.detail}>
              {photoDiag.state === "live_tiles" && <CheckCircle2 size={10} />}
              {(photoDiag.state === "loading" || photoDiag.state === "refining_tiles") &&
                <Loader2 size={10} className="spin-icon" />}
              {(photoDiag.state === "missing_token" ||
                photoDiag.state === "provider_error" ||
                photoDiag.state === "live_tiles_with_errors" ||
                photoDiag.state === "tiles_visible_no_attribution") && <AlertTriangle size={10} />}
              {photoStatusBadge.label}
            </span>
            <span className="font-mono" style={{ fontSize: 10, color: "var(--ymir-cream-dim)" }}>
              {photoDiag.state === "live_tiles_with_errors"
                ? `${photoDiag.visibleContentTiles} visible tiles · ${photoDiag.failedTilesCount} load errors this session`
                : photoHasAttributedTiles
                ? `${photoDiag.visibleContentTiles} visible tiles · Google attribution shown`
                : `${siteTwin?.lat.toFixed(4) ?? "37.7953"}°, ${siteTwin?.lon.toFixed(4) ?? "-122.3942"}°`}
            </span>
            <div style={{ display: "inline-flex", flexWrap: "wrap", gap: 4, marginLeft: "auto" }}>
              {isPhotorealisticCanvasActive &&
                (photoDiag.state === "provider_error" || photoDiag.state === "live_tiles_with_errors") && (
                  <button
                    className="pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10 }}
                    onClick={() => setPhotoRetryNonce((n) => n + 1)}
                    title="Reload the photorealistic view with the current token"
                    data-testid="btn-photo-retry"
                  >
                    <RefreshCw size={10} /> Retry tiles
                  </button>
                )}
              {isPhotorealisticCanvasActive && (
                <>
                  <button
                    className="pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10 }}
                    onClick={() => {
                      setWalkMode(false);
                      photoFlyToPresetRef.current?.("skyline");
                    }}
                    title="Frame District Skyline"
                    data-testid="btn-photo-preset-skyline"
                  >
                    <MapPin size={10} color="#4fd1e0" /> Skyline
                  </button>
                  <button
                    className="pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10 }}
                    onClick={() => {
                      const firstWaypoint = siteTwin?.walk_route?.[0];
                      if (!walkMode && firstWaypoint && !firstWaypoint.id.endsWith("_interior")) {
                        setWalkMode(true);
                      } else {
                        photoFlyToPresetRef.current?.("street_plaza");
                      }
                    }}
                    title="Eye-level street plaza angle"
                    data-testid="btn-photo-preset-street"
                  >
                    Street Plaza
                  </button>
                  <button
                    className="pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10 }}
                    onClick={() => {
                      setWalkMode(false);
                      photoFlyToPresetRef.current?.("bay_bridge");
                    }}
                    title={
                      siteTwin?.district_id === "sf_embarcadero"
                        ? "Waterfront view toward the Bay Bridge suspension span"
                        : "Wide district aerial overview"
                    }
                    data-testid="btn-photo-preset-bay"
                  >
                    {siteTwin?.district_id === "sf_embarcadero" ? "Bay Bridge" : "Overview"}
                  </button>
                  <button
                    className="pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10 }}
                    onClick={() =>
                      setPhotoQuality((q) =>
                        q === "balanced" ? "sharp" : q === "sharp" ? "fast" : "balanced"
                      )
                    }
                    title="Cycle Google 3D Tiles detail sharpness (SSE 8 / Ultra SSE 4 / Fast SSE 16)"
                    data-testid="btn-photo-quality"
                  >
                    {photoQuality === "sharp"
                      ? "Ultra SSE 4"
                      : photoQuality === "fast"
                      ? "Fast SSE 16"
                      : "SSE 8"}
                  </button>
                  <button
                    className="pill-btn"
                    style={{ padding: "2px 7px", fontSize: 10 }}
                    onClick={() => setHudVisible((v) => !v)}
                    title={hudVisible ? "Collapse sidebars for Full View" : "Show Studio HUD"}
                  >
                    {hudVisible ? <EyeOff size={10} /> : <Eye size={10} />} {hudVisible ? "Full View" : "Show HUD"}
                  </button>
                </>
              )}
              <button
                className="pill-btn"
                style={{ padding: "2px 7px", fontSize: 10 }}
                onClick={() => void handleSelectDistrictRenderMode("osm_fallback")}
                title="Switch back to existing OSM + DEM + PBR Real District"
              >
                <Building2 size={10} color="#d48a28" /> OSM Fallback
              </button>
            </div>
          </div>

          {siteTwin?.inspectable_stations && siteTwin.inspectable_stations.length > 0 && (
            <div className="photo-dock-stations">
              <span className="font-mono" style={{ fontSize: 9.5, color: "var(--ymir-amber)", marginRight: 2 }}>
                STATIONS:
              </span>
              {siteTwin.inspectable_stations.map((st) => (
                <button
                  key={st.id}
                  className={`pill-btn ${inspectedStation?.id === st.id ? "primary" : ""}`}
                  style={{ padding: "2px 7px", fontSize: 10 }}
                  onClick={() => void handleInspectStation(st)}
                  title={`${st.name} (${st.pack_id})`}
                >
                  <Activity size={10} /> {st.short_label}
                </button>
              ))}
              {isPhotorealisticCanvasActive && (
                <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-cream-dim)", marginLeft: "auto" }}>
                  {walkMode && photoDiag.walkLimit && (
                    <span data-testid="photo-walk-limit">
                      {photoDiag.walkLimit === "visible_depth" ? "Visible surface ahead" : "Mapped building ahead"}
                      {" · "}
                    </span>
                  )}
                  {walkMode ? "WASD walk · F orbit · Shift boost" : "WASD/QE glide · F walk · Shift boost"}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="center-hint font-mono">
          {sceneId === "real_earth"
            ? driveMode
              ? `DRIVE EV (${perfMetrics?.vehicleTelemetry?.speedKmh ?? 0} km/h · ${perfMetrics?.vehicleTelemetry?.socPct ?? 82}% SoC) · WASD DRIVE · SPACE BRAKE · [V] EXIT`
              : perfMetrics?.interiorLabel
              ? `INSIDE · ${perfMetrics.interiorLabel.toUpperCase()} · WASD EXPLORE · [E] INSPECT STATION · ${sunClockText}`
              : autoWalk
              ? `WALKTHROUGH ${perfMetrics?.walkProgressPct ?? 0}% · 1.65m EYE LEVEL · ${activeWeatherLabel.toUpperCase()} · ${sunClockText}`
              : walkMode
              ? `EYE-LEVEL WALK (1.65m) · WASD MOVE · DRAG LOOK · [G] ENTER BLDG · [E] INSPECT · [V] DRIVE EV · [F] ORBIT`
              : `ORBIT VIEW · WASD FLY · [F] EYE-LEVEL WALK · [V] DRIVE EV · CLICK BUILDINGS OR STATIONS`
            : walkMode
            ? `WALK MODE (1.65m EYE LEVEL) · DRAG TO LOOK · WASD TO WALK · PRESS F TO EXIT`
            : `DRAG TO ORBIT · WASD TO FLY · F TO WALK · ${currentLoc ? `${currentLoc.name.toUpperCase()} (${currentLoc.ambient_temp_mean_C}°C · ${activeWeatherLabel.toUpperCase()})` : "EARTH"}`}
          {perfMetrics && perfMetrics.avgFps > 0 && (
            <span
              className="perf-pill"
              data-testid="perf-pill"
              title={`${perfMetrics.rendererName} · ${perfMetrics.drawCalls} draw calls · ${perfMetrics.triangles.toLocaleString()} tris${perfMetrics.cpuComputeSummary ? ` · ${perfMetrics.cpuComputeSummary}` : ""}`}
            >
              {perfMetrics.avgFps} FPS (P1 {perfMetrics.p1LowFps} · {perfMetrics.frameTimeMs}ms · {perfMetrics.drawCalls} DC · {Math.round(perfMetrics.triangles / 1000)}k tris{perfMetrics.cpuComputeSummary ? " · CPU-GI" : ""})
            </span>
          )}
        </div>
      )}

      {/* Honest Photorealistic State Banner (Missing Token / Loading / Provider Error / Awaiting Attribution) */}
      {sceneId === "real_earth" &&
        districtRenderMode === "photorealistic" &&
        !photoHasAttributedTiles && (
          <div className="cesium-status-overlay" data-testid="photorealistic-status-overlay">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 700 }}>
                <Satellite size={14} color={photoDiag.state === "provider_error" ? "#f87171" : "#4fd1e0"} />
                <span>
                  {photoDiag.state === "missing_token" && "Cesium ion Read-Only Token Required (Localhost)"}
                  {photoDiag.state === "loading" && "Streaming Google Photorealistic 3D Tiles..."}
                  {photoDiag.state === "provider_error" && "Photorealistic 3D Tiles Provider Error"}
                  {photoDiag.state === "tiles_visible_no_attribution" && "Visible Tiles Loaded · Verifying Google Attribution"}
                </span>
              </div>
              <span className={`badge ${photoStatusBadge.cls}`}>{photoStatusBadge.label}</span>
            </div>

            <div style={{ fontSize: 11.5, lineHeight: 1.45, color: "var(--ymir-cream-dim)", marginBottom: 8 }}>
              {photoDiag.detail}
            </div>

            {(photoDiag.state === "missing_token" || photoDiag.state === "provider_error") && (
              <>
                {isLocalEvaluationAllowed ? (
                  <div style={{ display: "flex", gap: 6, marginBottom: 7 }}>
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={maskedIonTokenInput}
                      onChange={(e) => setMaskedIonTokenInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") handleApplyMaskedIonToken();
                      }}
                      placeholder="Paste read-only Cesium ion token (in-memory only)"
                      aria-label="Masked Cesium ion token"
                      data-testid="cesium-ion-token-overlay-input"
                    />
                    <button
                      className="pill-btn primary"
                      style={{ padding: "5px 10px", fontSize: 11, whiteSpace: "nowrap" }}
                      onClick={handleApplyMaskedIonToken}
                    >
                      Load Token
                    </button>
                  </div>
                ) : (
                  <div className="font-mono" style={{ fontSize: 10.5, color: "var(--ymir-amber)", marginBottom: 8 }}>
                    Localhost-only guard active: token entry disabled on non-localhost host.
                  </div>
                )}

                <div className="font-mono" style={{ fontSize: 10, color: "var(--ymir-cream-dim)", marginBottom: 8 }}>
                  Ignored local config path: <strong style={{ color: "var(--ymir-cyan)" }}>{localCesiumStatus?.config_path || "config/cesium.local.json"}</strong>
                  {" · "}Never logged, committed, or included in <code className="font-mono">web/dist</code>.
                </div>
              </>
            )}

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <button
                className="pill-btn primary"
                style={{ fontSize: 11, padding: "5px 10px" }}
                onClick={() => void handleSelectDistrictRenderMode("osm_fallback")}
              >
                <Building2 size={12} /> Fallback to Existing OSM District
              </button>
              {isLocalEvaluationAllowed && (
                <button
                  className="pill-btn"
                  style={{ fontSize: 11, padding: "5px 10px" }}
                  onClick={() => void handleLoadIgnoredLocalConfigToken(true)}
                >
                  <RefreshCw size={11} /> Load Ignored Config File
                </button>
              )}
              {activeIonToken && (
                <button
                  className="pill-btn"
                  style={{ fontSize: 11, padding: "5px 10px" }}
                  onClick={handleClearIonToken}
                >
                  <X size={11} /> Clear Token
                </button>
              )}
            </div>
          </div>
        )}

      {/* Diegetic In-Scene Station Inspector & Nearby Prompt */}
      {sceneId === "real_earth" && inspectedStation && (
        <div className={`station-prompt ${isPhotorealisticCanvasActive ? "photo-mode" : ""}`}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 4 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: "var(--ymir-cyan)" }}>
              {inspectedStation.name}
            </div>
            <button className="pill-btn" style={{ padding: "2px 6px", fontSize: 10 }} onClick={() => setInspectedStation(null)}>
              <X size={11} />
            </button>
          </div>
          <div style={{ fontSize: 11, color: "var(--ymir-cream-dim)", marginBottom: 6 }}>
            {inspectedStation.description}
          </div>
          {activeResult && activeResult.pack_id === inspectedStation.pack_id && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 8 }}>
              {activeResult.claims.slice(0, 2).map((c) => (
                <div key={c.claim_id} className="font-mono" style={{ background: "rgba(0,0,0,0.4)", padding: "5px 7px", borderRadius: 7, fontSize: 10.5 }}>
                  <div style={{ color: "var(--ymir-amber)", fontSize: 9 }}>{c.claim_id}</div>
                  <div style={{ fontWeight: 700, color: "var(--ymir-cream)" }}>
                    {c.quantity.value} {c.quantity.unit}
                  </div>
                  <div style={{ color: "var(--ymir-cream-dim)", fontSize: 9.5 }}>{c.statement.slice(0, 42)}</div>
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 6 }}>
            <button
              className="pill-btn primary"
              style={{ flex: 1, justifyContent: "center", padding: "5px 8px", fontSize: 11 }}
              onClick={() => {
                setHudVisible(true);
                if (activeResult?.claims[0]) openClaimDetail(activeResult.claims[0]);
              }}
            >
              <Activity size={12} /> Open Full Solver Analytics &amp; Claim Ledger
            </button>
          </div>
        </div>
      )}

      {sceneId === "real_earth" && driveMode && !isPhotorealisticCanvasActive && (
        <div
          className="station-prompt"
          data-testid="ev-drive-hud"
          style={{ padding: "8px 12px", borderColor: "rgba(79, 209, 224, 0.72)", bottom: "144px" }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <div className="font-mono" style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11 }}>
              <span style={{ color: "var(--ymir-cyan)", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 4 }}>
                <Car size={13} /> {perfMetrics?.vehicleTelemetry?.speedKmh ?? 0} km/h
              </span>
              <span style={{ color: perfMetrics?.vehicleTelemetry?.regenActive ? "#34d399" : "var(--ymir-amber)" }}>
                {(perfMetrics?.vehicleTelemetry?.powerKw ?? 0) >= 0 ? "+" : ""}
                {perfMetrics?.vehicleTelemetry?.powerKw ?? 0} kW
                {perfMetrics?.vehicleTelemetry?.regenActive ? " REGEN" : ""}
              </span>
              <span>SoC {perfMetrics?.vehicleTelemetry?.socPct ?? 82}%</span>
              <span>Grade {perfMetrics?.vehicleTelemetry?.gradePct ?? 0}%</span>
              <span>Trip {perfMetrics?.vehicleTelemetry?.tripKm ?? 0} km</span>
            </div>
            <div style={{ display: "flex", gap: 5 }}>
              <button
                className="pill-btn primary"
                style={{ padding: "3px 8px", fontSize: 10 }}
                disabled={busy}
                onClick={() => void handleVerifyEvDrive()}
                data-testid="btn-verify-ev-trip"
              >
                <CheckCircle2 size={10} /> Verify EV (RK45)
              </button>
              <button
                className={`pill-btn ${driveCamView === "hood" ? "primary" : ""}`}
                style={{ padding: "3px 7px", fontSize: 10 }}
                onClick={() => setDriveCamView((v) => (v === "chase" ? "hood" : "chase"))}
                data-testid="btn-ev-cam-view"
                title="Cycle 3rd-Person Chase vs Hood Cockpit Camera (Shortcut: C)"
              >
                {driveCamView === "hood" ? "Hood [C]" : "Chase [C]"}
              </button>
              <button
                className={`pill-btn ${headlightsOn || sunHour < 6.5 || sunHour > 18.2 ? "primary" : ""}`}
                style={{ padding: "3px 7px", fontSize: 10 }}
                onClick={() => setHeadlightsOn((v) => !v)}
                data-testid="btn-ev-headlights"
                title="Toggle dynamic EV SpotLight headlights (Shortcut: L · Auto-on at dusk/night)"
              >
                <Sun size={10} /> Lights [L]
              </button>
              <button
                className="pill-btn"
                style={{ padding: "3px 8px", fontSize: 10 }}
                onClick={handleToggleDriveMode}
              >
                Exit [V]
              </button>
            </div>
          </div>
        </div>
      )}

      {sceneId === "real_earth" && !isPhotorealisticCanvasActive && enteredBuilding && !driveMode && (
        <div
          className="station-prompt"
          data-testid="interior-hud-bar"
          style={{ padding: "7px 12px", borderColor: "rgba(79, 209, 224, 0.72)", bottom: "144px" }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 11, flexWrap: "wrap" }}>
            <span className="font-mono" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <Layers size={12} color="#4fd1e0" />
              <strong>
                {enteredBuildingLevel === "ground"
                  ? "1F Ground Lobby"
                  : `Sky-Lobby (${enteredBuilding.height_m.toFixed(0)} m)`}
              </strong>
            </span>
            <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
              <button
                className="pill-btn primary"
                style={{ padding: "3px 8px", fontSize: 10 }}
                data-testid="btn-elevator-toggle"
                onClick={() => {
                  const nextLevel: BuildingInteriorLevel = enteredBuildingLevel === "ground" ? "sky" : "ground";
                  handleEnterSelectedBuilding(enteredBuilding, nextLevel);
                }}
                title="Ride express elevator between Street-Level 1F Ground Lobby and Top-Floor Sky-Lobby & MEP"
              >
                {enteredBuildingLevel === "ground" ? "Elevator -> Sky-Lobby" : "Elevator -> 1F Lobby"}
              </button>
              <button
                className="pill-btn"
                style={{ padding: "3px 8px", fontSize: 10 }}
                data-testid="btn-exit-building-hud"
                onClick={() => handleExitBuilding()}
              >
                Exit [Esc]
              </button>
            </div>
          </div>
        </div>
      )}

      {sceneId === "real_earth" && !isPhotorealisticCanvasActive && !inspectedStation && !enteredBuilding && nearbyStation && !driveMode && (
        <div className="station-prompt" data-testid="station-nearby-prompt" style={{ padding: "7px 12px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, fontSize: 11 }}>
            <span className="font-mono">
              Press <strong style={{ color: "var(--ymir-cyan)" }}>[E]</strong> to Inspect <strong>{nearbyStation.short_label}</strong>
            </span>
            <button
              className="pill-btn primary"
              style={{ padding: "3px 8px", fontSize: 10.5 }}
              onClick={() => handleInspectStation(nearbyStation)}
            >
              Inspect
            </button>
          </div>
        </div>
      )}

      {sceneId === "real_earth" && !isPhotorealisticCanvasActive && !inspectedStation && !enteredBuilding && !driveMode && nearbyBuilding && (
        <div
          className="station-prompt"
          data-testid="building-door-prompt"
          style={{
            padding: "7px 12px",
            borderColor: "rgba(212, 138, 40, 0.72)",
            bottom: nearbyStation ? "192px" : "144px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, fontSize: 11 }}>
            <span className="font-mono">
              Press <strong style={{ color: "var(--ymir-amber)" }}>[G]</strong> to Enter{" "}
              <strong>{nearbyBuilding.name || `OSM ${nearbyBuilding.archetype || "Building"}`}</strong> · 1F Lobby
            </span>
            <button
              className="pill-btn primary"
              style={{ padding: "3px 8px", fontSize: 10.5 }}
              data-testid="btn-door-enter-1f"
              onClick={() => {
                setSelectedBuilding(nearbyBuilding);
                handleEnterSelectedBuilding(nearbyBuilding, "ground");
              }}
            >
              Enter 1F [G]
            </button>
          </div>
        </div>
      )}

      {studioToast && <div className="studio-toast font-mono">{studioToast}</div>}

      {/* LEFT FLOATING LAB CONTROLS / QUOTE AUDITOR / MULTI-AGENT CREW / DISCOVERY */}
      <aside className={`hud-left ${!hudVisible ? "hud-collapsed" : ""}`}>
        <div className="panel-tabs">
          <button className={`tab-chip ${leftTab === "lab" ? "active" : ""}`} onClick={() => setLeftTab("lab")}>Lab</button>
          <button className={`tab-chip ${leftTab === "quote" ? "active" : ""}`} onClick={() => setLeftTab("quote")}>Quote</button>
          <button className={`tab-chip ${leftTab === "crew" ? "active" : ""}`} onClick={() => setLeftTab("crew")}>Crew</button>
          <button className={`tab-chip ${leftTab === "discover" ? "active" : ""}`} onClick={() => setLeftTab("discover")}>Discover</button>
          <button className={`tab-chip ${leftTab === "all" ? "active" : ""}`} onClick={() => setLeftTab("all")}>All Packs</button>
        </div>

        <div className="panel-scroll">
          {sceneId === "real_earth" && leftTab === "lab" ? (
            <div className="card" data-testid="district-environment">
              <div className="card-title">
                <span>District conditions</span>
                {siteTwin && <span className="badge badge-speculative">
                  {siteTwin.weather_live ? "Open-Meteo" : "Modeled"}
                </span>}
              </div>
              <strong>{siteTwin ? siteLabel : "Loading district…"}</strong>
              {siteTwin && (
                <div className="font-mono" style={{ fontSize: 11, color: "var(--ymir-cream-dim)", marginTop: 6 }}>
                  {siteTwin.ambient_temp_C} °C · {siteTwin.relative_humidity_pct}% RH · Wind {siteTwin.wind_speed_m_s} m/s
                </div>
              )}
            </div>
          ) : (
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

          )}

          {leftTab === "lab" && (
            <>
              <div className="card">
                <div className="card-title">
                  <span>{sceneId === "real_earth" ? "Real-World District Twin" : "Real Solver Parameters"}</span>
                </div>

                {sceneId === "real_earth" && (
                  <>
                    <div className="control-row">
                      <div className="control-label"><span>Search Any Earth District / GPS</span></div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <input
                          type="text"
                          value={earthSearch}
                          onChange={(e) => setEarthSearch(e.target.value)}
                          placeholder="Embarcadero, Tokyo, London, 37.7953, -122.3942..."
                          onKeyDown={(e) => { if (e.key === "Enter") handleLoadEarthPlace(); }}
                        />
                        <button className="pill-btn primary" style={{ padding: "5px 9px" }} disabled={busy} onClick={() => handleLoadEarthPlace()}>
                          <Search size={12} /> Go
                        </button>
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, marginTop: 5 }}>
                        <button
                          className={`pill-btn ${siteTwin?.district_id === "sf_embarcadero" ? "primary" : ""}`}
                          style={{ padding: "4px 5px", fontSize: 10, justifyContent: "center" }}
                          disabled={busy}
                          onClick={() => handleLoadEarthPlace("San Francisco — Embarcadero & Ferry Building")}
                          data-testid="btn-district-sf"
                        >
                          SF Embarcadero
                        </button>
                        <button
                          className={`pill-btn ${siteTwin?.district_id === "london_southbank" ? "primary" : ""}`}
                          style={{ padding: "4px 5px", fontSize: 10, justifyContent: "center" }}
                          disabled={busy}
                          onClick={() => handleLoadEarthPlace("London — South Bank & Thames Embankment")}
                          data-testid="btn-district-london"
                        >
                          London Thames
                        </button>
                        <button
                          className={`pill-btn ${siteTwin?.district_id === "tokyo_shibuya" ? "primary" : ""}`}
                          style={{ padding: "4px 5px", fontSize: 10, justifyContent: "center" }}
                          disabled={busy}
                          onClick={() => handleLoadEarthPlace("Tokyo — Shibuya Crossing & Station Valley")}
                          data-testid="btn-district-tokyo"
                        >
                          Tokyo Shibuya
                        </button>
                        <button
                          className={`pill-btn ${siteTwin?.district_id === "lagos_victoria_island" ? "primary" : ""}`}
                          style={{ padding: "4px 5px", fontSize: 10, justifyContent: "center" }}
                          disabled={busy}
                          onClick={() => handleLoadEarthPlace("Lagos — Victoria Island Coastal District")}
                          data-testid="btn-district-lagos"
                        >
                          Lagos VI
                        </button>
                        <button
                          className={`pill-btn ${siteTwin?.district_id === "sydney_harbour" ? "primary" : ""}`}
                          style={{ padding: "4px 5px", fontSize: 10, justifyContent: "center" }}
                          disabled={busy}
                          onClick={() => handleLoadEarthPlace("Sydney — Circular Quay & Harbourfront")}
                          data-testid="btn-district-sydney"
                        >
                          Sydney Harbour
                        </button>
                        <button
                          className={`pill-btn ${siteTwin?.district_id === "saopaulo_paulista" ? "primary" : ""}`}
                          style={{ padding: "4px 5px", fontSize: 10, justifyContent: "center" }}
                          disabled={busy}
                          onClick={() => handleLoadEarthPlace("São Paulo — Avenida Paulista Civic Ridge")}
                          data-testid="btn-district-saopaulo"
                        >
                          São Paulo
                        </button>
                      </div>
                    </div>

                    {/* Optional Localhost-Only Photorealistic 3D Tiles View (Cesium ion + Google Photorealistic 3D Tiles) */}
                    <div
                      style={{
                        background: "rgba(8, 14, 20, 0.58)",
                        border: "1px solid rgba(79, 209, 224, 0.28)",
                        borderRadius: 9,
                        padding: 8,
                        marginBottom: 8,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 6 }}>
                        <span className="font-mono" style={{ fontSize: 10, fontWeight: 700, color: "var(--ymir-cyan)", display: "inline-flex", alignItems: "center", gap: 4 }}>
                          <Satellite size={11} /> DISTRICT 3D VIEW
                        </span>
                        <span className={`badge ${photoStatusBadge.cls}`} style={{ fontSize: 8.5 }}>
                          {photoStatusBadge.label}
                        </span>
                      </div>

                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, marginBottom: 7 }}>
                        <button
                          className={`tab-chip ${districtRenderMode === "osm_fallback" ? "active" : ""}`}
                          style={{ border: "1px solid rgba(212, 138, 40, 0.28)", fontSize: 10.5, padding: "5px 6px" }}
                          onClick={() => void handleSelectDistrictRenderMode("osm_fallback")}
                          data-testid="btn-mode-osm"
                        >
                          OSM Fallback
                        </button>
                        <button
                          className={`tab-chip ${districtRenderMode === "photorealistic" ? "active" : ""}`}
                          style={{ border: "1px solid rgba(79, 209, 224, 0.35)", fontSize: 10.5, padding: "5px 6px" }}
                          onClick={() => void handleSelectDistrictRenderMode("photorealistic")}
                          data-testid="btn-mode-photorealistic"
                        >
                          Photorealistic
                        </button>
                      </div>

                      {isLocalEvaluationAllowed ? (
                        <>
                          <div className="control-label" style={{ fontSize: 10.5, marginBottom: 3 }}>
                            <span>Read-Only Cesium ion Token (Local)</span>
                            <span className="font-mono" style={{ fontSize: 9.5, color: activeIonToken ? "var(--ymir-green)" : "var(--ymir-cream-dim)" }}>
                              {activeIonTokenSource === "local_config_file"
                                ? "config/cesium.local.json"
                                : activeIonTokenSource === "env"
                                ? "local env"
                                : activeIonTokenSource === "masked_input"
                                ? "in-memory input"
                                : localCesiumStatus?.configured
                                ? "local config ready"
                                : "not set"}
                            </span>
                          </div>
                          <div style={{ display: "flex", gap: 4, marginBottom: 5 }}>
                            <input
                              type="password"
                              autoComplete="off"
                              spellCheck={false}
                              value={maskedIonTokenInput}
                              onChange={(e) => setMaskedIonTokenInput(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleApplyMaskedIonToken();
                              }}
                              placeholder="Masked ion token (never saved)"
                              aria-label="Read-only Cesium ion token"
                              data-testid="cesium-ion-token-input"
                            />
                            <button
                              className="pill-btn primary"
                              style={{ padding: "4px 8px", fontSize: 10.5 }}
                              onClick={handleApplyMaskedIonToken}
                              data-testid="btn-apply-ion-token"
                            >
                              Load
                            </button>
                            {(activeIonToken || maskedIonTokenInput) && (
                              <button
                                className="pill-btn"
                                style={{ padding: "4px 6px", fontSize: 10.5 }}
                                onClick={handleClearIonToken}
                                title="Clear in-memory token and return to OSM fallback"
                                data-testid="btn-clear-ion-token"
                              >
                                <X size={11} />
                              </button>
                            )}
                          </div>
                          <div style={{ display: "flex", gap: 4, marginBottom: 6 }}>
                            <button
                              className="pill-btn"
                              style={{ flex: 1, justifyContent: "center", padding: "3px 6px", fontSize: 10 }}
                              onClick={() => void handleLoadIgnoredLocalConfigToken(true)}
                              data-testid="btn-load-local-config"
                            >
                              <RefreshCw size={10} /> Check {localCesiumStatus?.config_path || "config/cesium.local.json"}
                            </button>
                          </div>
                        </>
                      ) : (
                        <div className="font-mono" style={{ fontSize: 10, color: "var(--ymir-amber)", marginBottom: 5 }}>
                          Localhost-only evaluation mode: Photorealistic token loading disabled on non-localhost origin.
                        </div>
                      )}

                      <div className="font-mono" style={{ fontSize: 9.5, lineHeight: 1.45, color: "var(--ymir-cream-dim)" }}>
                        <div>
                          Provider: Cesium ion (Asset {photoAssetId}) · Google Photorealistic 3D Tiles
                        </div>
                        {districtRenderMode === "photorealistic" && (
                          <>
                            <div>
                              Visible tiles: <strong>{photoDiag.visibleContentTiles}</strong> ({photoDiag.visibleTriangles.toLocaleString()} tris) · Loaded: {photoDiag.totalLoadedContentTiles}
                              {photoDiag.failedTilesCount > 0 ? ` · Failed: ${photoDiag.failedTilesCount}` : ""}
                            </div>
                            {photoDiag.viewpoint && (
                              <div data-testid="photo-camera-position">
                                Camera {photoDiag.viewpoint.latitude.toFixed(6)}°, {photoDiag.viewpoint.longitude.toFixed(6)}°
                                {" · "}{photoDiag.viewpoint.ellipsoidHeightM.toFixed(2)} m above WGS84 ellipsoid
                              </div>
                            )}
                            {photoDiag.walkDepthDetail && (
                              <div data-testid="photo-walk-depth">Last street depth check · {photoDiag.walkDepthDetail}</div>
                            )}
                            <div style={{ color: photoDiag.googleAttributionVisible ? "var(--ymir-green)" : "var(--ymir-amber)" }}>
                              Google attribution: {photoDiag.googleAttributionVisible ? "Confirmed visible on screen" : "Not yet confirmed"} ({photoDiag.attributionSummary})
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                    {siteTwin && (
                      <>
                        <div className="font-mono" style={{ fontSize: 10.5, lineHeight: 1.5, color: "var(--ymir-cream-dim)", background: "rgba(0,0,0,0.35)", padding: 8, borderRadius: 8, marginBottom: 8 }}>
                          <div style={{ color: "var(--ymir-cyan)", fontWeight: 700 }}>{siteLabel}</div>
                          <div>GPS: {siteTwin.lat}°, {siteTwin.lon}° · Elev {siteTwin.elevation_m} m</div>
                          <div data-testid="district-geometry-source" style={{ color: districtHasMappedGeometry ? "var(--ymir-cream)" : "var(--ymir-amber)" }}>
                            {districtGeometryLabel}
                            {districtHasMappedGeometry && (
                              <> · <strong>{siteTwin.building_count}</strong> building parts · <strong>{siteTwin.road_count}</strong> streets · <strong>{siteTwin.trees?.length ?? 0}</strong> trees</>
                            )}
                          </div>
                          {districtHasMappedGeometry && siteTwin.building_count > 0 && (
                            <div>Footprint-based PV estimate: <strong>{siteTwin.total_rooftop_pv_kwp} kWp</strong> ({siteTwin.total_rooftop_m2} m²)</div>
                          )}
                          <SiteSourceEvidence twin={siteTwin} />
                          {districtGeometry === "curated_osm" && siteTwin.district_id && (
                            <RoofStudio key={siteTwin.district_id} district={siteTwin.district_id}
                              buildings={siteTwin.buildings} selected={selectedBuilding} onRun={refreshClaims} />
                          )}
                          <MicrogridPlansPanel
                            key={`${siteTwin.lat}:${siteTwin.lon}`}
                            site={{
                              location_id: siteTwin.district_id || "district_microgrid",
                              location_name: siteLabel,
                              latitude: siteTwin.lat,
                              longitude: siteTwin.lon,
                              altitude_m: siteTwin.elevation_m,
                              ambient_temp_C: siteTwin.ambient_temp_C,
                              wind_speed_m_s: siteTwin.wind_speed_m_s,
                              pv_kwp: pvKwp,
                              battery_kwh: battKwh,
                              daily_load_kwh: dailyLoad,
                            }}
                            onRun={refreshClaims}
                          />
                          {boot?.meter_replay_enabled && <MeterReplayPanel />}
                          <SolarEvidencePanel />
                          {siteTwin.district_id === "sf_embarcadero" && (
                            <>
                              <ShorelineElevationPanel />
                              <CoastalTideReplayPanel onTideLevelChange={handleTideLevelChange} />
                            </>
                          )}
                          {perfMetrics?.audioSummary && (
                            <div style={{ color: "var(--ymir-amber)", marginTop: 2 }}>{perfMetrics.audioSummary}</div>
                          )}
                        </div>

                        {siteTwin.walk_route?.some((w) => w.id.endsWith("_interior")) && (
                          <div style={{ marginBottom: 8 }}>
                            <button
                              className="pill-btn primary"
                              style={{ width: "100%", justifyContent: "center", padding: "6px 8px", fontSize: 11 }}
                              onClick={() => handleEnterGrandNave()}
                              data-testid="btn-enter-ferry-nave"
                              title="Walk inside the enterable landmark interior for this district (OSM+PBR mode)"
                            >
                              <Footprints size={12} />{" "}
                              {siteTwin.district_id === "tokyo_shibuya"
                                ? "Enter Shibuya Concourse Pavilion"
                                : siteTwin.district_id === "lagos_victoria_island"
                                ? "Enter VI Microgrid Pavilion"
                                : siteTwin.district_id === "london_southbank"
                                ? "Enter Thames Science Pavilion"
                                : siteTwin.district_id === "sydney_harbour"
                                ? "Enter Circular Quay Pavilion"
                                : siteTwin.district_id === "saopaulo_paulista"
                                ? "Enter Paulista Engineering Pavilion"
                                : "Enter Ferry Building Grand Nave"}
                            </button>
                          </div>
                        )}

                        {selectedBuilding && (
                          <div
                            data-testid="building-inspector-card"
                            style={{
                              background: "rgba(12, 20, 26, 0.72)",
                              border: "1px solid rgba(212, 138, 40, 0.48)",
                              borderRadius: 9,
                              padding: 8,
                              marginBottom: 8,
                              fontSize: 10.5,
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 4 }}>
                              <strong style={{ color: "var(--ymir-amber)", fontSize: 11 }}>
                                {selectedBuilding.name || "Unnamed OSM Building"}
                              </strong>
                              <button
                                className="pill-btn"
                                style={{ padding: "1px 5px", fontSize: 9.5 }}
                                onClick={() => setSelectedBuilding(null)}
                                aria-label="Close building inspector"
                              >
                                <X size={10} />
                              </button>
                            </div>
                            <div className="font-mono" style={{ fontSize: 10, color: "var(--ymir-cream-dim)", lineHeight: 1.45, marginBottom: 6 }}>
                              <div>
                                Height: <strong>{selectedBuilding.height_m.toFixed(1)} m</strong> (~{Math.max(1, Math.round(selectedBuilding.height_m / 3.6))} fl) · Area: <strong>{Math.round(selectedBuilding.footprint_m2).toLocaleString()} m²</strong>
                              </div>
                              <div>Archetype: {selectedBuilding.archetype || "civic_midrise"} · Rooftop PV est.: <strong>{Math.max(5, Math.round(selectedBuilding.footprint_m2 * 0.35 * 0.21))} kWp</strong></div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                              <span className="font-mono" style={{ fontSize: 9.5, color: "var(--ymir-cream-dim)", whiteSpace: "nowrap" }}>
                                Structural Alloy:
                              </span>
                              <select
                                value={buildingMaterialId}
                                onChange={(e) =>
                                  setBuildingMaterialId(
                                    e.target.value as
                                      | "steel_304"
                                      | "al6061_frame"
                                      | "ti_6al4v"
                                      | "reinforced_concrete_c40"
                                      | "cfrp_t800"
                                      | "glulam_timber_gl28"
                                  )
                                }
                                style={{ flex: 1, padding: "2px 5px", fontSize: 10 }}
                                data-testid="select-building-material"
                                aria-label="Structural material alloy"
                              >
                                <option value="steel_304">AISI 304 Steel (193 GPa)</option>
                                <option value="al6061_frame">Al 6061-T6 Alloy (68.9 GPa)</option>
                                <option value="ti_6al4v">Ti-6Al-4V Grade 5 (113.8 GPa)</option>
                                <option value="reinforced_concrete_c40">C40 Reinforced Concrete (35 GPa)</option>
                                <option value="cfrp_t800">T800S Carbon Fiber CFRP (70 GPa)</option>
                                <option value="glulam_timber_gl28">GL28h Mass Timber (12.6 GPa)</option>
                              </select>
                            </div>
                            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 5 }}>
                              {enteredBuilding?.id === selectedBuilding.id ? (
                                <>
                                  <button
                                    className="pill-btn primary"
                                    style={{ flex: 1, justifyContent: "center", padding: "5px 7px", fontSize: 10 }}
                                    onClick={() =>
                                      handleEnterSelectedBuilding(
                                        selectedBuilding,
                                        enteredBuildingLevel === "ground" ? "sky" : "ground"
                                      )
                                    }
                                    data-testid="btn-elevator-sidebar"
                                  >
                                    <Layers size={10} /> {enteredBuildingLevel === "ground" ? "Elevator -> Sky-Lobby" : "Elevator -> 1F Lobby"}
                                  </button>
                                  <button
                                    className="pill-btn"
                                    style={{ justifyContent: "center", padding: "5px 7px", fontSize: 10 }}
                                    onClick={() => handleExitBuilding()}
                                    data-testid="btn-exit-building"
                                  >
                                    <Footprints size={10} /> Exit [Esc]
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    className="pill-btn primary"
                                    style={{ flex: 1, justifyContent: "center", padding: "5px 7px", fontSize: 10 }}
                                    onClick={() => handleEnterSelectedBuilding(selectedBuilding, "ground")}
                                    data-testid="btn-enter-ground-lobby"
                                  >
                                    <Footprints size={10} /> Enter 1F Lobby
                                  </button>
                                  <button
                                    className="pill-btn"
                                    style={{ flex: 1, justifyContent: "center", padding: "5px 7px", fontSize: 10 }}
                                    onClick={() => handleEnterSelectedBuilding(selectedBuilding, "sky")}
                                    data-testid="btn-enter-selected-building"
                                  >
                                    <Layers size={10} /> Sky-Lobby
                                  </button>
                                </>
                              )}
                              {siteTwin.district_id === "sf_embarcadero" &&
                                (selectedBuilding.archetype === "ferry_nave" || selectedBuilding.archetype === "ferry_tower") && (
                                  <button
                                    className="pill-btn"
                                    style={{ justifyContent: "center", padding: "5px 7px", fontSize: 10 }}
                                    onClick={() => handleEnterGrandNave()}
                                  >
                                    <Footprints size={10} /> Grand Nave
                                  </button>
                                )}
                            </div>
                            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 4 }}>
                              <button
                                className="pill-btn"
                                style={{ justifyContent: "center", padding: "4px 4px", fontSize: 9.5 }}
                                disabled={busy}
                                onClick={() => void handleInspectBuildingMicrogrid(selectedBuilding)}
                                data-testid="btn-sim-building-pv"
                              >
                                <Zap size={10} /> PV Microgrid
                              </button>
                              <button
                                className="pill-btn"
                                style={{ justifyContent: "center", padding: "4px 4px", fontSize: 9.5 }}
                                disabled={busy}
                                onClick={() => void handleInspectBuildingFea(selectedBuilding)}
                                data-testid="btn-sim-building-fea"
                              >
                                <Shield size={10} /> Structural FEA
                              </button>
                              <button
                                className="pill-btn"
                                style={{ justifyContent: "center", padding: "4px 4px", fontSize: 9.5 }}
                                disabled={busy}
                                onClick={() => void handleInspectBuildingComfort(selectedBuilding)}
                                data-testid="btn-sim-building-hvac"
                              >
                                <Wind size={10} /> HVAC / Comfort
                              </button>
                            </div>
                          </div>
                        )}

                        {siteTwin.walk_route && siteTwin.walk_route.length > 1 && (
                          <div style={{ marginBottom: 8 }}>
                            <div className="control-label" style={{ marginBottom: 4 }}>
                              <span>{siteTwin.district_id === "sf_embarcadero" ? "Ground-Level Route (260 m)" : "Local waypoints"}</span>
                              <button
                                className={`pill-btn ${autoWalk ? "primary" : ""}`}
                                style={{ padding: "2px 7px", fontSize: 10 }}
                                onClick={handleToggleAutoWalk}
                              >
                                {autoWalk ? <Pause size={10} /> : <Play size={10} />} {autoWalk ? "Stop Tour" : "Auto Walk"}
                              </button>
                            </div>
                            <div className="waypoint-grid">
                              {siteTwin.walk_route.map((wp, idx) => (
                                <button
                                  key={wp.id}
                                  className="waypoint-btn"
                                  onClick={() => {
                                    setAutoWalk(false);
                                    if (wp.id.endsWith("_interior")) {
                                      handleEnterGrandNave(idx);
                                    } else if (isPhotorealisticCanvasActive) {
                                      photoFlyToWaypointRef.current?.(idx);
                                    } else {
                                      setWalkMode(true);
                                      jumpWaypointRef.current?.(idx);
                                    }
                                  }}
                                  title={wp.note}
                                >
                                  {idx + 1}. {wp.label.split("·")[0].trim()}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {siteTwin.inspectable_stations && siteTwin.inspectable_stations.length > 0 && (
                          <div style={{ marginBottom: 8 }}>
                            <div className="control-label" style={{ marginBottom: 4 }}>
                              <span>Inspectable In-Scene Solver Objects</span>
                            </div>
                            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                              {siteTwin.inspectable_stations.map((st) => (
                                <button
                                  key={st.id}
                                  className="waypoint-btn"
                                  style={{
                                    borderColor: inspectedStation?.id === st.id ? "var(--ymir-cyan)" : undefined,
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                  }}
                                  onClick={() => handleInspectStation(st)}
                                >
                                  <span><strong>{st.short_label}</strong> · {st.pack_id}</span>
                                  <span className="badge badge-calibrated" style={{ fontSize: 9 }}>INSPECT</span>
                                </button>
                              ))}
                            </div>
                          </div>
                        )}

                        {siteTwin.approximations && siteTwin.approximations.length > 0 && (
                          <div style={{ marginBottom: 8 }}>
                            <button
                              className="pill-btn"
                              style={{ width: "100%", justifyContent: "space-between", padding: "5px 8px", fontSize: 10.5 }}
                              onClick={() => setShowApprox((v) => !v)}
                            >
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                                <Info size={11} color="#d48a28" /> Source Provenance &amp; Approximations ({siteTwin.approximations.length})
                              </span>
                              <span>{showApprox ? "Hide" : "Show"}</span>
                            </button>
                            {showApprox && (
                              <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 5, fontSize: 10.5, background: "rgba(0,0,0,0.42)", padding: 8, borderRadius: 8 }}>
                                {districtRenderMode === "photorealistic" && (
                                  <div style={{ paddingBottom: 5, borderBottom: "1px solid rgba(79,209,224,0.22)" }}>
                                    <div style={{ color: "var(--ymir-cyan)", fontWeight: 700 }}>Optional Photorealistic 3D Tiles Layer</div>
                                    <div style={{ color: "var(--ymir-amber)", fontSize: 10 }}>
                                      Source: Cesium ion (Asset {photoAssetId}) · Google Photorealistic 3D Tiles (localhost Community evaluation)
                                    </div>
                                    <div style={{ color: "var(--ymir-cream-dim)", fontSize: 10 }}>
                                      Approx: Photogrammetry mesh streams live only when a read-only local token loads visible tile content with Google attribution shown; solver station markers are geo-projected from Embarcadero coordinates onto the 3D surface while solver claims remain 100% computed by Ymir packs.
                                    </div>
                                  </div>
                                )}
                                {siteTwin.approximations.map((ap, i) => (
                                  <div key={i} style={{ paddingBottom: 5, borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                                    <div style={{ color: "var(--ymir-amber)", fontWeight: 700 }}>{ap.layer}</div>
                                    <div style={{ color: "var(--ymir-cyan)", fontSize: 10 }}>Source: {ap.source}</div>
                                    <div style={{ color: "var(--ymir-cream-dim)", fontSize: 10 }}>Approx: {ap.approximation}</div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}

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
                  disabled={busy || (sceneId === "real_earth" && !districtHasSolverStation)}
                  onClick={() => runCurrentScene()}
                >
                  <Activity size={14} /> {busy ? "Working..." : sceneId === "real_earth" && !districtHasSolverStation ? "No Site Solver Station" : "Run Real Solver & Commit Ledger"}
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
                <div className="card-title">
                  <span><Layers size={12} /> Multi-Scale Coupled World DAGs</span>
                </div>
                <select value={selectedChain} onChange={(e) => setSelectedChain(e.target.value)} style={{ marginBottom: 8 }}>
                  {(coupledChains.length
                    ? coupledChains
                    : [{ chain_id: "atomic_to_grid_economics", name: "Quantum -> Battery -> Microgrid -> Economics & City Grid" }]
                  ).map((c) => (
                    <option key={c.chain_id} value={c.chain_id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <button className="pill-btn primary" style={{ width: "100%", justifyContent: "center" }} disabled={busy} onClick={handleRunCoupledChain}>
                  Execute Coupled Multi-Physics DAG
                </button>
                {coupledResult && (
                  <div style={{ marginTop: 8, display: "flex", flexDirection: "column", gap: 5 }}>
                    {coupledResult.steps.map((st, idx) => (
                      <div key={idx} style={{ padding: "5px 7px", background: "rgba(255,255,255,0.03)", borderRadius: 6, fontSize: 10.5 }}>
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <strong style={{ color: "var(--ymir-cyan)" }}>{st.pack_id}</strong>
                          <span className="badge badge-verified">{st.claims_count} claims</span>
                        </div>
                        <div style={{ color: "var(--ymir-cream-dim)", marginTop: 2 }}>{st.summary}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="card">
                <div className="card-title">
                  <span><Radio size={12} /> Live HIL / IoT Telemetry Stream</span>
                </div>
                <div style={{ display: "flex", gap: 6 }}>
                  <button className="pill-btn" style={{ flex: 1, justifyContent: "center", fontSize: 11 }} disabled={busy} onClick={handleIotPulse}>
                    Stream HIL Sensor Pulse
                  </button>
                  <button className="pill-btn primary" style={{ flex: 1, justifyContent: "center", fontSize: 11 }} disabled={busy || !iotStatus} onClick={handleIotCalibrate}>
                    Calibrate Gap
                  </button>
                </div>
                {iotStatus && (
                  <div className="font-mono" style={{ marginTop: 8, fontSize: 10.5, color: "var(--ymir-cyan)" }}>
                    Site: {iotStatus.site_id} · Points: {iotStatus.points_count} · Mean Drift: {iotStatus.mean_drift_pct}% · Anomalies: {iotStatus.anomalies_count}
                  </div>
                )}
              </div>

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
              <div className="card-title">Universal 23-Pack Kernel Runner</div>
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
                <span className="badge badge-warn" data-testid="run-calibration">
                  {activeResult.calibration_status === "NOT_YET_CALIBRATED" ? "Field calibration pending" :
                    activeResult.calibration_status === "CALIBRATED" ? "Historical calibration label" : "Hypothesis only"}
                </span>
                <span className="badge badge-speculative">{activeResult.fidelity_rung}</span>
              </div>

              <div className="kpi-grid">
                {activeResult.claims.slice(0, 6).map((c) => (
                  <button key={c.claim_id} className="kpi-tile" onClick={() => openClaimDetail(c)}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="font-mono" style={{ fontSize: 9, color: "var(--ymir-amber)" }}>{c.claim_id}</span>
                      <span className={`badge badge-${c.trust.toLowerCase()}`}>{c.trust === "VERIFIED" ? "Checked" : c.trust}</span>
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

              {Array.isArray(activeResult.series.heatmap_grid) && (
                <FieldHeatmap2D
                  title={String(activeResult.series.heatmap_title || "2D Physical Field")}
                  grid={activeResult.series.heatmap_grid as number[][]}
                  unit={String(activeResult.series.heatmap_unit || "")}
                />
              )}

              {activeResult.pack_id === "cfd_navier_stokes_2d" && Array.isArray(activeResult.series.y_norm) && (
                <MiniLineChart
                  title="Cavity Centerline u(y) Profile"
                  xData={activeResult.series.y_norm as number[]}
                  series={[{ label: "u/U_lid", values: activeResult.series.u_centerline_norm as number[], color: "#4fd1e0" }]}
                  xLabel="y/L"
                  yUnit="u/U"
                />
              )}

              {activeResult.pack_id === "structural_fea_2d" && Array.isArray(activeResult.series.x_profile_m) && (
                <MiniLineChart
                  title="2D Q4 FEM Cantilever Deflection Profile"
                  xData={activeResult.series.x_profile_m as number[]}
                  series={[{ label: "Deflection (mm)", values: activeResult.series.deflection_profile_mm as number[], color: "#d48a28" }]}
                  xLabel="m"
                  yUnit="mm"
                />
              )}

              {activeResult.pack_id === "molecular_quantum_chem" && Array.isArray(activeResult.series.r_scan_bohr) && (
                <MiniLineChart
                  title="STO-3G RHF Potential Energy Surface E(R)"
                  xData={activeResult.series.r_scan_bohr as number[]}
                  series={[{ label: "E_tot (Ha)", values: activeResult.series.pes_Ha as number[], color: "#c084fc" }]}
                  xLabel="bohr"
                  yUnit="Ha"
                />
              )}

              {activeResult.pack_id === "human_physiology_cardio" && Array.isArray(activeResult.series.wk_time_s) && (
                <MiniLineChart
                  title="Windkessel Arterial Blood Pressure Waveform"
                  xData={activeResult.series.wk_time_s as number[]}
                  series={[{ label: "BP (mmHg)", values: activeResult.series.wk_pressure_mmHg as number[], color: "#f87171" }]}
                  xLabel="s"
                  yUnit="mmHg"
                />
              )}

              {activeResult.pack_id === "psychology_cognitive_dynamics" && Array.isArray(activeResult.series.rw_trials) && (
                <MiniLineChart
                  title="Rescorla-Wagner Associative Learning Curve"
                  xData={activeResult.series.rw_trials as number[]}
                  series={[{ label: "Mastery %", values: activeResult.series.rw_mastery_pct as number[], color: "#34d399" }]}
                  xLabel="trial"
                  yUnit="%"
                />
              )}

              {activeResult.pack_id === "urban_grid_supply_chain" && Array.isArray(activeResult.series.bus_indices) && (
                <MiniLineChart
                  title="6-Bus City DC-OPF Generation vs Demand"
                  xData={activeResult.series.bus_indices as number[]}
                  series={[
                    { label: "Gen MW", values: activeResult.series.bus_gen_MW as number[], color: "#34d399" },
                    { label: "Load MW", values: activeResult.series.bus_load_MW as number[], color: "#d48a28" },
                  ]}
                  xLabel="bus"
                  yUnit="MW"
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
          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <button
              className={`pill-btn ${walkMode ? "primary" : ""}`}
              style={{ padding: "4px 7px", fontSize: 10.5 }}
              onClick={handleToggleWalkMode}
              disabled={sceneId === "earth"}
              title={
                isPhotorealisticCanvasActive
                  ? "Sample live 3D Tiles surface & walk at street level (Shortcut: F)"
                  : "Eye-Level Walk Mode (1.65m · Shortcut: F)"
              }
            >
              <Footprints size={12} /> {walkMode ? "Walk (F)" : "Orbit (F)"}
            </button>
            {sceneId === "real_earth" && (
              <>
                <button
                  className={`pill-btn ${driveMode ? "primary" : ""}`}
                  style={{ padding: "4px 7px", fontSize: 10.5 }}
                  onClick={handleToggleDriveMode}
                  title="Drive physics-coupled Fastback EV around the district (Shortcut: V)"
                  data-testid="btn-drive-ev"
                >
                  <Car size={12} /> {driveMode ? "Exit EV (V)" : "Drive EV (V)"}
                </button>
                <button
                  className={`pill-btn ${districtRenderMode === "photorealistic" ? "primary" : ""}`}
                  style={{ padding: "4px 7px", fontSize: 10.5 }}
                  onClick={() =>
                    void handleSelectDistrictRenderMode(
                      districtRenderMode === "photorealistic" ? "osm_fallback" : "photorealistic"
                    )
                  }
                  title="Toggle optional local Cesium ion Google Photorealistic 3D Tiles view vs OSM Fallback"
                  data-testid="studio-photorealistic-toggle"
                >
                  <Satellite size={11} /> {districtRenderMode === "photorealistic" ? "3D Tiles" : !siteTwin || districtHasMappedGeometry ? "OSM 3D" : districtGeometryLabel}
                </button>
                <button
                  className={`pill-btn ${autoWalk ? "primary" : ""}`}
                  style={{ padding: "4px 7px", fontSize: 10.5 }}
                  onClick={handleToggleAutoWalk}
                  disabled={isPhotorealisticCanvasActive || (siteTwin?.walk_route?.length ?? 0) < 2}
                  title={
                    isPhotorealisticCanvasActive
                      ? "Switch to OSM Fallback for guided ground-level spline tour"
                      : "Guided Ground-Level District Walkthrough"
                  }
                >
                  {autoWalk ? <Pause size={11} /> : <Play size={11} />} {autoWalk ? "Stop Tour" : "Tour"}
                </button>
                <button
                  className={`pill-btn ${audioEnabled ? "primary" : ""}`}
                  style={{ padding: "4px 7px", fontSize: 10.5 }}
                  onClick={() => {
                    const next = !audioEnabled;
                    setAudioEnabled(next);
                    showStudioToast(next ? "3D Spatial HRTF Soundscape ON (Bay/Wind, Traffic, Weather, BESS 120Hz)" : "Spatial Audio muted");
                  }}
                  title={perfMetrics?.audioSummary || "Toggle 3D Spatial HRTF WebAudio Soundscape"}
                >
                  {audioEnabled ? <Volume2 size={12} /> : <VolumeX size={12} />} {audioEnabled ? "3D Sound" : "Sound Off"}
                </button>
                <button
                  className={`pill-btn ${
                    gpuQualityMode === "fast_igpu" || (gpuQualityMode === "auto" && perfMetrics?.cpuComputeSummary?.includes("iGPU Fast"))
                      ? "primary"
                      : ""
                  }`}
                  style={{ padding: "4px 7px", fontSize: 10.5 }}
                  data-testid="btn-gpu-mode"
                  onClick={() => {
                    const next =
                      gpuQualityMode === "auto"
                        ? "full_pbr"
                        : gpuQualityMode === "full_pbr"
                        ? "fast_igpu"
                        : "auto";
                    setGpuQualityMode(next);
                    showStudioToast(
                      next === "full_pbr"
                        ? "Shader Mode: Full PBR (Normal + Roughness maps on)"
                        : next === "fast_igpu"
                        ? "Shader Mode: CPU-Fast iGPU (Albedo-baked relief + CPU-GI)"
                        : "Shader Mode: Adaptive Auto (iGPU-aware CPU-Fast)"
                    );
                  }}
                  title="Adaptive CPU-First iGPU Fast-Path vs Full Runtime Normal/Roughness Maps"
                >
                  <Cpu size={11} />{" "}
                  {gpuQualityMode === "full_pbr"
                    ? "Full PBR"
                    : gpuQualityMode === "fast_igpu" || perfMetrics?.cpuComputeSummary?.includes("iGPU Fast")
                    ? "CPU-Fast"
                    : "Auto PBR"}
                </button>
              </>
            )}
            <div style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              <CloudRain size={12} color={weatherEnabled ? "#4fd1e0" : "#888"} />
              <select
                value={weatherEnabled ? weatherOverride : "off"}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "off") {
                    setWeatherEnabled(false);
                  } else {
                    setWeatherEnabled(true);
                    setWeatherOverride(v as WeatherOverride);
                  }
                }}
                style={{ width: 96, padding: "3px 5px", fontSize: 10.5 }}
                aria-label="Weather mode"
              >
                <option value="auto">Auto ({activeWeatherLabel})</option>
                <option value="clear">Clear Sky</option>
                <option value="rain">Rain (Wet)</option>
                <option value="fog">Coastal Fog</option>
                <option value="dust">Dust / Haze</option>
                <option value="snow">Snow</option>
                <option value="off">Weather Off</option>
              </select>
            </div>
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
                style={{ width: 76 }}
                aria-label="Sun hour"
              />
              <button className="pill-btn" style={{ padding: "2px 5px", fontSize: 9.5 }} onClick={() => setSunHour(13.5)} title="Midday">Day</button>
              <button className="pill-btn" style={{ padding: "2px 5px", fontSize: 9.5 }} onClick={() => setSunHour(18.0)} title="Golden Hour">Dusk</button>
              <button className="pill-btn" style={{ padding: "2px 5px", fontSize: 9.5 }} onClick={() => setSunHour(22.0)} title="Night Skyline">Night</button>
              <button
                data-testid="btn-live-sun"
                className="pill-btn"
                style={{ padding: "2px 5px", fontSize: 9.5 }}
                onClick={() => setSunHour(computeLocalSolarHour(siteTwin?.lon ?? -122.3942))}
                title="Live Real-World Local Solar Time (Longitude UTC Ephemeris)"
              >
                Live
              </button>
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
            <button
              className={`pill-btn ${isRecording ? "primary" : ""}`}
              style={{ padding: "4px 7px", fontSize: 10.5, borderColor: isRecording ? "#f87171" : undefined }}
              onClick={handleToggleRecording}
              title="Record continuous walkthrough video (.webm)"
            >
              <Video size={12} color={isRecording ? "#160c05" : "#f87171"} /> {isRecording ? "Stop Rec" : "Rec WebM"}
            </button>
            <label className="pill-btn" style={{ padding: "4px 7px", fontSize: 10.5 }} title="Drop in custom 3D CAD/glTF model (.glb / .gltf)">
              <Upload size={11} /> {customModelName ? customModelName.slice(0, 12) : "Import .GLB"}
              <input type="file" accept=".glb,.gltf" style={{ display: "none" }} onChange={handleImportGlb} />
            </label>
            {customModelUrl && (
              <button className="pill-btn" style={{ padding: "4px 6px", fontSize: 10.5 }} onClick={handleClearCustomModel} title="Remove custom 3D model">
                <X size={11} />
              </button>
            )}
            <button
              className="pill-btn"
              style={{ padding: "4px 7px", fontSize: 10.5, borderColor: "rgba(212,138,40,0.55)" }}
              onClick={() => exportGlbRef.current?.()}
              title="Export active 3D scene as .glb for Unreal Engine 5 / Blender / Omniverse"
            >
              <Box size={11} color="#d48a28" /> UE5 .GLB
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

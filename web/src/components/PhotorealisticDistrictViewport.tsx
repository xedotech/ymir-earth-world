import React, { useEffect, useMemo, useRef } from "react";
import * as Cesium from "cesium";
import * as THREE from "three";
import "cesium/Build/Cesium/Widgets/widgets.css";
import type {
  InspectableStation,
  PhotorealisticDiagnostics,
  PhotorealisticPreset,
  PhotorealisticQuality,
  RealEarthSiteTwin,
} from "../types";
export type { PhotorealisticPreset, PhotorealisticQuality };
import { DistrictSoundscape } from "./spatialAudio";
import {
  clipStreetStepAtDepth,
  streetBarriers,
  streetBarriersNearby,
  streetDestination,
  streetDisplacement,
  type StreetPoint,
} from "./streetNavigation";
import {
  createStationPinSvgDataUrl,
  DEFAULT_GOOGLE_3D_TILES_ASSET_ID,
  derivePhotorealisticTileState,
  estimateEllipsoidalGroundM,
  inspectCreditContainerForGoogleAttribution,
  localMetersToLatLon,
  sanitizeTokenMessage,
  summarizeTileLoadFailure,
} from "./photorealisticHelpers";

// Ensure Cesium loads its copied static Workers/Assets/ThirdParty/Widgets from /cesium
// and NEVER silently uses a bundled Cesium default access token.
if (typeof window !== "undefined") {
  (window as unknown as { CESIUM_BASE_URL?: string }).CESIUM_BASE_URL = "/cesium";
}
Cesium.Ion.defaultAccessToken = "";

// Match the district walk camera's eye height.
const WALK_EYE_HEIGHT_M = 1.65;
// Reserve space in front of mapped outlines for the camera frustum and mesh alignment.
const WALK_EXTERIOR_CLEARANCE_M = 2;
// Streaming and camera settings. The depth check is a local navigation aid.
const WALK_DEPTH_LOOKAHEAD_M = 12;
const WALK_DEPTH_SEARCH_RADIUS_M = 18;
const WALK_DEPTH_SAMPLE_INTERVAL_MS = 250;
const WALK_DEPTH_MAX_AGE_MS = 850;
// Misses near roofs and other discontinuities should leave the walking camera in place vertically.
const MAX_WALK_SURFACE_CORRECTION_M = 2;

interface PhotorealisticDistrictViewportProps {
  siteTwin: RealEarthSiteTwin;
  token: string;
  tokenSource: "masked_input" | "local_config_file" | "env";
  assetId?: number;
  sunHour: number;
  sseQuality?: PhotorealisticQuality;
  walkMode?: boolean;
  onToggleWalkMode?: () => void;
  audioEnabled?: boolean;
  effectiveWeather?: "clear" | "rain" | "fog" | "dust" | "snow";
  selectedStationId: string | null;
  onInspectStation: (station: InspectableStation) => void;
  onDiagnosticsChange: (diag: PhotorealisticDiagnostics) => void;
  flyToStationRef: React.MutableRefObject<((station: InspectableStation) => void) | null>;
  flyToWaypointRef: React.MutableRefObject<((idx: number) => void) | null>;
  flyToPresetRef?: React.MutableRefObject<((preset: PhotorealisticPreset) => void) | null>;
  resetViewRef: React.MutableRefObject<(() => void) | null>;
}

function sseForQuality(quality?: PhotorealisticQuality): number {
  if (quality === "sharp") return 4;
  if (quality === "fast") return 16;
  return 8;
}

interface ContentPayloadStats {
  hasRenderable: boolean;
  triangles: number;
}

function inspectContentPayload(content: Cesium.Cesium3DTileContent | undefined): ContentPayloadStats {
  if (!content) return { hasRenderable: false, triangles: 0 };
  let triangles = Number(content.trianglesLength || 0);
  let hasRenderable =
    triangles > 0 ||
    Number(content.pointsLength || 0) > 0 ||
    Number(content.geometryByteLength || 0) > 0 ||
    Number(content.texturesByteLength || 0) > 0;

  if (Array.isArray(content.innerContents) && content.innerContents.length > 0) {
    for (const inner of content.innerContents) {
      const childStats = inspectContentPayload(inner as Cesium.Cesium3DTileContent | undefined);
      if (childStats.hasRenderable) hasRenderable = true;
      triangles += childStats.triangles;
    }
  }
  return { hasRenderable, triangles };
}

function computeJulianDateForSunHour(sunHour: number, lonDeg: number): Cesium.JulianDate {
  // Approximate local solar offset from longitude (SF Embarcadero ~ -122.39° -> UTC-8)
  const utcOffsetHours = Math.round(lonDeg / 15);
  const utcHourRaw = sunHour - utcOffsetHours;
  const wholeHours = Math.floor(((utcHourRaw % 24) + 24) % 24);
  const minutes = Math.round((utcHourRaw - Math.floor(utcHourRaw)) * 60) % 60;
  // Clear June solstice solar angle for crisp building modeling
  const date = new Date(Date.UTC(2026, 5, 21, wholeHours, minutes, 0));
  return Cesium.JulianDate.fromDate(date);
}

export const PhotorealisticDistrictViewport: React.FC<PhotorealisticDistrictViewportProps> = ({
  siteTwin,
  token,
  tokenSource,
  assetId = DEFAULT_GOOGLE_3D_TILES_ASSET_ID,
  sunHour,
  sseQuality = "balanced",
  walkMode = false,
  onToggleWalkMode,
  audioEnabled = false,
  effectiveWeather = "clear",
  selectedStationId,
  onInspectStation,
  onDiagnosticsChange,
  flyToStationRef,
  flyToWaypointRef,
  flyToPresetRef,
  resetViewRef,
}) => {
  const viewerContainerRef = useRef<HTMLDivElement>(null);
  const creditContainerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const tilesetRef = useRef<Cesium.Cesium3DTileset | null>(null);
  const soundscapeRef = useRef<DistrictSoundscape | null>(null);
  const stationEntitiesRef = useRef<
    Map<
      string,
      {
        station: InspectableStation;
        entity: Cesium.Entity;
        lat: number;
        lon: number;
        surfaceHeight: number;
      }
    >
  >(new Map());

  const walkBarriers = useMemo(
    () => streetBarriers(siteTwin.geometry_source, siteTwin.buildings, WALK_EYE_HEIGHT_M),
    [siteTwin.geometry_source, siteTwin.buildings],
  );
  const callbacksRef = useRef({
    onInspectStation,
    onDiagnosticsChange,
    onToggleWalkMode,
    selectedStationId,
    sunHour,
    sseQuality,
    walkMode,
    walkBarriers,
    audioEnabled,
    effectiveWeather,
  });
  callbacksRef.current = {
    onInspectStation,
    onDiagnosticsChange,
    onToggleWalkMode,
    selectedStationId,
    sunHour,
    sseQuality,
    walkMode,
    walkBarriers,
    audioEnabled,
    effectiveWeather,
  };

  const siteKey = `${siteTwin.district_id ?? "gps"}:${siteTwin.lat.toFixed(5)}:${siteTwin.lon.toFixed(5)}:${siteTwin.inspectable_stations?.length ?? 0}`;

  useEffect(() => {
    const viewportEl = viewerContainerRef.current;
    const creditEl = creditContainerRef.current;
    if (!viewportEl || !creditEl) return;

    const cleanToken = token.trim();
    if (!cleanToken) {
      callbacksRef.current.onDiagnosticsChange({
        state: "missing_token",
        detail: "No Cesium ion token supplied.",
        visibleContentTiles: 0,
        visibleTriangles: 0,
        totalLoadedContentTiles: 0,
        failedTilesCount: 0,
        googleAttributionVisible: false,
        attributionSummary: "Not loaded",
        tokenSource: "none",
        assetId,
        lastUpdatedUtc: new Date().toISOString(),
      });
      return;
    }

    let disposed = false;
    let viewer: Cesium.Viewer | null = null;
    let handler: Cesium.ScreenSpaceEventHandler | null = null;
    let tileset: Cesium.Cesium3DTileset | null = null;
    let timeoutId: number | null = null;
    let diagnosticsTimer: number | null = null;
    let removePreUpdate: (() => void) | undefined;
    let removePreRender: (() => void) | undefined;
    let removePostRender: (() => void) | undefined;
    let removeRenderError: (() => void) | undefined;
    let detachKeyboard: (() => void) | undefined;

    // Reset Cesium credit container cleanly before Viewer mounts into it.
    creditEl.innerHTML = "";
    Cesium.Ion.defaultAccessToken = "";

    const districtId = siteTwin.district_id ?? "";
    const isSF = districtId === "sf_embarcadero";
    const isLondon = districtId === "london_southbank";
    const isTokyo = districtId === "tokyo_shibuya";
    const isLagos = districtId === "lagos_victoria_island";
    const isSydney = districtId === "sydney_harbour";
    const isSaoPaulo = districtId === "saopaulo_paulista";
    // Approximate WGS84 EGM96 ellipsoidal ground baselines globally across all continents.
    const initialEllipsoidalGround = estimateEllipsoidalGroundM(
      siteTwin.lat,
      siteTwin.lon,
      siteTwin.elevation_m,
      siteTwin.district_id
    );
    let resolvedEllipsoidalGround = initialEllipsoidalGround;

    const soundscape = new DistrictSoundscape();
    soundscape.setEnabled(Boolean(callbacksRef.current.audioEnabled));
    soundscapeRef.current = soundscape;

    const originEcef = Cesium.Cartesian3.fromDegrees(siteTwin.lon, siteTwin.lat, initialEllipsoidalGround);
    const enuMat = Cesium.Transforms.eastNorthUpToFixedFrame(originEcef);
    const enuEast = Cesium.Matrix4.getColumn(enuMat, 0, new Cesium.Cartesian4());
    const enuNorth = Cesium.Matrix4.getColumn(enuMat, 1, new Cesium.Cartesian4());
    const enuUp = Cesium.Matrix4.getColumn(enuMat, 2, new Cesium.Cartesian4());
    const eastVec = new Cesium.Cartesian3(enuEast.x, enuEast.y, enuEast.z);
    const northVec = new Cesium.Cartesian3(enuNorth.x, enuNorth.y, enuNorth.z);
    const upVec = new Cesium.Cartesian3(enuUp.x, enuUp.y, enuUp.z);
    const mPerDegLat = 111_320.0;
    const mPerDegLon = 111_320.0 * Math.max(0.15, Math.cos((siteTwin.lat * Math.PI) / 180));
    const stationZero = siteTwin.inspectable_stations?.[0];
    const audioBessPos = new THREE.Vector3(
      stationZero?.pos_m[0] ?? 20,
      2.0,
      stationZero?.pos_m[1] ?? 10
    );
    const audioBayPos = new THREE.Vector3(isSF ? 165 : 140, 0.0, isSF ? -20 : 80);
    const audioClockPos = new THREE.Vector3(isSF ? 52 : 0, isSF ? 45 : 28, isSF ? -15 : 0);
    const audioTramPos = new THREE.Vector3(0, 1.5, 0);
    const audioTrafficPos = new THREE.Vector3(10, 1.0, 10);
    const audioCamPos = new THREE.Vector3(0, 18, 0);
    const audioCamFwd = new THREE.Vector3(0, 0, -1);
    const audioCamUp = new THREE.Vector3(0, 1, 0);
    const startAudioPerfMs = performance.now();

    let fatalError: string | null = null;
    let lastTileError: string | null = null;
    let totalLoadedContentTiles = 0;
    let failedTilesCount = 0;
    let frameVisibleContentTiles = 0;
    let frameVisibleTriangles = 0;
    let timedOutWithNoContent = false;
    let cameraNavigationVersion = 0;
    let walkLimit: PhotorealisticDiagnostics["walkLimit"];
    let walkLimitVersion = -1;
    let walkDepthDetail: string | undefined;
    let walkDepthVersion = -1;
    let streetHeightQueryPending = false;
    let queuedStreetRefinement: { version: number; sample: () => Promise<void> } | null = null;
    let lastEmitSignature = "";
    let lastCheckMs = 0;
    const contentStats = new WeakMap<Cesium.Cesium3DTileContent, ContentPayloadStats>();

    const statsFor = (content: Cesium.Cesium3DTileContent) => {
      let stats = contentStats.get(content);
      if (!stats) {
        stats = inspectContentPayload(content);
        contentStats.set(content, stats);
      }
      return stats;
    };

    const emitDiagnostics = (force = false) => {
      if (disposed) return;
      const now = performance.now();
      lastCheckMs = now;

      const attr = inspectCreditContainerForGoogleAttribution(creditEl);
      const state = derivePhotorealisticTileState({
        hasToken: true,
        fatalError,
        visibleContentTiles: frameVisibleContentTiles,
        totalLoadedContentTiles,
        failedTilesCount,
        googleAttributionVisible: attr.googleAttributionVisible,
        timedOutWithNoContent,
        viewReady: tileset?.tilesLoaded === true,
      });

      let detail = "";
      if (state === "live_tiles" || state === "refining_tiles" || state === "live_tiles_with_errors") {
        detail = `Rendering ${frameVisibleContentTiles} visible Google 3D content tile${frameVisibleContentTiles === 1 ? "" : "s"} (${frameVisibleTriangles.toLocaleString()} tris) with on-screen Google attribution.`;
        if (state === "refining_tiles") detail += " Loading detail for this view.";
        if (state === "live_tiles_with_errors") {
          detail += ` ${failedTilesCount} load error${failedTilesCount === 1 ? "" : "s"} this session. ${lastTileError ?? ""}`;
        }
      } else if (state === "tiles_visible_no_attribution") {
        detail = `${frameVisibleContentTiles} visible tile${frameVisibleContentTiles === 1 ? "" : "s"} rendered, but on-screen Google attribution is not yet confirmed (${attr.summary}). Not claiming live tiles until attribution is visible.`;
      } else if (state === "provider_error") {
        detail =
          fatalError ||
          lastTileError ||
          "Timed out waiting for visible tile content from Cesium ion / Google 3D Tiles. Check token scope (asset 2275207) or switch to the OSM fallback district.";
      } else {
        detail =
          totalLoadedContentTiles > 0
            ? `Streaming Google Photorealistic 3D Tiles (${totalLoadedContentTiles} tiles loaded; awaiting visible tile content & Google attribution in viewport)...`
            : `Authenticating read-only Cesium ion token for asset ${assetId} & streaming Google Photorealistic 3D Tiles...`;
      }

      const carto = viewer?.camera.positionCartographic;
      const viewpoint = carto ? {
        latitude: Number(Cesium.Math.toDegrees(carto.latitude).toFixed(6)),
        longitude: Number(Cesium.Math.toDegrees(carto.longitude).toFixed(6)),
        ellipsoidHeightM: Number(carto.height.toFixed(2)),
      } : undefined;
      const activeWalkLimit = callbacksRef.current.walkMode && walkLimitVersion === cameraNavigationVersion
        ? walkLimit : undefined;
      const activeDepthDetail = callbacksRef.current.walkMode && walkDepthVersion === cameraNavigationVersion
        ? walkDepthDetail : undefined;
      const sig = `${state}|${frameVisibleContentTiles}|${totalLoadedContentTiles}|${failedTilesCount}|${attr.googleAttributionVisible}|${detail}|${viewpoint?.latitude}|${viewpoint?.longitude}|${viewpoint?.ellipsoidHeightM}|${activeWalkLimit}|${activeDepthDetail}`;
      if (!force && sig === lastEmitSignature) return;
      lastEmitSignature = sig;

      callbacksRef.current.onDiagnosticsChange({
        state,
        detail,
        visibleContentTiles: frameVisibleContentTiles,
        visibleTriangles: frameVisibleTriangles,
        totalLoadedContentTiles,
        failedTilesCount,
        googleAttributionVisible: attr.googleAttributionVisible,
        attributionSummary: attr.summary,
        viewpoint,
        walkLimit: activeWalkLimit,
        walkDepthDetail: activeDepthDetail,
        tokenSource,
        assetId,
        lastUpdatedUtc: new Date().toISOString(),
      });
    };

    const scheduleDiagnostics = () => {
      if (disposed || diagnosticsTimer !== null) return;
      const delay = Math.max(0, 250 - (performance.now() - lastCheckMs));
      diagnosticsTimer = window.setTimeout(() => {
        diagnosticsTimer = null;
        emitDiagnostics();
      }, Math.ceil(delay));
    };

    const refineQueuedStreetWaypoint = () => {
      if (disposed || !tileset || totalLoadedContentTiles === 0 || streetHeightQueryPending ||
          !queuedStreetRefinement) return;
      const request = queuedStreetRefinement;
      queuedStreetRefinement = null;
      if (request.version !== cameraNavigationVersion || !callbacksRef.current.walkMode) return;
      streetHeightQueryPending = true;
      void request.sample().finally(() => {
        streetHeightQueryPending = false;
        refineQueuedStreetWaypoint();
      });
    };

    const flyToStreetWaypoint = (v: Cesium.Viewer, index: number): boolean => {
      const waypoint = siteTwin.walk_route?.[index];
      if (!waypoint || waypoint.id.endsWith("_interior")) return false;

      const [x, z] = waypoint.pos_m;
      const { lat, lon } = localMetersToLatLon(x, z, siteTwin.lat, siteTwin.lon);
      const heading = Math.atan2(waypoint.look_m[0] - x, z - waypoint.look_m[1]);
      const version = ++cameraNavigationVersion;
      const approach = (groundM: number, duration: number) => {
        v.camera.flyTo({
          destination: Cesium.Cartesian3.fromDegrees(lon, lat, groundM + WALK_EYE_HEIGHT_M),
          orientation: { heading, pitch: 0, roll: 0 },
          duration,
        });
        v.scene.requestRender();
      };
      approach(initialEllipsoidalGround, 0.75);

      if (v.scene.sampleHeightSupported) {
        queuedStreetRefinement = {
          version,
          sample: async () => {
            try {
              const [position] = await v.scene.sampleHeightMostDetailed([Cesium.Cartographic.fromDegrees(lon, lat)]);
              if (disposed || v.isDestroyed() || version !== cameraNavigationVersion ||
                  !callbacksRef.current.walkMode) return;
              if (position && Number.isFinite(position.height)) approach(position.height, 0.45);
            } catch {
              // The initial district elevation remains available during a provider outage.
            }
          },
        };
        refineQueuedStreetWaypoint();
      }
      return true;
    };

    const flyToPreset = (v: Cesium.Viewer, preset: PhotorealisticPreset, instant: boolean) => {
      if (preset === "street_plaza" && flyToStreetWaypoint(v, 0)) return;
      cameraNavigationVersion += 1;
      let targetLat = siteTwin.lat;
      let targetLon = siteTwin.lon;
      let targetHeight = initialEllipsoidalGround + 12.0;
      let headingDeg = 225;
      let pitchDeg = -22;
      let rangeM = 260;

      if (isSF) {
        if (preset === "street_plaza") {
          targetLat = 37.7955;
          targetLon = -122.39375;
          targetHeight = initialEllipsoidalGround + 12.0;
          headingDeg = 54;
          pitchDeg = -6;
          rangeM = 92;
        } else if (preset === "bay_bridge") {
          targetLat = 37.7949;
          targetLon = -122.3924;
          targetHeight = initialEllipsoidalGround + 20.0;
          headingDeg = 116;
          pitchDeg = -12;
          rangeM = 260;
        } else {
          // Default SF Skyline view: face SW across Ferry Building directly into Downtown SF towers
          targetLat = 37.79555;
          targetLon = -122.39375;
          targetHeight = initialEllipsoidalGround + 18.0;
          headingDeg = 236;
          pitchDeg = -20;
          rangeM = 295;
        }
      } else if (isTokyo) {
        if (preset === "street_plaza") {
          headingDeg = 325;
          pitchDeg = -6;
          rangeM = 78;
        } else if (preset === "bay_bridge") {
          headingDeg = 135;
          pitchDeg = -32;
          rangeM = 360;
        } else {
          targetHeight = initialEllipsoidalGround + 22.0;
          headingDeg = 315;
          pitchDeg = -22;
          rangeM = 285;
        }
      } else if (isLagos) {
        if (preset === "street_plaza") {
          headingDeg = 90;
          pitchDeg = -6;
          rangeM = 85;
        } else if (preset === "bay_bridge") {
          headingDeg = 35;
          pitchDeg = -30;
          rangeM = 380;
        } else {
          targetHeight = initialEllipsoidalGround + 18.0;
          headingDeg = 215;
          pitchDeg = -20;
          rangeM = 310;
        }
      } else if (isLondon) {
        if (preset === "street_plaza") {
          headingDeg = 35;
          pitchDeg = -7;
          rangeM = 88;
        } else if (preset === "bay_bridge") {
          headingDeg = 310;
          pitchDeg = -26;
          rangeM = 340;
        } else {
          targetHeight = initialEllipsoidalGround + 22.0;
          headingDeg = 305;
          pitchDeg = -20;
          rangeM = 280;
        }
      } else if (isSydney) {
        if (preset === "street_plaza") {
          headingDeg = 18;
          pitchDeg = -7;
          rangeM = 92;
        } else if (preset === "bay_bridge") {
          headingDeg = 35;
          pitchDeg = -24;
          rangeM = 360;
        } else {
          targetHeight = initialEllipsoidalGround + 20.0;
          headingDeg = 25;
          pitchDeg = -18;
          rangeM = 290;
        }
      } else if (isSaoPaulo) {
        if (preset === "street_plaza") {
          headingDeg = 315;
          pitchDeg = -6;
          rangeM = 86;
        } else if (preset === "bay_bridge") {
          headingDeg = 135;
          pitchDeg = -28;
          rangeM = 360;
        } else {
          targetHeight = initialEllipsoidalGround + 32.0;
          headingDeg = 312;
          pitchDeg = -21;
          rangeM = 300;
        }
      } else {
        if (preset === "street_plaza") {
          headingDeg = 45;
          pitchDeg = -7;
          rangeM = 85;
        } else if (preset === "bay_bridge") {
          headingDeg = 135;
          pitchDeg = -32;
          rangeM = 360;
        } else {
          headingDeg = 225;
          pitchDeg = -22;
          rangeM = 260;
        }
      }

      const targetPos = Cesium.Cartesian3.fromDegrees(targetLon, targetLat, targetHeight);
      const offset = new Cesium.HeadingPitchRange(
        Cesium.Math.toRadians(headingDeg),
        Cesium.Math.toRadians(pitchDeg),
        rangeM
      );

      if (instant) {
        v.camera.lookAt(targetPos, offset);
        v.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      } else {
        const sphere = new Cesium.BoundingSphere(targetPos, 38);
        v.camera.flyToBoundingSphere(sphere, {
          offset,
          duration: 1.0,
        });
      }
    };

    const frameDistrictOverview = (v: Cesium.Viewer, instant: boolean) => {
      flyToPreset(v, "skyline", instant);
    };

    try {
      viewer = new Cesium.Viewer(viewportEl, {
        globe: false,
        baseLayer: false,
        skyAtmosphere: new Cesium.SkyAtmosphere(),
        scene3DOnly: true,
        geocoder: false,
        baseLayerPicker: false,
        homeButton: false,
        infoBox: false,
        navigationHelpButton: false,
        sceneModePicker: false,
        selectionIndicator: false,
        timeline: false,
        animation: false,
        fullscreenButton: false,
        creditContainer: creditEl,
        showRenderLoopErrors: false,
        msaaSamples: 2,
        requestRenderMode: true,
        maximumRenderTimeChange: Number.POSITIVE_INFINITY,
      });
      viewerRef.current = viewer;

      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#0c1420");
      const controls = viewer.scene.screenSpaceCameraController;
      controls.enableCollisionDetection = !callbacksRef.current.walkMode;
      controls.enableZoom = !callbacksRef.current.walkMode;
      viewer.scene.postProcessStages.fxaa.enabled = true;
      viewer.resolutionScale = Math.min(window.devicePixelRatio || 1, 1.25);
      viewer.clock.currentTime = computeJulianDateForSunHour(
        callbacksRef.current.sunHour,
        siteTwin.lon
      );

      frameDistrictOverview(viewer, true);

      // Populate interactive solver station pins at exact Real District lat/lon positions.
      const entityMap = new Map<
        string,
        {
          station: InspectableStation;
          entity: Cesium.Entity;
          lat: number;
          lon: number;
          surfaceHeight: number;
        }
      >();
      const stations = siteTwin.inspectable_stations ?? [];
      for (const st of stations) {
        const { lat, lon } = localMetersToLatLon(
          st.pos_m[0],
          st.pos_m[1],
          siteTwin.lat,
          siteTwin.lon
        );
        const surfaceHeight = initialEllipsoidalGround + 2.0;
        const pinHeight = surfaceHeight + 14.0;
        const isSel = callbacksRef.current.selectedStationId === st.id;

        const entity = viewer.entities.add({
          id: `ymir_station:${st.id}`,
          name: st.name,
          position: Cesium.Cartesian3.fromDegrees(lon, lat, pinHeight),
          billboard: {
            image: createStationPinSvgDataUrl(isSel),
            width: isSel ? 42 : 36,
            height: isSel ? 50 : 44,
            verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          label: {
            text: `${st.short_label}\n${st.pack_id}`,
            font: "600 11px 'JetBrains Mono', monospace",
            fillColor: isSel
              ? Cesium.Color.fromCssColorString("#f9f0e0")
              : Cesium.Color.fromCssColorString("#4fd1e0"),
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 2,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString("rgba(16, 10, 6, 0.88)"),
            backgroundPadding: new Cesium.Cartesian2(8, 5),
            pixelOffset: new Cesium.Cartesian2(0, -54),
            verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          },
          polyline: {
            positions: [
              Cesium.Cartesian3.fromDegrees(lon, lat, surfaceHeight),
              Cesium.Cartesian3.fromDegrees(lon, lat, pinHeight),
            ],
            width: 2.5,
            material: isSel
              ? Cesium.Color.fromCssColorString("#d48a28")
              : Cesium.Color.fromCssColorString("#4fd1e0"),
          },
        });

        entityMap.set(st.id, {
          station: st,
          entity,
          lat,
          lon,
          surfaceHeight,
        });
      }
      stationEntitiesRef.current = entityMap;

      // Click & hover handling for in-scene Cesium solver stations.
      handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
      handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        if (!viewer || viewer.isDestroyed()) return;
        cameraNavigationVersion += 1;
        const picked = viewer.scene.pick(movement.position);
        const pickedEntity = picked && typeof picked === "object" ? (picked as { id?: unknown }).id : undefined;
        if (pickedEntity instanceof Cesium.Entity && typeof pickedEntity.id === "string") {
          const prefix = "ymir_station:";
          if (pickedEntity.id.startsWith(prefix)) {
            const stId = pickedEntity.id.slice(prefix.length);
            const rec = stationEntitiesRef.current.get(stId);
            if (rec) {
              callbacksRef.current.onInspectStation(rec.station);
            }
          }
        }
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

      let lastHoverPickMs = -Infinity;
      handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
        if (!viewer || viewer.isDestroyed()) return;
        const now = performance.now();
        if (now - lastHoverPickMs < 150) return;
        lastHoverPickMs = now;
        const picked = viewer.scene.pick(movement.endPosition);
        const pickedEntity = picked && typeof picked === "object" ? (picked as { id?: unknown }).id : undefined;
        const isStation =
          pickedEntity instanceof Cesium.Entity &&
          typeof pickedEntity.id === "string" &&
          pickedEntity.id.startsWith("ymir_station:");
        viewer.scene.canvas.style.cursor = isStation ? "pointer" : "grab";
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

      // Camera navigation hooks for station buttons, Embarcadero waypoints, and overview reset.
      flyToStationRef.current = (station: InspectableStation) => {
        if (!viewer || viewer.isDestroyed()) return;
        cameraNavigationVersion += 1;
        const rec = stationEntitiesRef.current.get(station.id);
        const coords = rec
          ? { lat: rec.lat, lon: rec.lon, h: rec.surfaceHeight }
          : {
              ...localMetersToLatLon(station.pos_m[0], station.pos_m[1], siteTwin.lat, siteTwin.lon),
              h: initialEllipsoidalGround + 4.0,
            };
        const target = Cesium.Cartesian3.fromDegrees(coords.lon, coords.lat, coords.h + 6.0);
        viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 28), {
          offset: new Cesium.HeadingPitchRange(
            Cesium.Math.toRadians(isSF ? 236 : isTokyo ? 315 : isLagos ? 215 : 42),
            Cesium.Math.toRadians(-22),
            118
          ),
          duration: 1.0,
        });
      };

      flyToWaypointRef.current = (idx: number) => {
        if (!viewer || viewer.isDestroyed()) return;
        const wp = siteTwin.walk_route?.[idx];
        if (!wp) return;
        if (callbacksRef.current.walkMode && flyToStreetWaypoint(viewer, idx)) return;
        cameraNavigationVersion += 1;
        const posLL = localMetersToLatLon(wp.pos_m[0], wp.pos_m[1], siteTwin.lat, siteTwin.lon);
        const lookLL = localMetersToLatLon(wp.look_m[0], wp.look_m[1], siteTwin.lat, siteTwin.lon);
        const dEast = wp.look_m[0] - wp.pos_m[0];
        const dNorth = -(wp.look_m[1] - wp.pos_m[1]);
        const headingRad = Math.atan2(dEast, dNorth);
        const target = Cesium.Cartesian3.fromDegrees(
          (posLL.lon + lookLL.lon) * 0.5,
          (posLL.lat + lookLL.lat) * 0.5,
          initialEllipsoidalGround + 12.0
        );
        viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 32), {
          offset: new Cesium.HeadingPitchRange(headingRad, Cesium.Math.toRadians(-18), 115),
          duration: 1.0,
        });
      };

      if (flyToPresetRef) {
        flyToPresetRef.current = (preset: PhotorealisticPreset) => {
          if (!viewer || viewer.isDestroyed()) return;
          flyToPreset(viewer, preset, false);
        };
      }

      resetViewRef.current = () => {
        if (!viewer || viewer.isDestroyed()) return;
        frameDistrictOverview(viewer, false);
      };

      // Smooth keyboard navigation (WASD / Arrows / Q-E vertical / Shift boost)
      const pressedKeys = new Set<string>();
      const movementKeys = new Set([
        "KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE",
        "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      ]);
      const isTextInputFocused = () => {
        const active = document.activeElement;
        if (!active) return false;
        const tag = active.tagName;
        return (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          (active as HTMLElement).isContentEditable
        );
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.ctrlKey || ev.altKey || ev.metaKey || isTextInputFocused()) return;
        if (ev.code === "KeyF" && !ev.repeat) {
          ev.preventDefault();
          cameraNavigationVersion += 1;
          callbacksRef.current.onToggleWalkMode?.();
          return;
        }
        if (movementKeys.has(ev.code)) {
          if (callbacksRef.current.walkMode && (ev.code === "KeyQ" || ev.code === "KeyE")) return;
          ev.preventDefault();
          if (!ev.repeat) {
            cameraNavigationVersion += 1;
            viewer?.camera.cancelFlight();
          }
          pressedKeys.add(ev.code);
        } else if (ev.code === "ShiftLeft" || ev.code === "ShiftRight") {
          pressedKeys.add(ev.code);
        }
      };
      const onKeyUp = (ev: KeyboardEvent) => {
        pressedKeys.delete(ev.code);
      };
      const onWindowBlur = () => {
        pressedKeys.clear();
      };
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp);
      window.addEventListener("blur", onWindowBlur);
      detachKeyboard = () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onWindowBlur);
        pressedKeys.clear();
      };

      // Updates keep running when the scene has no reason to redraw.
      let lastFrameTimeMs = performance.now();
      let lastWalkSampleMs = 0;
      type DepthRequest = { direction: StreetPoint; version: number };
      let pendingDepthRequest: DepthRequest | undefined;
      let depthSample: (DepthRequest & { at: number; hits: StreetPoint[] }) | undefined;

      const toStreetPoint = (position: Cesium.Cartographic): StreetPoint => ({
        x: (Cesium.Math.toDegrees(position.longitude) - siteTwin.lon) * mPerDegLon,
        z: (siteTwin.lat - Cesium.Math.toDegrees(position.latitude)) * mPerDegLat,
      });
      const readWalkDepth = (v: Cesium.Viewer, direction: StreetPoint): StreetPoint[] => {
        const { scene, camera } = v;
        const eye = camera.positionCartographic;
        const origin = toStreetPoint(eye);
        const sample = (lateral: number, vertical: number) => {
          const ahead = localMetersToLatLon(
            origin.x + direction.x * WALK_DEPTH_LOOKAHEAD_M - direction.z * lateral,
            origin.z + direction.z * WALK_DEPTH_LOOKAHEAD_M + direction.x * lateral,
            siteTwin.lat,
            siteTwin.lon,
          );
          const target = Cesium.Cartesian3.fromDegrees(ahead.lon, ahead.lat, eye.height + vertical);
          const offset = Cesium.Cartesian3.subtract(target, camera.positionWC, new Cesium.Cartesian3());
          const pixel = scene.cartesianToCanvasCoordinates(target);
          if (!pixel || Cesium.Cartesian3.dot(offset, camera.directionWC) <= 0 || pixel.x < 0 ||
              pixel.y < 0 || pixel.x >= scene.canvas.clientWidth || pixel.y >= scene.canvas.clientHeight) return null;
          const picked = scene.pickPosition(pixel);
          if (!picked) return;
          const position = Cesium.Cartographic.fromCartesian(picked);
          const hit = toStreetPoint(position);
          const range = (hit.x - origin.x) * direction.x + (hit.z - origin.z) * direction.z;
          return { hit, range, heightDelta: position.height - eye.height };
        };
        try {
          const center = sample(0, 0);
          if (!center) {
            walkDepthDetail = center === null
              ? "Travel direction outside the camera view"
              : "Depth unavailable along travel direction";
            return [];
          }
          const samples = [center];
          if (center.range > 0 && center.range <= WALK_DEPTH_LOOKAHEAD_M) {
            // At contact distance, the side rays cover a 0.8 m band. The lower ray checks torso height.
            const spread = WALK_DEPTH_LOOKAHEAD_M / WALK_EXTERIOR_CLEARANCE_M;
            for (const result of [sample(-0.4 * spread, 0), sample(0.4 * spread, 0),
              sample(0, -0.5 * WALK_EYE_HEIGHT_M * spread)]) {
              if (result) samples.push(result);
            }
          }
          const hits = samples.filter(({ range, heightDelta }) => range > 0 && range <= WALK_DEPTH_LOOKAHEAD_M &&
            heightDelta >= -0.6 * WALK_EYE_HEIGHT_M && heightDelta <= 0.45);
          const closest = hits.reduce<(typeof hits)[number] | undefined>(
            (nearest, result) => !nearest || result.range < nearest.range ? result : nearest, undefined,
          );
          walkDepthDetail = `${closest ? "Nearest surface" : "Outside the body-height search"} · ${(closest ?? center).range.toFixed(1)} m forward`;
          return hits.map(({ hit }) => hit);
        } catch {
          // An unavailable depth buffer leaves the mapped outlines in control.
          walkDepthDetail = "Depth query unavailable";
          return [];
        }
      };
      removePreUpdate = viewer.scene.preUpdate.addEventListener(() => {
        const nowMs = performance.now();
        const dt = Math.min(0.08, Math.max(0.001, (nowMs - lastFrameTimeMs) / 1000));
        lastFrameTimeMs = nowMs;

        const isWalk = Boolean(callbacksRef.current.walkMode);
        const moving = pressedKeys.size > 0 && [...pressedKeys].some(
          (key) => movementKeys.has(key) && (!isWalk || (key !== "KeyQ" && key !== "KeyE"))
        );
        if (viewer && !viewer.isDestroyed() && moving && !isTextInputFocused()) {
          const carto = viewer.camera.positionCartographic;
          const heightAboveGround = carto ? Math.max(2, carto.height - resolvedEllipsoidalGround) : 40;
          const boost = pressedKeys.has("ShiftLeft") || pressedKeys.has("ShiftRight") ? 2.5 : 1.0;
          const step = isWalk
            ? (boost > 1.0 ? 14.0 : 5.5) * dt
            : Math.max(12, Math.min(180, heightAboveGround * 0.55)) * boost * dt;

          const forward = pressedKeys.has("KeyW") || pressedKeys.has("ArrowUp");
          const backward = pressedKeys.has("KeyS") || pressedKeys.has("ArrowDown");
          const left = pressedKeys.has("KeyA") || pressedKeys.has("ArrowLeft");
          const right = pressedKeys.has("KeyD") || pressedKeys.has("ArrowRight");
          if (!isWalk) {
            if (forward) viewer.camera.moveForward(step);
            if (backward) viewer.camera.moveBackward(step);
            if (left) viewer.camera.moveLeft(step);
            if (right) viewer.camera.moveRight(step);
            if (pressedKeys.has("KeyQ")) viewer.camera.moveUp(step * 0.7);
            if (pressedKeys.has("KeyE")) viewer.camera.moveDown(step * 0.7);
            viewer.scene.requestRender();
          } else if (carto) {
            const { heading, pitch, roll } = viewer.camera;
            const start = toStreetPoint(carto);
            const displacement = streetDisplacement(heading, Number(forward) - Number(backward),
              Number(right) - Number(left), step);
            const barriers = callbacksRef.current.walkBarriers;
            const mappedEnd = streetDestination(start, displacement, barriers,
              WALK_EXTERIOR_CLEARANCE_M);
            let end = mappedEnd;
            let limit: PhotorealisticDiagnostics["walkLimit"];
            const length = Math.hypot(mappedEnd.x - start.x, mappedEnd.z - start.z);
            if (length === 0 && (displacement.x !== 0 || displacement.z !== 0)) limit = "mapped_building";
            if (length > 0 && tileset && frameVisibleContentTiles > 0 && viewer.scene.pickPositionSupported &&
                (barriers.length === 0 || streetBarriersNearby(start, barriers, WALK_DEPTH_SEARCH_RADIUS_M))) {
              const direction = { x: (mappedEnd.x - start.x) / length, z: (mappedEnd.z - start.z) / length };
              const sample = depthSample?.version === cameraNavigationVersion &&
                depthSample.direction.x * direction.x + depthSample.direction.z * direction.z >= 0.97
                ? depthSample : undefined;
              if (!sample || nowMs - sample.at >= WALK_DEPTH_SAMPLE_INTERVAL_MS) {
                pendingDepthRequest = { direction, version: cameraNavigationVersion };
                viewer.scene.requestRender();
              }
              if (sample && nowMs - sample.at <= WALK_DEPTH_MAX_AGE_MS) {
                for (const hit of sample.hits) end = clipStreetStepAtDepth(start, end, hit, WALK_EXTERIOR_CLEARANCE_M);
                if (end !== mappedEnd) limit = "visible_depth";
              } else {
                // Let the first rendered depth check complete before advancing near a wall.
                end = start;
              }
            }
            if (walkLimit !== limit || walkLimitVersion !== cameraNavigationVersion) {
              walkLimit = limit;
              walkLimitVersion = cameraNavigationVersion;
              scheduleDiagnostics();
            }
            if (end !== start) {
              const { lat, lon } = localMetersToLatLon(end.x, end.z, siteTwin.lat, siteTwin.lon);
              let eyeHeight = carto.height;
              if (viewer.scene.sampleHeightSupported && nowMs - lastWalkSampleMs > 400) {
                lastWalkSampleMs = nowMs;
                const ground = viewer.scene.sampleHeight(Cesium.Cartographic.fromDegrees(lon, lat));
                if (typeof ground === "number" && Number.isFinite(ground) &&
                    Math.abs(ground + WALK_EYE_HEIGHT_M - eyeHeight) <= MAX_WALK_SURFACE_CORRECTION_M) {
                  eyeHeight = ground + WALK_EYE_HEIGHT_M;
                }
              }
              viewer.camera.setView({
                destination: Cesium.Cartesian3.fromDegrees(lon, lat, eyeHeight),
                orientation: { heading, pitch, roll },
              });
              viewer.scene.requestRender();
            }
          }
        }

        if (viewer && !viewer.isDestroyed() && callbacksRef.current.audioEnabled) {
          const camCarto = viewer.camera.positionCartographic;
          if (camCarto) {
            audioCamPos.set(
              (Cesium.Math.toDegrees(camCarto.longitude) - siteTwin.lon) * mPerDegLon,
              Math.max(0.5, camCarto.height - resolvedEllipsoidalGround),
              -(Cesium.Math.toDegrees(camCarto.latitude) - siteTwin.lat) * mPerDegLat
            );
          }
          const dirWC = viewer.camera.directionWC;
          const upWC = viewer.camera.upWC;
          audioCamFwd
            .set(
              Cesium.Cartesian3.dot(dirWC, eastVec),
              Cesium.Cartesian3.dot(dirWC, upVec),
              -Cesium.Cartesian3.dot(dirWC, northVec)
            )
            .normalize();
          audioCamUp
            .set(
              Cesium.Cartesian3.dot(upWC, eastVec),
              Cesium.Cartesian3.dot(upWC, upVec),
              -Cesium.Cartesian3.dot(upWC, northVec)
            )
            .normalize();
          const tSec = (nowMs - startAudioPerfMs) / 1000;
          audioTramPos.set(Math.sin(tSec * 0.35) * 40, 1.5, Math.cos(tSec * 0.35) * 20);
          audioTrafficPos.set(Math.cos(tSec * 0.5) * 28, 1.0, Math.sin(tSec * 0.5) * 28);
          const daylight = Math.max(
            0,
            Math.min(1, Math.sin(((callbacksRef.current.sunHour - 6) / 12) * Math.PI))
          );
          soundscape.update({
            cameraPos: audioCamPos,
            cameraForward: audioCamFwd,
            cameraUp: audioCamUp,
            tramPos: audioTramPos,
            bessPos: audioBessPos,
            bayPos: audioBayPos,
            trafficPos: audioTrafficPos,
            clockTowerPos: audioClockPos,
            daylight,
            weather: callbacksRef.current.effectiveWeather ?? "clear",
            windSpeedMs: siteTwin.wind_speed_m_s ?? 4.5,
            bessLoadNorm: 0.45,
            timeSec: tSec,
          });
        }
      });

      removePreRender = viewer.scene.preRender.addEventListener(() => {
        frameVisibleContentTiles = 0;
        frameVisibleTriangles = 0;
      });
      removePostRender = viewer.scene.postRender.addEventListener(() => {
        scheduleDiagnostics();
        refineQueuedStreetWaypoint();
        const request = pendingDepthRequest;
        pendingDepthRequest = undefined;
        if (request && viewer && request.version === cameraNavigationVersion && callbacksRef.current.walkMode) {
          depthSample = { ...request, at: performance.now(), hits: readWalkDepth(viewer, request.direction) };
          walkDepthVersion = request.version;
        }
      });

      removeRenderError = viewer.scene.renderError.addEventListener((_scene, err) => {
        fatalError = sanitizeTokenMessage(err, cleanToken);
        emitDiagnostics(true);
      });

      emitDiagnostics(true);

      // Timeout safeguard so indefinite hangs surface honestly as provider_error.
      timeoutId = window.setTimeout(() => {
        if (disposed) return;
        if (totalLoadedContentTiles === 0 && !fatalError) {
          timedOutWithNoContent = true;
          emitDiagnostics(true);
        }
      }, 18000);

      // Stream Google Photorealistic 3D Tiles via Cesium ion using the supplied read-only token directly.
      let stationSamplePending = false;
      let stationSampleAttempts = 0;
      const sampledStationHeights = new Map<string, number>();
      const clampStationsToTilesetSurface = async (v: Cesium.Viewer) => {
        if (
          disposed || v.isDestroyed() || !v.scene.sampleHeightSupported ||
          stationSamplePending || stationSampleAttempts >= 2
        ) return;
        const entries = Array.from(stationEntitiesRef.current.entries())
          .filter(([id]) => !sampledStationHeights.has(id));
        if (entries.length === 0) return;
        stationSampleAttempts += 1;
        stationSamplePending = true;
        try {
          const cartos = entries.map(([, rec]) => Cesium.Cartographic.fromDegrees(rec.lon, rec.lat));
          const sampled = await v.scene.sampleHeightMostDetailed(cartos);
          if (disposed || v.isDestroyed()) return;
          entries.forEach(([id, rec], i) => {
            const c = sampled[i];
            if (c && Number.isFinite(c.height)) {
              sampledStationHeights.set(id, c.height);
              rec.surfaceHeight = c.height;
              const pinH = c.height + 14.0;
              rec.entity.position = new Cesium.ConstantPositionProperty(
                Cesium.Cartesian3.fromDegrees(rec.lon, rec.lat, pinH)
              );
              if (rec.entity.polyline) {
                rec.entity.polyline.positions = new Cesium.ConstantProperty([
                  Cesium.Cartesian3.fromDegrees(rec.lon, rec.lat, c.height),
                  Cesium.Cartesian3.fromDegrees(rec.lon, rec.lat, pinH),
                ]);
              }
            }
          });
          if (sampledStationHeights.size > 0) {
            const sorted = Array.from(sampledStationHeights.values()).sort((a, b) => a - b);
            resolvedEllipsoidalGround = sorted[Math.floor(sorted.length / 2)];
            v.scene.requestRender();
          }
        } catch {
          // Keep initial elevation fallback silently if tile surface isn't ready for sampling yet.
        } finally {
          stationSamplePending = false;
        }
      };

      void (async () => {
        try {
          const resource = await Cesium.IonResource.fromAssetId(assetId, {
            accessToken: cleanToken,
          });
          if (disposed || !viewer || viewer.isDestroyed()) return;

          const ts = await Cesium.Cesium3DTileset.fromUrl(resource, {
            showCreditsOnScreen: true,
            maximumScreenSpaceError: sseForQuality(callbacksRef.current.sseQuality),
            skipLevelOfDetail: true,
            baseScreenSpaceError: 1024,
            skipScreenSpaceErrorFactor: 16,
            skipLevels: 1,
            preferLeaves: true,
            foveatedScreenSpaceError: true,
            foveatedConeSize: 0.2,
            foveatedTimeDelay: 0.15,
            dynamicScreenSpaceError: true,
            dynamicScreenSpaceErrorDensity: 2.0e-4,
            dynamicScreenSpaceErrorFactor: 18.0,
            cacheBytes: 1536 * 1024 * 1024,
            maximumCacheOverflowBytes: 1024 * 1024 * 1024,
            enableCollision: true,
          });
          if (disposed || !viewer || viewer.isDestroyed()) {
            ts.destroy();
            return;
          }

          tileset = ts;
          tilesetRef.current = ts;
          ts.showCreditsOnScreen = true;

          ts.tileLoad.addEventListener((tile: Cesium.Cesium3DTile) => {
            const payload = statsFor(tile.content);
            if (payload.hasRenderable) {
              totalLoadedContentTiles += 1;
              timedOutWithNoContent = false;
            }
          });

          ts.tileVisible.addEventListener((tile: Cesium.Cesium3DTile) => {
            if (!tile.content?.ready) return;
            const payload = statsFor(tile.content);
            if (payload.hasRenderable) {
              frameVisibleContentTiles += 1;
              frameVisibleTriangles += payload.triangles;
              timedOutWithNoContent = false;
            }
          });

          ts.tileFailed.addEventListener((ev: { message?: string }) => {
            failedTilesCount += 1;
            lastTileError = summarizeTileLoadFailure(ev.message);
            scheduleDiagnostics();
          });

          ts.initialTilesLoaded.addEventListener(() => {
            if (viewer && !viewer.isDestroyed()) {
              void clampStationsToTilesetSurface(viewer);
            }
            scheduleDiagnostics();
          });

          ts.allTilesLoaded.addEventListener(() => {
            if (viewer && !viewer.isDestroyed()) {
              void clampStationsToTilesetSurface(viewer);
            }
            scheduleDiagnostics();
          });

          viewer.scene.primitives.add(ts);
          viewer.scene.requestRender();
          emitDiagnostics(true);
        } catch (err) {
          if (disposed) return;
          fatalError = sanitizeTokenMessage(err, cleanToken);
          emitDiagnostics(true);
        }
      })();
    } catch (err) {
      fatalError = sanitizeTokenMessage(err, cleanToken);
      emitDiagnostics(true);
    }

    return () => {
      disposed = true;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (diagnosticsTimer !== null) window.clearTimeout(diagnosticsTimer);
      removePreUpdate?.();
      removePreRender?.();
      removePostRender?.();
      removeRenderError?.();
      detachKeyboard?.();
      flyToStationRef.current = null;
      flyToWaypointRef.current = null;
      if (flyToPresetRef) {
        flyToPresetRef.current = null;
      }
      resetViewRef.current = null;
      tilesetRef.current = null;
      soundscape.dispose();
      soundscapeRef.current = null;
      stationEntitiesRef.current.clear();
      if (handler && !handler.isDestroyed()) {
        handler.destroy();
      }
      if (tileset && !tileset.isDestroyed() && viewer && !viewer.isDestroyed()) {
        viewer.scene.primitives.remove(tileset);
      }
      if (viewer && !viewer.isDestroyed()) {
        viewer.destroy();
      }
      viewerRef.current = null;
      Cesium.Ion.defaultAccessToken = "";
    };
  }, [token, tokenSource, assetId, siteKey, flyToStationRef, flyToWaypointRef, flyToPresetRef, resetViewRef]);

  // Live SSE sharpness updates without rebuilding Cesium Viewer.
  useEffect(() => {
    const ts = tilesetRef.current;
    if (!ts || ts.isDestroyed()) return;
    ts.maximumScreenSpaceError = sseForQuality(sseQuality);
    viewerRef.current?.scene.requestRender();
  }, [sseQuality]);

  // Toggle 3D Spatial Soundscape in Photorealistic mode without rebuilding Viewer.
  useEffect(() => {
    soundscapeRef.current?.setEnabled(Boolean(audioEnabled));
  }, [audioEnabled]);

  // Enter Street-Level Eye-Height Walk Mode when walkMode switches ON.
  useEffect(() => {
    const v = viewerRef.current;
    if (!v || v.isDestroyed()) return;
    // Orbit collision snaps above the highest mesh surface, which may be a roof.
    const controls = v.scene.screenSpaceCameraController;
    controls.enableCollisionDetection = !walkMode;
    controls.enableZoom = !walkMode;
    if (!walkMode) return;
    if (siteTwin.walk_route?.length && !siteTwin.walk_route[0].id.endsWith("_interior")) {
      flyToWaypointRef.current?.(0);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const carto = v.camera.positionCartographic;
        const targetLon = carto ? Cesium.Math.toDegrees(carto.longitude) : siteTwin.lon;
        const targetLat = carto ? Cesium.Math.toDegrees(carto.latitude) : siteTwin.lat;
        const distDeg = Math.hypot(targetLat - siteTwin.lat, targetLon - siteTwin.lon);
        const sampleLon = distDeg < 0.01 ? targetLon : siteTwin.lon;
        const sampleLat = distDeg < 0.01 ? targetLat : siteTwin.lat;
        const sampleCarto = Cesium.Cartographic.fromDegrees(sampleLon, sampleLat);
        const sampled = await v.scene.sampleHeightMostDetailed([sampleCarto]);
        if (cancelled || v.isDestroyed()) return;
        const groundFallback = estimateEllipsoidalGroundM(
          siteTwin.lat,
          siteTwin.lon,
          siteTwin.elevation_m,
          siteTwin.district_id
        );
        const surfaceH =
          sampled[0] && Number.isFinite(sampled[0].height) ? sampled[0].height : groundFallback;
        v.camera.flyTo({
          destination: Cesium.Cartesian3.fromDegrees(sampleLon, sampleLat, surfaceH + WALK_EYE_HEIGHT_M),
          orientation: {
            heading: v.camera.heading,
            pitch: Cesium.Math.toRadians(-2),
            roll: 0,
          },
          duration: 0.7,
        });
      } catch {
        // Ignore if tileset isn't ready for street-level height sampling yet.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [walkMode, siteTwin.lat, siteTwin.lon, siteTwin.elevation_m, siteTwin.district_id, siteTwin.walk_route, flyToWaypointRef]);

  // Sync Sun Hour lighting without rebuilding Cesium Viewer.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    viewer.clock.currentTime = computeJulianDateForSunHour(sunHour, siteTwin.lon);
    viewer.scene.requestRender();
  }, [sunHour, siteTwin.lon]);

  // Update station marker selection highlights without rebuilding Cesium Viewer.
  useEffect(() => {
    stationEntitiesRef.current.forEach((rec, stId) => {
      const isSel = selectedStationId === stId;
      if (rec.entity.billboard) {
        rec.entity.billboard.image = new Cesium.ConstantProperty(createStationPinSvgDataUrl(isSel));
        rec.entity.billboard.width = new Cesium.ConstantProperty(isSel ? 42 : 36);
        rec.entity.billboard.height = new Cesium.ConstantProperty(isSel ? 50 : 44);
      }
      if (rec.entity.label) {
        rec.entity.label.fillColor = new Cesium.ConstantProperty(
          isSel
            ? Cesium.Color.fromCssColorString("#f9f0e0")
            : Cesium.Color.fromCssColorString("#4fd1e0")
        );
      }
      if (rec.entity.polyline) {
        rec.entity.polyline.material = new Cesium.ColorMaterialProperty(
          isSel
            ? Cesium.Color.fromCssColorString("#d48a28")
            : Cesium.Color.fromCssColorString("#4fd1e0")
        );
      }
    });
    viewerRef.current?.scene.requestRender();
  }, [selectedStationId]);

  return (
    <div className="cesium-viewport-wrap" data-testid="photorealistic-viewport">
      <div ref={viewerContainerRef} className="cesium-canvas-host" />
      {/* Dedicated always-visible Cesium + Google attribution dock (never hidden in immersion mode). */}
      <div
        className="cesium-attribution-dock"
        data-testid="cesium-attribution-dock"
        aria-label="3D Tiles Provider Attribution"
      >
        <div ref={creditContainerRef} className="cesium-credit-host" />
      </div>
    </div>
  );
};

export default PhotorealisticDistrictViewport;

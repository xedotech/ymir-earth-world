import React, { useEffect, useRef } from "react";
import * as Cesium from "cesium";
import "cesium/Build/Cesium/Widgets/widgets.css";
import type {
  InspectableStation,
  PhotorealisticDiagnostics,
  RealEarthSiteTwin,
} from "../types";
import {
  createStationPinSvgDataUrl,
  DEFAULT_GOOGLE_3D_TILES_ASSET_ID,
  derivePhotorealisticTileState,
  inspectCreditContainerForGoogleAttribution,
  localMetersToLatLon,
  sanitizeTokenMessage,
} from "./photorealisticHelpers";

// Ensure Cesium loads its copied static Workers/Assets/ThirdParty/Widgets from /cesium
// and NEVER silently uses a bundled Cesium default access token.
if (typeof window !== "undefined") {
  (window as unknown as { CESIUM_BASE_URL?: string }).CESIUM_BASE_URL = "/cesium";
}
Cesium.Ion.defaultAccessToken = "";

interface PhotorealisticDistrictViewportProps {
  siteTwin: RealEarthSiteTwin;
  token: string;
  tokenSource: "masked_input" | "local_config_file" | "env";
  assetId?: number;
  sunHour: number;
  selectedStationId: string | null;
  onInspectStation: (station: InspectableStation) => void;
  onDiagnosticsChange: (diag: PhotorealisticDiagnostics) => void;
  flyToStationRef: React.MutableRefObject<((station: InspectableStation) => void) | null>;
  flyToWaypointRef: React.MutableRefObject<((idx: number) => void) | null>;
  resetViewRef: React.MutableRefObject<(() => void) | null>;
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
  selectedStationId,
  onInspectStation,
  onDiagnosticsChange,
  flyToStationRef,
  flyToWaypointRef,
  resetViewRef,
}) => {
  const viewerContainerRef = useRef<HTMLDivElement>(null);
  const creditContainerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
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

  const callbacksRef = useRef({
    onInspectStation,
    onDiagnosticsChange,
    selectedStationId,
    sunHour,
  });
  callbacksRef.current = {
    onInspectStation,
    onDiagnosticsChange,
    selectedStationId,
    sunHour,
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
    let removePreRender: (() => void) | undefined;
    let removePostRender: (() => void) | undefined;
    let removeRenderError: (() => void) | undefined;

    // Reset Cesium credit container cleanly before Viewer mounts into it.
    creditEl.innerHTML = "";
    Cesium.Ion.defaultAccessToken = "";

    const isSF = siteTwin.district_id === "sf_embarcadero";
    // WGS84 ellipsoidal ground baseline (SF geoid undulation is ~ -32 m, so 3 m MSL ≈ -29 m ellipsoidal).
    const initialEllipsoidalGround = isSF ? -29.0 : siteTwin.elevation_m;

    let fatalError: string | null = null;
    let lastTileError: string | null = null;
    let totalLoadedContentTiles = 0;
    let failedTilesCount = 0;
    let frameVisibleContentTiles = 0;
    let frameVisibleTriangles = 0;
    let timedOutWithNoContent = false;
    let lastEmitSignature = "";
    let lastCheckMs = 0;

    const emitDiagnostics = (force = false) => {
      if (disposed) return;
      const now = performance.now();
      if (!force && now - lastCheckMs < 250) return;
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
      });

      let detail = "";
      if (state === "live_tiles") {
        detail = `Rendering ${frameVisibleContentTiles} visible Google 3D content tile${frameVisibleContentTiles === 1 ? "" : "s"} (${frameVisibleTriangles.toLocaleString()} tris) with verified on-screen Google attribution.`;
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

      const sig = `${state}|${frameVisibleContentTiles}|${totalLoadedContentTiles}|${failedTilesCount}|${attr.googleAttributionVisible}|${detail}`;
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
        tokenSource,
        assetId,
        lastUpdatedUtc: new Date().toISOString(),
      });
    };

    const frameDistrictOverview = (v: Cesium.Viewer, instant: boolean) => {
      const targetLat = isSF ? 37.79545 : siteTwin.lat;
      const targetLon = isSF ? -122.39365 : siteTwin.lon;
      const targetPos = Cesium.Cartesian3.fromDegrees(
        targetLon,
        targetLat,
        initialEllipsoidalGround + 10.0
      );
      const offset = new Cesium.HeadingPitchRange(
        Cesium.Math.toRadians(isSF ? 52 : 35),
        Cesium.Math.toRadians(-24),
        isSF ? 255 : 260
      );

      if (instant) {
        v.camera.lookAt(targetPos, offset);
        v.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
      } else {
        const sphere = new Cesium.BoundingSphere(targetPos, 45);
        v.camera.flyToBoundingSphere(sphere, {
          offset,
          duration: 1.1,
        });
      }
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
      });
      viewerRef.current = viewer;

      viewer.scene.backgroundColor = Cesium.Color.fromCssColorString("#0c1420");
      viewer.scene.screenSpaceCameraController.enableCollisionDetection = true;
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

      handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.MotionEvent) => {
        if (!viewer || viewer.isDestroyed()) return;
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
            Cesium.Math.toRadians(42),
            Cesium.Math.toRadians(-26),
            98
          ),
          duration: 1.0,
        });
      };

      flyToWaypointRef.current = (idx: number) => {
        if (!viewer || viewer.isDestroyed()) return;
        const wp = siteTwin.walk_route?.[idx];
        if (!wp) return;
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

      resetViewRef.current = () => {
        if (!viewer || viewer.isDestroyed()) return;
        frameDistrictOverview(viewer, false);
      };

      // Per-frame tile visibility & attribution audit listeners.
      // Reset counters on preRender (only when a render pass actually executes)
      // and inspect creditContainer after creditDisplay.endFrame() flushes to DOM.
      removePreRender = viewer.scene.preRender.addEventListener(() => {
        frameVisibleContentTiles = 0;
        frameVisibleTriangles = 0;
      });

      removePostRender = viewer.scene.postRender.addEventListener(() => {
        queueMicrotask(() => emitDiagnostics(false));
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
      const clampStationsToTilesetSurface = async (v: Cesium.Viewer) => {
        if (disposed || v.isDestroyed() || stationEntitiesRef.current.size === 0) return;
        try {
          const entries = Array.from(stationEntitiesRef.current.values());
          const cartos = entries.map((e) => Cesium.Cartographic.fromDegrees(e.lon, e.lat));
          const sampled = await v.scene.sampleHeightMostDetailed(cartos);
          if (disposed || v.isDestroyed()) return;
          entries.forEach((rec, i) => {
            const c = sampled[i];
            if (c && Number.isFinite(c.height)) {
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
        } catch {
          // Keep initial elevation fallback silently if tile surface isn't ready for sampling yet.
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
            cacheBytes: 1536 * 1024 * 1024,
            maximumCacheOverflowBytes: 1024 * 1024 * 1024,
            enableCollision: true,
            maximumScreenSpaceError: 16,
          });
          if (disposed || !viewer || viewer.isDestroyed()) {
            ts.destroy();
            return;
          }

          tileset = ts;
          ts.showCreditsOnScreen = true;

          ts.tileLoad.addEventListener((tile: Cesium.Cesium3DTile) => {
            const payload = inspectContentPayload(tile.content);
            if (payload.hasRenderable) {
              totalLoadedContentTiles += 1;
              timedOutWithNoContent = false;
            }
          });

          ts.tileVisible.addEventListener((tile: Cesium.Cesium3DTile) => {
            if (!tile.content?.ready) return;
            const payload = inspectContentPayload(tile.content);
            if (payload.hasRenderable) {
              frameVisibleContentTiles += 1;
              frameVisibleTriangles += payload.triangles;
              timedOutWithNoContent = false;
            }
          });

          ts.tileFailed.addEventListener((ev: { message?: string; url?: string }) => {
            failedTilesCount += 1;
            lastTileError = sanitizeTokenMessage(ev?.message || "A Google 3D Tile failed to load.", cleanToken);
            emitDiagnostics(true);
          });

          ts.initialTilesLoaded.addEventListener(() => {
            if (viewer && !viewer.isDestroyed()) {
              void clampStationsToTilesetSurface(viewer);
            }
            emitDiagnostics(true);
          });

          viewer.scene.primitives.add(ts);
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
      removePreRender?.();
      removePostRender?.();
      removeRenderError?.();
      flyToStationRef.current = null;
      flyToWaypointRef.current = null;
      resetViewRef.current = null;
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
  }, [token, tokenSource, assetId, siteKey, flyToStationRef, flyToWaypointRef, resetViewRef]);

  // Sync Sun Hour lighting without rebuilding Cesium Viewer.
  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    viewer.clock.currentTime = computeJulianDateForSunHour(sunHour, siteTwin.lon);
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

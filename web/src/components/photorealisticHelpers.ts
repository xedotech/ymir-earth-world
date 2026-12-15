import type { PhotorealisticTileState } from "../types";

export const DEFAULT_GOOGLE_3D_TILES_ASSET_ID = 2275207;

const LOCALHOST_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Strictly enforce localhost-only evaluation in the browser. */
export function isLocalhostOrigin(hostname?: string): boolean {
  const host = (hostname ?? (typeof window !== "undefined" ? window.location.hostname : "")).toLowerCase();
  return LOCALHOST_HOSTNAMES.has(host);
}

/**
 * Exact inverse of `earth_twin.py::latlon_to_local_m` (East = +X, South = +Z).
 * Projects Real District metric offsets (dx, dz) back to WGS84 latitude/longitude.
 */
export function localMetersToLatLon(
  dx: number,
  dz: number,
  originLat: number,
  originLon: number
): { lat: number; lon: number } {
  const mPerDegLat = 111_320.0;
  const mPerDegLon = 111_320.0 * Math.max(0.15, Math.cos((originLat * Math.PI) / 180));
  return {
    lat: originLat - dz / mPerDegLat,
    lon: originLon + dx / mPerDegLon,
  };
}

/**
 * Redact any Cesium ion / JWT / Bearer token from provider errors before displaying or storing.
 * Ensures real tokens never leak into UI banners, toasts, telemetry, or console output.
 */
export function sanitizeTokenMessage(raw: unknown, activeToken?: string): string {
  let msg = "";
  let statusCode: number | null = null;

  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.statusCode === "number") {
      statusCode = obj.statusCode;
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      msg = obj.message;
    } else if (typeof obj.response === "string" && obj.response.trim()) {
      msg = obj.response;
    } else {
      msg = String(raw);
    }
  } else {
    msg = String(raw ?? "Unknown provider error");
  }

  // Always redact exact token match and token-shaped patterns first.
  const trimmedToken = (activeToken ?? "").trim();
  if (trimmedToken.length >= 6) {
    msg = msg.split(trimmedToken).join("[REDACTED]");
  }
  msg = msg
    .replace(/(access_token|token|key)=([^&\s"']+)/gi, "$1=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, "[REDACTED_JWT]");

  if (statusCode === 401 || /\b401\b|unauthorized|invalid.*token/i.test(msg)) {
    return "Cesium ion rejected the token (HTTP 401 Unauthorized). Check that your read-only ion token is valid, active, and copied completely.";
  }
  if (statusCode === 403 || /\b403\b|forbidden/i.test(msg)) {
    return "Cesium ion denied access (HTTP 403 Forbidden). Verify the read-only token includes assets:read scope for Google Photorealistic 3D Tiles (asset 2275207).";
  }
  if (statusCode === 404 || /\b404\b|not found/i.test(msg)) {
    return "Cesium ion asset 2275207 was not found (HTTP 404). Confirm Google Photorealistic 3D Tiles is enabled in your Cesium ion account.";
  }
  if (statusCode === 429 || /\b429\b|rate limit|quota/i.test(msg)) {
    return "Provider quota or rate limit exceeded (HTTP 429). Use the OSM fallback district or retry later.";
  }
  if (/failed to fetch|networkerror|err_internet|load failed|cors/i.test(msg)) {
    return "Network error reaching Cesium ion / Google 3D Tiles endpoints. Check internet access or switch to the OSM fallback district.";
  }

  return msg.length > 260 ? `${msg.slice(0, 257)}...` : msg;
}

export interface AttributionCheckResult {
  containerVisible: boolean;
  googleAttributionVisible: boolean;
  summary: string;
}

function isElementVisiblyRendered(el: Element): boolean {
  if (!(el instanceof HTMLElement || el instanceof SVGElement)) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity || "1") < 0.1) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Verify that Cesium's dedicated creditContainer is actually visible on screen AND
 * contains provider-emitted Google attribution (logo image or copyright text).
 * Never injects or checks static wrapper chrome — inspects only Cesium-owned DOM.
 */
export function inspectCreditContainerForGoogleAttribution(
  container: HTMLElement | null
): AttributionCheckResult {
  if (!container) {
    return {
      containerVisible: false,
      googleAttributionVisible: false,
      summary: "Attribution container not mounted",
    };
  }

  const containerVisible = isElementVisiblyRendered(container);
  if (!containerVisible) {
    return {
      containerVisible: false,
      googleAttributionVisible: false,
      summary: "Attribution container hidden",
    };
  }

  // Inspect only Cesium's on-screen credit slots (exclude hidden lightbox dialog).
  const screenTextSlots = Array.from(
    container.querySelectorAll(".cesium-credit-textContainer, .cesium-credit-logoContainer")
  );
  const rootsToInspect: Element[] = screenTextSlots.length > 0 ? screenTextSlots : [container];

  let hasVisibleGoogleLogo = false;
  let hasVisibleGoogleText = false;
  const visibleTexts: string[] = [];

  for (const root of rootsToInspect) {
    if (!isElementVisiblyRendered(root)) continue;

    const text = (root.textContent || "").replace(/\s+/g, " ").trim();
    if (text) {
      visibleTexts.push(text);
      if (/\bgoogle\b/i.test(text)) {
        hasVisibleGoogleText = true;
      }
    }

    const imgs = Array.from(root.querySelectorAll("img"));
    for (const img of imgs) {
      const meta = `${img.alt || ""} ${img.title || ""} ${img.getAttribute("src") || ""}`;
      if (/google/i.test(meta) && isElementVisiblyRendered(img)) {
        // Ensure image has decoded pixels or is an inline SVG/data-URI with non-zero layout box.
        if (img.naturalWidth > 0 || img.src.startsWith("data:image/")) {
          hasVisibleGoogleLogo = true;
        }
      }
    }

    const svgs = Array.from(root.querySelectorAll("svg"));
    for (const svg of svgs) {
      const meta = `${svg.getAttribute("aria-label") || ""} ${svg.getAttribute("title") || ""} ${svg.textContent || ""}`;
      if (/google/i.test(meta) && isElementVisiblyRendered(svg)) {
        hasVisibleGoogleLogo = true;
      }
    }
  }

  const googleAttributionVisible = hasVisibleGoogleLogo || hasVisibleGoogleText;
  const joinedText = visibleTexts.join(" · ");

  if (googleAttributionVisible) {
    const parts: string[] = [];
    if (hasVisibleGoogleLogo) parts.push("Google logo visible");
    if (hasVisibleGoogleText) parts.push("Google copyright text visible");
    return {
      containerVisible: true,
      googleAttributionVisible: true,
      summary: parts.join(" + "),
    };
  }

  return {
    containerVisible: true,
    googleAttributionVisible: false,
    summary: joinedText
      ? `Credits visible (${joinedText.slice(0, 64)}), Google attribution not yet confirmed`
      : "Waiting for provider attribution credits",
  };
}

export interface DeriveTileStateInput {
  hasToken: boolean;
  fatalError: string | null;
  visibleContentTiles: number;
  totalLoadedContentTiles: number;
  failedTilesCount: number;
  googleAttributionVisible: boolean;
  timedOutWithNoContent: boolean;
  viewReady: boolean;
}

/**
 * Require visible Google credit and renderable content before reporting live tiles.
 * A settled view has met the current screen space error target.
 */
export function derivePhotorealisticTileState(input: DeriveTileStateInput): PhotorealisticTileState {
  if (!input.hasToken) return "missing_token";
  if (input.fatalError) return "provider_error";
  if (input.visibleContentTiles > 0) {
    if (!input.googleAttributionVisible) return "tiles_visible_no_attribution";
    if (input.failedTilesCount > 0) return "live_tiles_with_errors";
    return input.viewReady ? "live_tiles" : "refining_tiles";
  }
  if (input.timedOutWithNoContent) return "provider_error";
  if (input.failedTilesCount > 0 && input.totalLoadedContentTiles === 0) {
    return "provider_error";
  }
  return "loading";
}

export function summarizeTileLoadFailure(message?: string): string {
  // The provider event can contain signed URLs or response bodies. Display only a classified error.
  const status = message?.match(/\b(?:status(?:\s+code)?|HTTP(?:\/\d(?:\.\d)?)?)[\s:=]+([45]\d{2})\b/i)?.[1];
  if (status) return `A tile request failed (HTTP ${status}).`;
  if (message && /failed to fetch|networkerror|net::err_|load failed|cors/i.test(message)) {
    return "A tile request encountered a network error.";
  }
  if (message && /invalid gltf|unsupported.*(?:format|extension)|decode|parse error/i.test(message)) {
    return "A tile could not be decoded.";
  }
  return "A tile failed to load.";
}

/** Crisp SVG pin graphic for Cesium solver station billboards. */
export function createStationPinSvgDataUrl(selected: boolean): string {
  const outer = selected ? "#d48a28" : "#4fd1e0";
  const inner = selected ? "#fff3d6" : "#e0fbff";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="46" viewBox="0 0 38 46">
    <path d="M19 2C10.16 2 3 9.16 3 18c0 11.2 16 26 16 26s16-14.8 16-26C35 9.16 27.84 2 19 2z" fill="#160c05" stroke="${outer}" stroke-width="3"/>
    <circle cx="19" cy="18" r="7" fill="${outer}"/>
    <circle cx="19" cy="18" r="3" fill="${inner}"/>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

interface GeoidAnchor {
  lat: number;
  lon: number;
  undulationM: number;
}

// Verified NGA EGM96 regional geoid undulation (WGS84 ellipsoid minus MSL orthometric) anchors.
const EGM96_ANCHORS: readonly GeoidAnchor[] = [
  { lat: 37.80, lon: -122.39, undulationM: -32.2 }, // San Francisco
  { lat: 40.71, lon: -74.01, undulationM: -32.1 },  // New York City
  { lat: 41.88, lon: -87.63, undulationM: -34.0 },  // Chicago
  { lat: 19.43, lon: -99.13, undulationM: -7.0 },   // Mexico City
  { lat: 64.15, lon: -21.94, undulationM: 65.5 },   // Reykjavik / North Atlantic
  { lat: 51.50, lon: -0.12, undulationM: 45.5 },    // London
  { lat: 48.86, lon: 2.35, undulationM: 44.5 },     // Paris
  { lat: 47.37, lon: 8.54, undulationM: 47.5 },     // Zurich / Central Europe
  { lat: 30.04, lon: 31.24, undulationM: 15.5 },    // Cairo
  { lat: 6.43, lon: 3.42, undulationM: 21.0 },      // Lagos
  { lat: -1.29, lon: 36.82, undulationM: -15.5 },   // Nairobi
  { lat: -33.92, lon: 18.42, undulationM: 32.5 },   // Cape Town
  { lat: 6.93, lon: 79.85, undulationM: -97.0 },    // Colombo / Indian Ocean Low
  { lat: 19.08, lon: 72.88, undulationM: -68.5 },   // Mumbai
  { lat: 35.66, lon: 139.70, undulationM: 36.0 },   // Tokyo
  { lat: 1.35, lon: 103.82, undulationM: 7.5 },     // Singapore
  { lat: -4.0, lon: 142.0, undulationM: 72.0 },     // Western Pacific / New Guinea High
  { lat: -33.86, lon: 151.21, undulationM: 22.0 },  // Sydney
  { lat: -23.56, lon: -46.66, undulationM: -2.5 },  // Sao Paulo
  { lat: -12.05, lon: -77.04, undulationM: 24.0 },  // Lima
  { lat: -34.60, lon: -58.38, undulationM: 14.5 },  // Buenos Aires
  { lat: 21.31, lon: -157.86, undulationM: 15.0 },  // Honolulu
];

function unitSpherePoint(latDeg: number, lonDeg: number): [number, number, number] {
  const latR = (latDeg * Math.PI) / 180;
  const lonR = (lonDeg * Math.PI) / 180;
  const cLat = Math.cos(latR);
  return [cLat * Math.cos(lonR), cLat * Math.sin(lonR), Math.sin(latR)];
}

/**
 * Estimate WGS84 EGM96 geoid undulation N(lat, lon) in meters anywhere on Earth
 * so Google Photorealistic 3D Tiles pins and eye-level Street Walk initialize near ground level.
 */
export function estimateEgm96GeoidOffsetM(latDeg: number, lonDeg: number): number {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) return 0;
  const [px, py, pz] = unitSpherePoint(latDeg, lonDeg);
  let weightedSum = 0;
  let weightTotal = 0;
  for (const a of EGM96_ANCHORS) {
    const [ax, ay, az] = unitSpherePoint(a.lat, a.lon);
    const chordSq = (px - ax) ** 2 + (py - ay) ** 2 + (pz - az) ** 2;
    if (chordSq < 1e-6) return a.undulationM;
    const w = Math.exp(-chordSq * 4.2) / (chordSq + 0.008);
    weightedSum += w * a.undulationM;
    weightTotal += w;
  }
  const raw = weightTotal > 1e-6 ? weightedSum / weightTotal : 0;
  return Math.round(raw * 10) / 10;
}

/**
 * Resolve initial WGS84 ellipsoidal ground height (meters) for Cesium 3D Tiles framing and walk fallback.
 */
export function estimateEllipsoidalGroundM(
  latDeg: number,
  lonDeg: number,
  orthometricElevationM: number,
  districtId?: string | null
): number {
  if (districtId === "sf_embarcadero") {
    return -29.0;
  }
  const baseElev = Number.isFinite(orthometricElevationM) ? orthometricElevationM : 0;
  return Math.round((baseElev + estimateEgm96GeoidOffsetM(latDeg, lonDeg)) * 10) / 10;
}

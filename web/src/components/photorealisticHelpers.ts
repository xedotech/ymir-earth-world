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
}

/**
 * Strict epistemic state machine for Photorealistic 3D Tiles:
 * Only returns "live_tiles" when actual visible tile content is rendered AND Google attribution is visible.
 */
export function derivePhotorealisticTileState(input: DeriveTileStateInput): PhotorealisticTileState {
  if (!input.hasToken) return "missing_token";
  if (input.fatalError) return "provider_error";
  if (input.visibleContentTiles > 0 && input.googleAttributionVisible) {
    return "live_tiles";
  }
  if (input.visibleContentTiles > 0 && !input.googleAttributionVisible) {
    return "tiles_visible_no_attribution";
  }
  if (input.timedOutWithNoContent) return "provider_error";
  if (input.failedTilesCount > 0 && input.totalLoadedContentTiles === 0) {
    return "provider_error";
  }
  return "loading";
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

import type {
  ApiKeyRecord,
  BootstrapData,
  Claim,
  CoupledChainMeta,
  CoupledContextResponse,
  CoupledRunResult,
  EarthLocation,
  IoTStreamStatus,
  IoTDemoPreview,
  LocalCesiumStatus,
  LocalCesiumTokenResponse,
  PackRunResult,
  QuoteAuditResult,
  RealEarthSiteTwin,
  RealityGapEntry,
} from "./types";

const BASE = "";
const API_KEY_STORAGE = "ymir_active_api_key";

export function getStoredApiKey(): string {
  try {
    return window.localStorage.getItem(API_KEY_STORAGE) || "";
  } catch {
    return "";
  }
}

export function setStoredApiKey(key: string): void {
  try {
    if (key.trim()) window.localStorage.setItem(API_KEY_STORAGE, key.trim());
    else window.localStorage.removeItem(API_KEY_STORAGE);
  } catch {
    /* ignore storage errors */
  }
}

export class BackendOfflineError extends Error {
  constructor() {
    super("No live response or matching recorded response for this request.");
    this.name = "BackendOfflineError";
  }
  toString(): string {
    return this.message;
  }
}

export type BackendMode = "unknown" | "live" | "snapshot";
// Bind provenance to the returned object, never infer it from a different
// request. Keep transport metadata outside immutable scientific output.
type ResponseOrigin = BackendMode | "mixed";
const origins = new WeakMap<object, ResponseOrigin>();
export const originOf = (value: unknown): ResponseOrigin =>
  value !== null && typeof value === "object" ? origins.get(value) ?? "unknown" : "unknown";
function mark<T>(value: T, source: ResponseOrigin): T {
  if (value !== null && typeof value === "object") origins.set(value, source);
  return value;
}
export function derivedResult<T>(value: T, ...parents: unknown[]): T {
  const sources = new Set(parents.map(originOf));
  return mark(value, sources.size === 1 ? originOf(parents[0]) : "mixed");
}

// A successful HTTP request alone is not evidence that a solver produced a value.
export function requireRun(result: PackRunResult, expectedPack?: string): PackRunResult {
  if (!result || typeof result.run_id !== "string" || !result.run_id ||
      typeof result.pack_id !== "string" || !result.pack_id || (expectedPack && result.pack_id !== expectedPack) ||
      !Array.isArray(result.claims) || !result.claims.length ||
      !result.claims.every(claim => claim && typeof claim.claim_id === "string" &&
        typeof claim.statement === "string" && Number.isFinite(claim.quantity?.value)) ||
      !result.series || typeof result.series !== "object" || !result.inputs || typeof result.inputs !== "object") {
    throw new Error("No usable solver result was returned for this request.");
  }
  return result;
}

let backendMode: BackendMode = "unknown";
export function getBackendMode(): BackendMode {
  return backendMode;
}
function setBackendMode(m: BackendMode) {
  if (backendMode === m) return;
  backendMode = m;
  window.dispatchEvent(new CustomEvent("ymir-backend-mode", { detail: m }));
}

function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.keys(o)
      .sort()
      .reduce<Record<string, unknown>>((acc, k) => {
        acc[k] = stable(o[k]);
        return acc;
      }, {});
  }
  return v;
}

let snapshotPromise: Promise<Record<string, string>> | null = null;
function loadSnapshot(): Promise<Record<string, string>> {
  if (!snapshotPromise) {
    snapshotPromise = fetch("/snapshot.json")
      .then((r) => (r.ok && (r.headers.get("content-type") || "").includes("json") ? r.json() : {}))
      .catch(() => ({}));
  }
  return snapshotPromise;
}

async function fromSnapshot<T>(url: string, init?: RequestInit): Promise<T | undefined> {
  const snap = await loadSnapshot();
  const method = (init?.method || "GET").toUpperCase();
  let body = "";
  if (typeof init?.body === "string" && init.body) {
    try {
      body = " " + JSON.stringify(stable(JSON.parse(init.body)));
    } catch {
      body = " " + init.body;
    }
  }
  const hit = snap[`${method} ${url}${body}`];
  return hit ? (JSON.parse(hit) as T) : undefined;
}

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const activeKey = getStoredApiKey();
  const extraHeaders: Record<string, string> = activeKey ? { "X-Ymir-API-Key": activeKey } : {};
  let res: Response | null = null;
  try {
    res = await fetch(`${BASE}${url}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...extraHeaders,
        ...(init?.headers || {}),
      },
    });
  } catch {
    res = null;
  }
  const liveJson = !!res && res.ok && (res.headers.get("content-type") || "").includes("json");
  if (liveJson && res) {
    const payload = await res.json() as T;
    setBackendMode("live");
    return mark(payload, "live");
  }
  // Only resolve an exact saved request when the API route is absent.
  // An explicit solver rejection/server failure must never become a replay.
  const routeAbsent = !res || ((res.status === 404 || res.status === 405) &&
    !(res.headers.get("content-type") || "").includes("json")) || (res.ok && !liveJson);
  if (routeAbsent) {
    const snap = await fromSnapshot<T>(url, init);
    if (snap !== undefined) {
      setBackendMode("snapshot");
      return mark(snap, "snapshot");
    }
    throw new BackendOfflineError();
  }
  if (!res) throw new BackendOfflineError();
  const errText = await res.text();
  throw new Error(errText || `HTTP ${res.status}`);
}

export const api = {
  bootstrap: () => jsonReq<BootstrapData>("/api/world/bootstrap"),
  location: (id: string, live = false) =>
    jsonReq<EarthLocation>(`/api/locations/${encodeURIComponent(id)}?live=${live}`),
  runPack: (packId: string, spec: Record<string, unknown>) =>
    jsonReq<PackRunResult>(`/api/packs/${encodeURIComponent(packId)}/run`, {
      method: "POST",
      body: JSON.stringify({ spec, tier: "T1_VERIFIED_PRO" }),
    }).then(result => requireRun(result, packId)),
  runEnergyCampaign: (spec: Record<string, unknown>) =>
    jsonReq<Record<string, unknown>>("/api/campaigns/energy", {
      method: "POST",
      body: JSON.stringify({ spec, tier: "T1_VERIFIED_PRO" }),
    }),
  runDeviceCampaign: (spec: Record<string, unknown>) =>
    jsonReq<Record<string, unknown>>("/api/campaigns/device", {
      method: "POST",
      body: JSON.stringify({ spec, tier: "T1_VERIFIED_PRO" }),
    }),
  runAgentMission: (mission: string, locationId: string, specOverrides: Record<string, unknown> = {}) =>
    jsonReq<Record<string, unknown>>("/api/agents/mission", {
      method: "POST",
      body: JSON.stringify({ mission, location_id: locationId, spec_overrides: specOverrides }),
    }),
  auditQuote: (spec: Record<string, unknown>) =>
    jsonReq<QuoteAuditResult>("/api/quote/audit", {
      method: "POST",
      body: JSON.stringify(spec),
    }),
  quotePdfUrl: (auditId: string) => `${BASE}/api/quote/${encodeURIComponent(auditId)}/pdf`,
  quoteJsonUrl: (auditId: string) => `${BASE}/api/quote/${encodeURIComponent(auditId)}/json`,
  listApiKeys: () =>
    jsonReq<{ require_auth: boolean; database_backend: string; keys: ApiKeyRecord[] }>("/api/auth/keys"),
  createApiKey: (owner_name: string, organization: string, tier = "T1_VERIFIED_PRO") =>
    jsonReq<ApiKeyRecord>("/api/auth/keys", {
      method: "POST",
      body: JSON.stringify({ owner_name, organization, tier }),
    }),
  revokeApiKey: (keyId: string) =>
    jsonReq<{ revoked: boolean; key_id: string }>(`/api/auth/keys/${encodeURIComponent(keyId)}`, {
      method: "DELETE",
    }),
  listClaims: (limit = 60, domain?: string) =>
    jsonReq<Claim[]>(`/api/ledger/claims?limit=${limit}${domain ? `&domain=${encodeURIComponent(domain)}` : ""}`),
  countClaims: () => jsonReq<{ total_claims: number }>("/api/ledger/count"),
  getClaim: (claimId: string) => jsonReq<Record<string, unknown>>(`/api/ledger/claims/${encodeURIComponent(claimId)}`),
  batteryReferenceComparison: () =>
    jsonReq<{
      full_pack_status: "not_comparable";
      all_after_baseline: {
        count: number;
        quadratic: { mae_percentage_points: number; max_error_percentage_points: number };
        no_fade: { mae_percentage_points: number; max_error_percentage_points: number };
      };
    }>("/api/evidence/comparison/nasa-ames-b0005-v1"),
  realityGaps: () => jsonReq<RealityGapEntry[]>("/api/reality-gap"),
  discoveryCatalog: () => jsonReq<Record<string, unknown>>("/api/discovery/catalog"),
  synthesize: (reactants: Record<string, number>, products: Record<string, number>, temperature_K: number) =>
    jsonReq<Record<string, unknown>>("/api/discovery/synthesize", {
      method: "POST",
      body: JSON.stringify({ reactants, products, temperature_K }),
    }),
  inverseDesign: (domain: string, target_metric: string, target_value: number, location_id: string) =>
    jsonReq<Record<string, unknown>>("/api/discovery/inverse-design", {
      method: "POST",
      body: JSON.stringify({ domain, target_metric, target_value, location_id }),
    }),
  agentToolsManifest: () => jsonReq<Record<string, unknown>>("/api/agents/tools"),
  verifyProofPack: (bundle: Record<string, unknown>) =>
    jsonReq<Record<string, unknown>>("/api/proofpack/verify", {
      method: "POST",
      body: JSON.stringify(bundle),
    }),
  calibrateCsv: async (packId: string, anchorName: string, file: File) => {
    const fd = new FormData();
    fd.append("pack_id", packId);
    fd.append("anchor_name", anchorName);
    fd.append("file", file);
    const res = await fetch(`${BASE}/api/reality-gap/calibrate-csv`, { method: "POST", body: fd });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<RealityGapEntry>;
  },
  proofPackJsonUrl: (runId: string) => `${BASE}/api/proofpack/${encodeURIComponent(runId)}/json`,
  proofPackPdfUrl: (runId: string) => `${BASE}/api/proofpack/${encodeURIComponent(runId)}/pdf`,
  districts: () =>
    jsonReq<{ districts: Array<{ district_id: string; name: string; lat: number; lon: number; radius_m: number; tagline: string }> }>(
      "/api/earth/districts"
    ),
  geocode: (q: string) =>
    jsonReq<{ query: string; results: Array<{ name: string; lat: number; lon: number; location_id?: string | null; district_id?: string | null; source?: string }> }>(
      `/api/earth/geocode?q=${encodeURIComponent(q)}`
    ),
  siteTwin: (lat: number, lon: number, radiusM = 340) =>
    jsonReq<RealEarthSiteTwin>(`/api/earth/site-twin?lat=${lat}&lon=${lon}&radius_m=${radiusM}`),
  satelliteTileUrl: (lat: number, lon: number, zoom = 16) =>
    `${BASE}/api/earth/satellite-tile?lat=${lat}&lon=${lon}&zoom=${zoom}`,
  photorealisticStatus: () => jsonReq<LocalCesiumStatus>("/api/earth/photorealistic/status"),
  resolveLocalCesiumToken: () =>
    jsonReq<LocalCesiumTokenResponse>("/api/earth/photorealistic/local-token", {
      method: "POST",
    }),
  coupledChains: () => jsonReq<{ chains: CoupledChainMeta[] }>("/api/world/coupled-chains"),
  runCoupledChain: (chain_id: string, location_id: string, spec_overrides: Record<string, number>, signal?: AbortSignal) =>
    jsonReq<CoupledRunResult>("/api/world/coupled-run", {
      method: "POST",
      body: JSON.stringify({ chain_id, location_id, spec_overrides }),
      signal,
    }),
  coupledContext: (contextId: string, signal?: AbortSignal) =>
    jsonReq<CoupledContextResponse>(`/api/world/coupled-context/${encodeURIComponent(contextId)}`, { signal }),
  coupledProofPack: (runId: string, contextId: string, signal?: AbortSignal) =>
    jsonReq<{ ancestry?: { status?: string; context_id?: string } }>(
      `/api/proofpack/${encodeURIComponent(runId)}/json?context_id=${encodeURIComponent(contextId)}`, { signal },
    ),
  iotStream: (siteId: string) => jsonReq<IoTStreamStatus>(`/api/iot/stream/${encodeURIComponent(siteId)}`),
  iotSimulatePulse: (siteId: string, locationId: string) =>
    jsonReq<IoTStreamStatus>(`/api/iot/simulate-pulse/${encodeURIComponent(siteId)}?location_id=${encodeURIComponent(locationId)}`, {
      method: "POST",
    }),
  iotPreview: (siteId: string) =>
    jsonReq<IoTDemoPreview>(`/api/iot/preview/${encodeURIComponent(siteId)}?source=demo`),
};

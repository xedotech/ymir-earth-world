import type {
  ApiKeyRecord,
  BootstrapData,
  Claim,
  CoupledChainMeta,
  CoupledRunResult,
  EarthLocation,
  IoTStreamStatus,
  LocalCesiumStatus,
  LocalCesiumTokenResponse,
  PackRunResult,
  QuoteAuditResult,
  RealEarthSiteTwin,
  RealityGapEntry,
} from "./types";
import type { Plan, PublishedPlanRevision } from "./components/microgridPlanRevisions";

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

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const activeKey = getStoredApiKey();
  const extraHeaders: Record<string, string> = activeKey ? { "X-Ymir-API-Key": activeKey } : {};
  const res = await fetch(`${BASE}${url}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  roofLayout: <T>(grid: object) =>
    jsonReq<T>("/api/earth/roof-layout", { method: "POST", body: JSON.stringify(grid) }),
  bootstrap: () => jsonReq<BootstrapData>("/api/world/bootstrap"),
  location: (id: string, live = false) =>
    jsonReq<EarthLocation>(`/api/locations/${encodeURIComponent(id)}?live=${live}`),
  runPack: (packId: string, spec: Record<string, unknown>) =>
    jsonReq<PackRunResult>(`/api/packs/${encodeURIComponent(packId)}/run`, {
      method: "POST",
      body: JSON.stringify({ spec, tier: "T1_VERIFIED_PRO" }),
    }),
  publishPlanRevision: (plan: Plan) =>
    jsonReq<PublishedPlanRevision>("/api/microgrid/plan-revisions", {
      method: "POST",
      body: JSON.stringify(plan),
    }),
  planRevision: (digest: string) =>
    jsonReq<PublishedPlanRevision>(`/api/microgrid/plan-revisions/${encodeURIComponent(digest)}`),
  reviewMicrogridProof: (body: string) =>
    jsonReq<{ source_bundle_sha256: string; source: PackRunResult }>("/api/microgrid/review-proof", {
      method: "POST", body,
    }),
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
  runCoupledChain: (chain_id: string, location_id: string) =>
    jsonReq<CoupledRunResult>("/api/world/coupled-run", {
      method: "POST",
      body: JSON.stringify({ chain_id, location_id }),
    }),
  iotStream: (siteId: string) => jsonReq<IoTStreamStatus>(`/api/iot/stream/${encodeURIComponent(siteId)}`),
  iotSimulatePulse: (siteId: string, locationId: string) =>
    jsonReq<IoTStreamStatus>(`/api/iot/simulate-pulse/${encodeURIComponent(siteId)}?location_id=${encodeURIComponent(locationId)}`, {
      method: "POST",
    }),
  iotCalibrate: (siteId: string) =>
    jsonReq<RealityGapEntry>(`/api/iot/calibrate/${encodeURIComponent(siteId)}`, {
      method: "POST",
    }),
};

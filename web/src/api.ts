import type { BootstrapData, Claim, EarthLocation, PackRunResult, RealityGapEntry } from "./types";

const BASE = "";

async function jsonReq<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${url}`, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(errText || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  bootstrap: () => jsonReq<BootstrapData>("/api/world/bootstrap"),
  location: (id: string, live = false) =>
    jsonReq<EarthLocation>(`/api/locations/${encodeURIComponent(id)}?live=${live}`),
  runPack: (packId: string, spec: Record<string, unknown>) =>
    jsonReq<PackRunResult>(`/api/packs/${encodeURIComponent(packId)}/run`, {
      method: "POST",
      body: JSON.stringify({ spec, tier: "T1_VERIFIED_PRO" }),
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
};

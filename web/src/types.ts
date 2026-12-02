export interface PhysicalQuantity {
  value: number;
  unit: string;
  uncertainty: number;
  source?: string | null;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
  metric_value?: number | null;
  tolerance?: number | null;
}

export interface RunProvenance {
  pack_id: string;
  solver: string;
  solver_version: string;
  fidelity_rung: string;
  inputs_sha256: string;
  outputs_sha256: string;
  wall_time_ms: number;
  simulated_duration?: string | null;
  timestamp_utc: string;
}

export interface Claim {
  claim_id: string;
  run_id: string;
  domain: string;
  world_kind: "SETTLED_SCIENCE" | "HYPOTHESIS";
  statement: string;
  quantity: PhysicalQuantity;
  trust: "VERIFIED" | "PLAUSIBLE" | "SPECULATIVE" | "REFERENCE" | "REJECTED";
  calibration: "CALIBRATED" | "NOT_YET_CALIBRATED" | "HYPOTHESIS_ONLY";
  reality_gap_pct?: number | null;
  envelope_status: string;
  envelope_violations: string[];
  checks: CheckResult[];
  provenance: RunProvenance;
  parent_claim_ids: string[];
  permalink: string;
  proposed_by: string;
  critiqued_by: string;
}

export interface PackRunResult {
  run_id: string;
  pack_id: string;
  domain: string;
  world_kind: "SETTLED_SCIENCE" | "HYPOTHESIS";
  fidelity_rung: string;
  inputs: Record<string, unknown>;
  claims: Claim[];
  checks: CheckResult[];
  series: Record<string, unknown>;
  summary: string;
  envelope_inside: boolean;
  envelope_violations: string[];
  inputs_sha256: string;
  outputs_sha256: string;
  wall_time_ms: number;
  calibration_status: string;
  reality_gap_pct?: number | null;
}

export interface EarthLocation {
  location_id: string;
  name: string;
  country: string;
  latitude: number;
  longitude: number;
  altitude_m: number;
  ambient_temp_mean_C: number;
  ambient_temp_peak_C: number;
  relative_humidity_pct: number;
  dust_soiling_loss_pct: number;
  salt_fog_exposure: boolean;
  grid_uptime_hours_per_day: number;
  grid_tariff_usd_per_kwh: number;
  diesel_price_usd_per_L: number;
  local_currency: string;
  fx_local_per_usd: number;
  fx_annual_volatility_pct: number;
  wind_speed_m_s: number;
  climate_tag: string;
  data_source: string;
  fetched_live: boolean;
  timestamp_utc: string;
}

export interface PackMeta {
  pack_id: string;
  name: string;
  domain: string;
  world_kind: string;
  fidelity_rung: string;
  solver_name: string;
  solver_version: string;
  calibration_status: string;
  reality_gap_pct?: number | null;
  envelope: {
    pack_id: string;
    bounds: Array<{
      parameter: string;
      min_value: number;
      max_value: number;
      unit: string;
      rationale: string;
    }>;
    assumptions: string[];
    known_limitations: string[];
  };
}

export interface RealityGapEntry {
  gap_id: string;
  pack_id: string;
  anchor_name: string;
  anchor_source: string;
  mae_pct: number;
  max_error_pct: number;
  rmse: number;
  calibrated: boolean;
  envelope_note: string;
  measured_at: string;
  predicted: number[];
  measured: number[];
}

export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  station: string;
  color: string;
}

export interface AgentTurn {
  timestamp_utc: string;
  agent: AgentInfo;
  action: string;
  message: string;
  claim_ids: string[];
  badge: string;
  number_audit_passed?: boolean;
}

export interface BootstrapData {
  locations: EarthLocation[];
  packs: PackMeta[];
  agents: AgentInfo[];
  standards: Record<string, Record<string, unknown>>;
  materials_count: number;
  constants_count: number;
  claims_total: number;
  reality_gaps: RealityGapEntry[];
  recent_runs: Array<Record<string, unknown>>;
}

export type WorldSceneId =
  | "earth"
  | "microgrid"
  | "ev_lab"
  | "euv_foundry"
  | "device_qual"
  | "quantum_atoms"
  | "wind_tunnel"
  | "bio_health";

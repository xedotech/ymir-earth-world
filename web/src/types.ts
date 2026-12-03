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
  database_backend?: string;
  auth_required?: boolean;
  currencies?: Record<string, number>;
  reality_gaps: RealityGapEntry[];
  recent_runs: Array<Record<string, unknown>>;
}

export interface ApiKeyRecord {
  key_id: string;
  key_prefix: string;
  api_key?: string;
  owner_name: string;
  organization: string;
  tier: string;
  calls_used: number;
  active: boolean;
  created_at: string;
}

export interface QuoteAuditResult {
  audit_id: string;
  bundle_sha256: string;
  audited_at_utc: string;
  project_name: string;
  epc_vendor: string;
  verdict: "BANKABLE_GO" | "NEGOTIATE_PRICE" | "REDESIGN_HARDWARE" | "REJECT_QUOTE";
  location: {
    location_id: string;
    name: string;
    country: string;
    climate_tag: string;
    grid_uptime_hours: number;
  };
  financials: {
    currency: string;
    fx_per_usd: number;
    quoted_amount_local: number;
    quoted_usd: number;
    fair_capex_usd: number;
    fair_capex_local: number;
    overcharge_usd: number;
    overcharge_pct: number;
    tco_5yr_p10_usd: number;
    tco_5yr_p50_usd: number;
    tco_5yr_p90_usd: number;
    lcoe_p50_usd_kwh: number;
    payback_p50_years: number;
    replacements_in_horizon: number;
    bom_breakdown_usd: Record<string, number>;
    max_5yr_savings_usd: number;
  };
  physics_audit: {
    installer_claimed_life_months: number;
    physics_eol_months: number;
    life_gap_months: number;
    peak_cell_temp_C: number;
    soh_month_24_pct: number;
    arrhenius_accel_x: number;
    thermal_runaway_margin_C: number;
    reliability_72h_blackout_pct: number;
    solar_fraction_pct: number;
    diesel_liters_per_year: number;
    peak_pv_cell_temp_C: number;
    effective_daily_cycles: number;
    peak_load_kw: number;
    soh_trajectory_months: number[];
    soh_trajectory_pct: number[];
  };
  red_flags: Array<{
    severity: "CRITICAL" | "WARN" | "PASS";
    code: string;
    title: string;
    detail: string;
  }>;
  counter_specs: Array<{
    label: string;
    changes: string;
    capex_usd: number;
    capex_local: number;
    eol_months: number;
    reliability_pct: number;
    tco_5yr_usd: number;
    lcoe_usd_kwh: number;
    savings_vs_quote_5yr_usd: number;
    run_id: string;
  }>;
  bms_calibration?: {
    mode: string;
    mae_pct?: number;
    max_error_pct?: number;
    n_points?: number;
    calibrated?: boolean;
    error?: string;
  } | null;
  provenance: {
    microgrid_run_id: string;
    battery_run_id: string;
    economics_run_id: string;
    claim_ids: string[];
    solvers: string[];
  };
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

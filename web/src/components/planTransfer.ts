import type { PackRunResult } from "../types";
import { composePlanRevisions, type PlanPair } from "./microgridPlanRevisions.ts";

export type ReviewedProof = { source_bundle_sha256: string; source: PackRunResult };

const fields: Record<string, string> = {
  location_id: "Site ID", location_name: "Location", latitude: "Latitude (°)", longitude: "Longitude (°)",
  altitude_m: "Elevation (m)", ambient_temp_C: "Air (°C)", wind_speed_m_s: "Wind (m/s)",
  soiling_loss_pct: "Soiling (%)", pv_kwp: "Solar (kWp)", battery_kwh: "Storage (kWh)",
  chemistry: "Chemistry", daily_load_kwh: "Demand (kWh/day)", grid_uptime_hours: "Grid (h/day)",
  has_diesel_backup: "Diesel backup", inverter_eff: "Inverter efficiency (ratio)",
  cloudy_week_stress: "Cloud stress", days: "Duration (days)",
};

export function localAssumptions(source: PackRunResult, target: PackRunResult) {
  const keys = new Set([...Object.keys(source.inputs), ...Object.keys(target.inputs)]);
  return [...keys].filter(key => key !== "plans" && source.inputs[key] !== target.inputs[key])
    .map(key => ({
      key, label: fields[key] ?? key, original: source.inputs[key], local: target.inputs[key],
    }));
}

function pins(result: PackRunResult) {
  const plans = result.series.plans;
  if (!Array.isArray(plans) || plans.length !== 2 ||
      !plans.every(plan => typeof plan?.sha256 === "string" && /^[0-9a-f]{64}$/.test(plan.sha256))) {
    throw new Error("The solver did not return both plan identifiers.");
  }
  return plans.map(plan => plan.sha256 as string).sort();
}

export function reviewedPair(current: PlanPair, review: ReviewedProof) {
  const source = review.source;
  if (source.pack_id !== "microgrid_plan_comparison" || !source.envelope_inside ||
      !source.checks.length || !source.checks.every(check => check.passed) || source.claims.length !== 6 ||
      !/^[0-9a-f]{64}$/.test(review.source_bundle_sha256) ||
      !Array.isArray(source.inputs.plans) || source.inputs.plans.length !== 2) {
    throw new Error("This proof could not be reproduced as a two-plan comparison.");
  }
  pins(source);
  return composePlanRevisions(current, JSON.stringify(source.inputs.plans), true);
}

export function assertTransfer(source: PackRunResult, proposed: PackRunResult) {
  if (source.claims[0].provenance.solver_version !== proposed.claims[0].provenance.solver_version ||
      JSON.stringify(pins(source)) !== JSON.stringify(pins(proposed))) {
    throw new Error("The destination solver or plans differ from the reviewed proof.");
  }
}

function reference(result: PackRunResult) {
  return {
    run_id: result.run_id, inputs_sha256: result.inputs_sha256, outputs_sha256: result.outputs_sha256,
    solver_version: result.claims[0].provenance.solver_version, plan_digests: pins(result),
    site: result.inputs.location_name,
  };
}

export function transferRecord(review: ReviewedProof, previous: PackRunResult, proposed: PackRunResult) {
  assertTransfer(review.source, proposed);
  return {
    schema_version: "ymir.plan-transfer.v1",
    action: "adopted",
    source_bundle_sha256: review.source_bundle_sha256,
    source: reference(review.source), previous: reference(previous), adopted: reference(proposed),
    overrides: localAssumptions(review.source, proposed),
    scope: "Modeled results. Retain the three matching Proof Packs for independent verification.",
  };
}

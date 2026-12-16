type Revision = { plan_id: string; revision: number };
export type ChargingPlan = Revision & {
  kind: "ev_charging"; start_hour_utc: number; duration_hours: number; power_kw: number;
};
export type StoragePlan = Revision & { kind: "storage_addition"; capacity_kwh: number };
export type Plan = ChargingPlan | StoragePlan;
export type PlanPair = { charging: ChargingPlan; storage: StoragePlan };
export type PublishedPlanRevision = { digest: string; revision: Plan; published_at_utc: string };

const revisionDigest = /^[0-9a-f]{64}$/;

export function planDigestFromInput(value: string, workspaceOrigin: string): string | undefined {
  const input = value.trim();
  if (revisionDigest.test(input)) return input;
  if (!/^https?:\/\//i.test(input)) return undefined;
  const link = new URL(input);
  if (link.origin !== workspaceOrigin) throw new Error("Open this plan link on its original Ymir workspace.");
  const digest = link.searchParams.get("plan") ?? "";
  if (!revisionDigest.test(digest)) throw new Error("This link does not identify a published Ymir plan.");
  return digest;
}

export function makePlanLink(digest: string, origin: string): string {
  const link = new URL("/", origin);
  link.searchParams.set("plan", digest);
  return link.href;
}

const planFields = {
  ev_charging: ["plan_id", "revision", "kind", "start_hour_utc", "duration_hours", "power_kw"],
  storage_addition: ["plan_id", "revision", "kind", "capacity_kwh"],
};

function readPlan(entry: unknown): Plan {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error("Each revision must be an object.");
  const { plan_id, revision, kind, start_hour_utc, duration_hours, power_kw, capacity_kwh } =
    entry as Record<string, unknown>;
  if ((kind === "ev_charging" || kind === "storage_addition") &&
      Object.keys(entry).some((field) => !planFields[kind].includes(field))) {
    throw new Error("This revision includes fields this build does not support.");
  }
  if (typeof plan_id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(plan_id) ||
      typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Each plan needs a valid ID and a positive integer revision.");
  }
  if (kind === "ev_charging" && typeof start_hour_utc === "number" && Number.isInteger(start_hour_utc) &&
      start_hour_utc >= 0 && start_hour_utc < 24 && typeof duration_hours === "number" &&
      Number.isInteger(duration_hours) && duration_hours >= 1 && duration_hours <= 24 &&
      typeof power_kw === "number" && Number.isFinite(power_kw) && power_kw > 0) {
    return { plan_id, revision, kind, start_hour_utc, duration_hours, power_kw };
  }
  if (kind === "storage_addition" && typeof capacity_kwh === "number" &&
      Number.isFinite(capacity_kwh) && capacity_kwh > 0) {
    return { plan_id, revision, kind, capacity_kwh };
  }
  throw new Error("Use a valid hourly charging schedule or added storage capacity.");
}

export function composePlanRevisions(current: PlanPair, json: string, allowUnchanged = false): PlanPair {
  const data: unknown = JSON.parse(json);
  const entries = Array.isArray(data) ? data : [data];
  if (entries.length < 1 || entries.length > 2) {
    throw new Error("Import up to one charging plan and one storage plan.");
  }
  const revisions = entries.map(readPlan);
  if (new Set(revisions.map((plan) => plan.kind)).size !== revisions.length) {
    throw new Error("Import just one revision for each plan type.");
  }
  for (const plan of revisions) {
    const pinned = plan.kind === "ev_charging" ? current.charging : current.storage;
    if (pinned.plan_id === plan.plan_id && pinned.revision === plan.revision &&
        JSON.stringify(pinned) !== JSON.stringify(plan)) {
      throw new Error(`Plan ${plan.plan_id} has different contents for revision ${plan.revision}.`);
    }
  }
  const next = {
    charging: revisions.find((plan) => plan.kind === "ev_charging") ?? current.charging,
    storage: revisions.find((plan) => plan.kind === "storage_addition") ?? current.storage,
  };
  if (next.charging.plan_id === next.storage.plan_id) {
    throw new Error("The charging and storage plans need distinct IDs.");
  }
  if (!allowUnchanged && JSON.stringify(next) === JSON.stringify(current)) {
    throw new Error("These revisions already match your current plans.");
  }
  return next;
}

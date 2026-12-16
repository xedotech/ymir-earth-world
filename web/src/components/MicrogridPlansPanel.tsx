import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import type { PackRunResult } from "../types";
import {
  assertTransfer, localAssumptions, reviewedPair, transferRecord, type ReviewedProof,
} from "./planTransfer";
import {
  composePlanRevisions, makePlanLink, planDigestFromInput, type ChargingPlan, type PlanPair, type StoragePlan,
} from "./microgridPlanRevisions";

type SiteSpec = {
  location_id: string; location_name: string; latitude: number; longitude: number;
  altitude_m: number; ambient_temp_C: number; wind_speed_m_s: number;
  pv_kwp: number; battery_kwh: number; daily_load_kwh: number;
};

const metricLabels = ["Electricity demand", "Peak hourly import", "Unserved electricity"];
const inputNumber = (value: number) => Number.isFinite(value) ? value : "";
const proofUrl = (result: PackRunResult) => `/api/proofpack/${encodeURIComponent(result.run_id)}/json`;

function comparisonSpec(site: SiteSpec, pair: PlanPair) {
  return { ...site, plans: [pair.charging, pair.storage] };
}

async function runComparison(spec: ReturnType<typeof comparisonSpec>) {
  const result = await api.runPack("microgrid_plan_comparison", spec);
  if (!result.envelope_inside || result.checks.some((check) => !check.passed) || result.claims.length !== 6) {
    throw new Error("The comparison failed its solver checks.");
  }
  return result;
}

function sameBaseline(previous: PackRunResult, proposed: PackRunResult) {
  const siteKeys = Object.keys(previous.inputs).filter((key) => key !== "plans");
  return siteKeys.length === Object.keys(proposed.inputs).filter((key) => key !== "plans").length &&
    siteKeys.every((key) => previous.inputs[key] === proposed.inputs[key]) &&
    previous.claims[0].provenance.solver_version === proposed.claims[0].provenance.solver_version &&
    previous.claims.every(({ quantity, statement }, index) =>
      statement === proposed.claims[index].statement && quantity.unit === proposed.claims[index].quantity.unit &&
      (index >= metricLabels.length || quantity.value === proposed.claims[index].quantity.value));
}

type RevisionPreview = {
  pair: PlanPair; baseInputs: string; previous: PackRunResult; proposed: PackRunResult; review?: ReviewedProof;
};

function TransferSummary({ review, proposed }: { review: ReviewedProof; proposed: PackRunResult }) {
  const changes = localAssumptions(review.source, proposed);
  return (
    <section className="plan-transfer" data-testid="plan-transfer">
      <strong>Source calculation reproduced</strong>
      <div>{String(review.source.inputs.location_name)} → {String(proposed.inputs.location_name)}</div>
      <div>Both plan hashes match. Results below use the destination site.</div>
      <details>
        <summary>{changes.length} site inputs differ</summary>
        {changes.map(({ key, label, original, local }) => (
          <div key={key}><b>{label}</b> {String(original)} → {String(local)}</div>
        ))}
        <div>Source run · {review.source.run_id}</div>
        <div>Source SHA-256 · {review.source_bundle_sha256}</div>
      </details>
    </section>
  );
}

export function MicrogridPlansPanel({ site, onRun }: { site: SiteSpec; onRun: () => void }) {
  const [charging, setCharging] = useState<ChargingPlan>({
    plan_id: "ymir-ev-charging-example", revision: 1, kind: "ev_charging",
    start_hour_utc: 12, duration_hours: 1, power_kw: 7.2,
  });
  const [storage, setStorage] = useState<StoragePlan>({
    plan_id: "ymir-storage-expansion-example", revision: 1,
    kind: "storage_addition", capacity_kwh: site.battery_kwh,
  });
  const linked = new URLSearchParams(window.location.search).has("plan");
  const [open, setOpen] = useState(linked);
  const [exchange, setExchange] = useState(() => linked ? window.location.href : "");
  const [showExchange, setShowExchange] = useState(linked);
  const [publishKind, setPublishKind] = useState<"charging" | "storage">("charging");
  const [publishedLink, setPublishedLink] = useState("");
  const [notice, setNotice] = useState("");
  const [job, setJob] = useState<"compare" | "preview" | "publish" | "review">();
  const [receipt, setReceipt] = useState<ReturnType<typeof transferRecord>>();
  const proofPicker = useRef<HTMLInputElement>(null);
  const [run, setRun] = useState<{ result: PackRunResult; inputs: string }>();
  const [preview, setPreview] = useState<RevisionPreview>();
  const [previousRun, setPreviousRun] = useState<PackRunResult>();
  const details = useRef<HTMLDetailsElement>(null);
  const running = job !== undefined;
  const pair = { charging, storage };
  const spec = comparisonSpec(site, pair);
  const inputs = JSON.stringify(spec);
  const current = run?.inputs === inputs ? run.result : undefined;
  const update = preview?.baseInputs === inputs ? preview : undefined;
  const localWorkspace = ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);

  useEffect(() => {
    if (linked) details.current?.scrollIntoView({ block: "nearest" });
  }, [linked]);

  async function publishRevision() {
    setJob("publish");
    setNotice("");
    setPublishedLink("");
    try {
      const publication = await api.publishPlanRevision(pair[publishKind]);
      setPublishedLink(makePlanLink(publication.digest, window.location.origin));
      setNotice("Plan revision published to this workspace.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not publish this plan revision.");
    } finally {
      setJob(undefined);
    }
  }

  async function previewRevisions(file?: File) {
    setJob(file ? "review" : "preview");
    setNotice("");
    setPreview(undefined);
    try {
      let review: ReviewedProof | undefined;
      if (file) {
        if (file.size > 1024 * 1024) throw new Error("Choose a comparison Proof Pack under 1 MiB.");
        try {
          review = await api.reviewMicrogridProof(await file.text());
        } catch {
          throw new Error("Could not reproduce this file. Check the local service and choose an intact comparison Proof Pack.");
        }
      }
      const digest = review ? undefined : planDigestFromInput(exchange, window.location.origin);
      const published = digest ? await api.planRevision(digest) : undefined;
      if (published && published.digest !== digest) throw new Error("The returned plan does not match this link.");
      const candidate = review ? reviewedPair(pair, review) :
        composePlanRevisions(pair, published ? JSON.stringify(published.revision) : exchange);
      const [previous, proposed] = await Promise.all([
        current ?? runComparison(spec),
        runComparison(comparisonSpec(site, candidate)),
      ]);
      if (!sameBaseline(previous, proposed)) {
        throw new Error("The two runs need the same site, baseline assumptions, and solver version.");
      }
      if (published && (!Array.isArray(proposed.series.plans) ||
          !proposed.series.plans.some((plan) => plan.sha256 === published.digest))) {
        throw new Error("The solver inputs do not match the linked revision.");
      }
      if (review) assertTransfer(review.source, proposed);
      setPreview({ pair: candidate, baseInputs: inputs, previous, proposed, review });
      setRun({ result: previous, inputs });
      setShowExchange(false);
      onRun();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not read these plan revisions.");
    } finally {
      setJob(undefined);
    }
  }

  function applyRevisions(update: RevisionPreview) {
    setReceipt(update.review ? transferRecord(update.review, update.previous, update.proposed) : undefined);
    setPublishedLink("");
    setCharging(update.pair.charging);
    setStorage(update.pair.storage);
    setRun({ result: update.proposed, inputs: JSON.stringify(comparisonSpec(site, update.pair)) });
    setPreviousRun(update.previous);
    setPreview(undefined);
    setNotice("Revisions adopted. The previous Proof Pack is still available.");
  }

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setJob("compare");
    setNotice("");
    setPreview(undefined);
    try {
      const result = await runComparison(spec);
      setRun({ result, inputs });
      onRun();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The comparison could not run.");
    } finally {
      setJob(undefined);
    }
  }

  return (
    <details ref={details} className="microgrid-plans" data-testid="microgrid-plans" open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Compare microgrid plans</summary>
      <form className="microgrid-plans-body" onSubmit={(event) => void compare(event)}>
        <div>Baseline {site.pv_kwp} kWp solar · {site.battery_kwh} kWh storage · {site.daily_load_kwh} kWh/day demand</div>
        <fieldset disabled={running}>
          <legend>EV charging plan · r{charging.revision}</legend>
          <label>Demand (kW)
            <input type="number" required min="0.01" step="any" value={inputNumber(charging.power_kw)}
              onChange={(event) => setCharging({ ...charging, power_kw: event.target.valueAsNumber, revision: charging.revision + 1 })} />
          </label>
          <label>Start hour (UTC)
            <input type="number" required min="0" max="23" value={inputNumber(charging.start_hour_utc)}
              onChange={(event) => setCharging({ ...charging, start_hour_utc: event.target.valueAsNumber, revision: charging.revision + 1 })} />
          </label>
          <label>Hours per day
            <input type="number" required min="1" max="24" value={inputNumber(charging.duration_hours)}
              onChange={(event) => setCharging({ ...charging, duration_hours: event.target.valueAsNumber, revision: charging.revision + 1 })} />
          </label>
        </fieldset>
        <fieldset disabled={running}>
          <legend>Battery plan · r{storage.revision}</legend>
          <label>Added capacity (kWh)
            <input type="number" required min="0.01" step="any" value={inputNumber(storage.capacity_kwh)}
              onChange={(event) => setStorage({ ...storage, capacity_kwh: event.target.valueAsNumber, revision: storage.revision + 1 })} />
          </label>
        </fieldset>
        <div className="microgrid-plan-actions">
          <button type="submit" className="pill-btn primary" disabled={running}>{job === "compare" ? "Comparing…" : "Compare plans"}</button>
          <button type="button" className="pill-btn" disabled={running}
            onClick={() => { if (!showExchange) setExchange(JSON.stringify(spec.plans, null, 2)); setShowExchange(!showExchange); }}>
            {showExchange ? "Hide plan JSON" : "Share or import plans"}
          </button>
        </div>
        {localWorkspace && (
          <>
            <input type="file" ref={proofPicker} hidden accept=".json,application/json"
              aria-label="Comparison Proof Pack file" disabled={running}
              onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void previewRevisions(file);
              }} />
            <button type="button" className="pill-btn" disabled={running} onClick={() => proofPicker.current?.click()}>
              {job === "review" ? "Reproducing calculation…" : "Review a Proof Pack here"}
            </button>
            <div>Open a comparison JSON on this PC. Preview its plans with this district’s inputs before adopting.</div>
          </>
        )}
        {showExchange && (
          <div className="microgrid-plan-exchange">
            <label>Plan JSON or share link
              <textarea rows={6} disabled={running} value={exchange} onChange={(event) => setExchange(event.target.value)} />
            </label>
            <button type="button" className="pill-btn" onClick={() => void previewRevisions()} disabled={running}>
              {job === "preview" ? "Previewing…" : "Preview revisions"}
            </button>
            {localWorkspace && (
              <div className="microgrid-plan-exchange">
                <label>Revision to publish
                  <select value={publishKind} disabled={running}
                    onChange={(event) => setPublishKind(event.target.value === "storage" ? "storage" : "charging")}>
                    <option value="charging">EV charging r{charging.revision}</option>
                    <option value="storage">Battery storage r{storage.revision}</option>
                  </select>
                </label>
                <div>This link opens the saved settings in this workspace. Paste it above to preview.
                  Use plan JSON to transfer settings to another PC. Site assumptions stay local.</div>
                <button type="button" className="pill-btn" onClick={() => void publishRevision()} disabled={running}>
                  {job === "publish" ? "Publishing…" : "Publish plan link"}
                </button>
                {publishedLink && (
                  <label>Published plan link
                    <input readOnly value={publishedLink} onFocus={(event) => event.currentTarget.select()} />
                  </label>
                )}
              </div>
            )}
          </div>
        )}
        {notice && <div role="status">{notice}</div>}
        {update && (
          <div className="microgrid-plan-result" data-testid="microgrid-revision-preview">
            <strong>Revision preview</strong>
            {update.review && <TransferSummary review={update.review} proposed={update.proposed} />}
            <div>Proposed charging r{update.pair.charging.revision} · storage r{update.pair.storage.revision}</div>
            <table>
              <caption>Combined plans on the same site</caption>
              <thead><tr><th scope="col">Metric</th><th scope="col">Current</th><th scope="col">Proposed</th><th scope="col">Change</th></tr></thead>
              <tbody>{metricLabels.map((label, index) => {
                const before = update.previous.claims[index + metricLabels.length].quantity;
                const after = update.proposed.claims[index + metricLabels.length].quantity;
                const change = Number((after.value - before.value).toFixed(2));
                return <tr key={label}>
                  <th scope="row">{label} ({after.unit})</th>
                  <td>{before.value.toFixed(2)}</td><td>{after.value.toFixed(2)}</td>
                  <td>{change > 0 ? "+" : ""}{change.toFixed(2)}</td>
                </tr>;
              })}</tbody>
            </table>
            <div>Modeled change · Field calibration pending</div>
            <div className="microgrid-plan-actions">
              <a href={proofUrl(update.previous)} target="_blank" rel="noreferrer">Current Proof Pack</a>
              <a href={proofUrl(update.proposed)} target="_blank" rel="noreferrer">Proposed Proof Pack</a>
            </div>
            <div className="microgrid-plan-actions">
              <button type="button" className="pill-btn primary" onClick={() => applyRevisions(update)} disabled={running}>Adopt revisions</button>
              <button type="button" className="pill-btn" onClick={() => setPreview(undefined)} disabled={running}>Keep current plans</button>
            </div>
          </div>
        )}
        {current && !update && (
          <div className="microgrid-plan-result" data-testid="microgrid-plan-result">
            <table>
              <caption>{String(current.series.days)} modeled days</caption>
              <thead><tr><th scope="col">Metric</th><th scope="col">Baseline</th><th scope="col">Combined</th></tr></thead>
              <tbody>
                {metricLabels.map((label, index) => (
                  <tr key={label}><th scope="row">{label}</th>
                    {[current.claims[index], current.claims[index + metricLabels.length]].map((claim) => (
                      <td key={claim.claim_id}>{claim.quantity.value.toFixed(2)} {claim.quantity.unit}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            <div>Modeled grid availability {String(current.series.grid_uptime_hours)} h/day · Diesel backup {current.series.has_diesel_backup ? "enabled" : "disabled"}</div>
            <div>Modeled hourly dispatch · Field calibration pending. Both cases start at the same charge percentage. Added capacity starts with more stored energy.</div>
            <div className="microgrid-plan-actions">
              <a href={proofUrl(current)} target="_blank" rel="noreferrer">Proof Pack</a>
              {previousRun && <a href={proofUrl(previousRun)} target="_blank" rel="noreferrer">Previous Proof Pack</a>}
              {receipt && receipt.adopted.inputs_sha256 === current.inputs_sha256 && (
                <a download={`${current.run_id}-transfer.json`}
                  href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(receipt, null, 2))}`}>
                  Save transfer record
                </a>
              )}
            </div>
          </div>
        )}
        <div>Starter charging demand uses the DOE’s 7.2 kW example. <a href="https://afdc.energy.gov/fuels/electricity-stations"
          target="_blank" rel="noreferrer">DOE charging reference</a></div>
      </form>
    </details>
  );
}

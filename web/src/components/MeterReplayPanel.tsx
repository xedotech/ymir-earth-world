import { useEffect, useRef, useState, type FormEvent } from "react";
import "./MeterReplayPanel.css";

const metrics = [
  ["import_mae_kw", "Hourly import MAE"],
  ["weekly_mae_kw", "Previous-week import MAE"],
  ["bias_pct", "Signed import energy bias"],
  ["peak_error_kw", "Absolute hourly peak error"],
  ["peak_error_pct", "Relative hourly peak error"],
  ["soc_mae_pp", "Battery SoC MAE"],
  ["measured_kwh", "Measured import"],
  ["modeled_kwh", "Modeled import"],
] as const;

const gates = [
  ["import_mae", "Import MAE ≤ previous-week MAE"],
  ["energy_bias", "Absolute energy bias ≤ 5%"],
  ["peak", "Relative peak error ≤ 10%"],
  ["soc", "SoC MAE ≤ 10 percentage points"],
] as const;

type Metric = { value: number; unit: string; uncertainty: number };
type Receipt = {
  source: "synthetic" | "operator";
  calibration: "NOT_YET_CALIBRATED";
  holdout_start_utc: string;
  end_exclusive_utc: string;
  hours: number;
  metrics: Record<typeof metrics[number][0], Metric>;
  gates: Record<typeof gates[number][0], boolean>;
  raw_sha256: string;
  run_id: string;
};
type Inputs = { csv: string; manifest: string };
type ReplayResponse = { receipt: string; verified: boolean };
type ReplayResult = ReplayResponse & { report: Receipt; suppliedReceipt: boolean };
type FileKind = "csv" | "manifest" | "receipt";
type Job = "sample" | "synthetic" | "operator";

const displayNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 6 });

async function request<T>(url: string, signal: AbortSignal, payload?: object): Promise<T> {
  const response = await fetch(url, {
    signal,
    cache: "no-store",
    redirect: "error",
    ...(payload && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new Error(typeof data?.detail === "string" ? data.detail : "The local replay service could not complete the request.");
  }
  return data as T;
}

async function readInput(file: File, label: string) {
  try {
    return new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(await file.arrayBuffer());
  } catch {
    throw new Error(`Choose a readable UTF-8 ${label} file.`);
  }
}

function saveFile(content: string, name: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readReceipt(response: ReplayResponse): Receipt {
  try {
    const report = JSON.parse(response.receipt) as Receipt;
    if ((report.source === "synthetic" || report.source === "operator") &&
      report.calibration === "NOT_YET_CALIBRATED" &&
      typeof response.verified === "boolean" &&
      typeof report.holdout_start_utc === "string" &&
      typeof report.end_exclusive_utc === "string" &&
      Number.isFinite(report.hours) &&
      typeof report.raw_sha256 === "string" &&
      typeof report.run_id === "string" &&
      metrics.every(([key]) => {
        const metric = report.metrics[key];
        return Number.isFinite(metric.value) && typeof metric.unit === "string" &&
          Number.isFinite(metric.uncertainty);
      }) &&
      gates.every(([key]) => typeof report.gates[key] === "boolean")
    ) return report;
  } catch {
    // This message also covers a damaged or incompatible local response.
  }
  throw new Error("The local service returned an unreadable replay receipt.");
}

function ReplayReport({ result }: { result: ReplayResult }) {
  const { report, verified, suppliedReceipt, receipt } = result;
  return (
    <section className="meter-result" data-testid="meter-result" aria-label="Replay result">
      <div className="meter-result-heading">
        <strong>{report.source === "synthetic" ? "Synthetic replay" : "Site replay"}</strong>
        <span>Not yet calibrated</span>
      </div>
      <div>
        <b>{report.hours} holdout hours</b>
        <div>{report.holdout_start_utc} through {report.end_exclusive_utc} (exclusive)</div>
      </div>
      {suppliedReceipt && (
        <div className="meter-verification" role="status" data-testid="meter-verification">
          {verified ? "Receipt independently reproduced" : "The supplied receipt could not be verified."}
        </div>
      )}
      <dl className="meter-metrics">
        {metrics.map(([key, label]) => {
          const { value, unit, uncertainty } = report.metrics[key];
          return (
            <div key={key}>
              <dt>{label}</dt>
              <dd>{displayNumber.format(value)} ± {displayNumber.format(uncertainty)} {unit}</dd>
            </div>
          );
        })}
      </dl>
      <p>Uncertainty reflects meter uncertainty only. Replay supports hourly screening. Charging service and utility billing are outside its scope.</p>
      <strong>Pilot screening gates</strong>
      <ul className="meter-gates">
        {gates.map(([key, label]) => (
          <li key={key}>
            <span>{label}</span>
            <strong data-pass={report.gates[key]}>{report.gates[key] ? "Pass" : "Fail"}</strong>
          </li>
        ))}
      </ul>
      <details className="meter-provenance">
        <summary>Replay identifiers</summary>
        <div>Run ID <code>{report.run_id}</code></div>
        <div>Meter CSV SHA-256 <code>{report.raw_sha256}</code></div>
      </details>
      <button className="pill-btn" type="button" data-testid="meter-download-receipt"
        onClick={() => saveFile(receipt, "ymir-meter-replay-receipt.json", "application/json")}>
        Download receipt JSON
      </button>
    </section>
  );
}

export function MeterReplayPanel() {
  const [files, setFiles] = useState<Partial<Record<FileKind, File>>>({});
  const [pickerKey, setPickerKey] = useState(0);
  const [attested, setAttested] = useState(false);
  const [job, setJob] = useState<Job>();
  const [error, setError] = useState("");
  const [result, setResult] = useState<ReplayResult>();
  const active = useRef<AbortController | undefined>(undefined);

  useEffect(() => () => active.current?.abort(), []);

  function forgetResult() {
    setError("");
    setResult(undefined);
  }

  function selectFile(kind: FileKind, file?: File) {
    forgetResult();
    if (kind !== "receipt") setAttested(false);
    setFiles((previous) => ({ ...previous, [kind]: file }));
  }

  function clear() {
    active.current?.abort();
    active.current = undefined;
    setJob(undefined);
    setFiles({});
    setPickerKey((key) => key + 1);
    setAttested(false);
    forgetResult();
  }

  async function perform(nextJob: Job, sampleFile?: "csv" | "manifest") {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setJob(nextJob);
    setError("");
    if (nextJob !== "sample") setResult(undefined);
    try {
      let inputs: Inputs;
      if (nextJob === "operator") {
        if (!attested || !files.csv || !files.manifest) {
          throw new Error("Choose a meter CSV and manifest, then confirm the site requirements.");
        }
        if (files.csv.size > 1024 * 1024) throw new Error("Choose a meter CSV of 1 MiB or less.");
        if (files.manifest.size > 16384) throw new Error("Choose a manifest of 16 KiB or less.");
        const [csv, manifest] = await Promise.all([
          readInput(files.csv, "meter CSV"),
          readInput(files.manifest, "site manifest"),
        ]);
        inputs = { csv, manifest };
      } else {
        inputs = await request<Inputs>("/api/microgrid/meter-sample", signal);
        if (typeof inputs.csv !== "string" || typeof inputs.manifest !== "string") {
          throw new Error("The local service returned an unreadable sample.");
        }
      }
      if (signal.aborted) return;
      if (sampleFile) {
        if (sampleFile === "csv") saveFile(inputs.csv, "ymir-synthetic-meter.csv", "text/csv");
        else saveFile(inputs.manifest, "ymir-synthetic-manifest.json", "application/json");
        return;
      }
      if (files.receipt && files.receipt.size > 65536) throw new Error("Choose a receipt of 64 KiB or less.");
      const receipt = files.receipt ? await readInput(files.receipt, "receipt JSON") : undefined;
      if (signal.aborted) return;
      const response = await request<ReplayResponse>("/api/microgrid/meter-replay", signal, {
        ...inputs, attested: true, receipt,
      });
      if (!signal.aborted) {
        setResult({ ...response, report: readReceipt(response), suppliedReceipt: receipt !== undefined });
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(cause instanceof Error ? cause.message : "The local replay could not complete.");
      }
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setJob(undefined);
      }
    }
  }

  function runSite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform("operator");
  }

  if (!["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) return null;

  const busy = job !== undefined;
  return (
    <details className="meter-replay" data-testid="meter-replay-panel">
      <summary>Meter replay</summary>
      <div className="meter-replay-body">
        <p>Replay a four-week meter export for a separate site. Files go to the local Ymir service. Share receipts only within the written data rights.</p>
        <label className="meter-file">
          <span>Receipt JSON (optional verification)</span>
          <input key={pickerKey} type="file" accept=".json,application/json" disabled={busy}
            data-testid="meter-receipt-file" onChange={(event) => selectFile("receipt", event.target.files?.[0])} />
        </label>
        <fieldset className="meter-section" disabled={busy}>
          <legend>Synthetic demo</legend>
          <button className="pill-btn primary" type="button" data-testid="meter-run-synthetic"
            onClick={() => void perform("synthetic")}>Run synthetic replay</button>
          <div className="meter-actions">
            <button className="pill-btn" type="button" data-testid="meter-sample-csv"
              onClick={() => void perform("sample", "csv")}>Download sample CSV</button>
            <button className="pill-btn" type="button" data-testid="meter-sample-manifest"
              onClick={() => void perform("sample", "manifest")}>Download sample manifest</button>
          </div>
        </fieldset>
        <form onSubmit={runSite}>
          <fieldset className="meter-section" disabled={busy}>
            <legend>Site data</legend>
            <label className="meter-file">
              <span>Meter CSV</span>
              <input key={pickerKey} type="file" accept=".csv,text/csv" data-testid="meter-csv-file"
                onChange={(event) => selectFile("csv", event.target.files?.[0])} />
            </label>
            <label className="meter-file">
              <span>Site manifest JSON</span>
              <input key={pickerKey} type="file" accept=".json,application/json" data-testid="meter-manifest-file"
                onChange={(event) => selectFile("manifest", event.target.files?.[0])} />
            </label>
            <label className="meter-attestation">
              <input type="checkbox" checked={attested} data-testid="meter-attestation"
                onChange={(event) => { forgetResult(); setAttested(event.target.checked); }} />
              <span>I have written data rights. Replay inputs are independent of measured grid import. The policy stayed unchanged without overrides, and settings were frozen before holdout scoring.</span>
            </label>
            <button className="pill-btn primary" type="submit" data-testid="meter-run-site"
              disabled={!attested || !files.csv || !files.manifest}>Run site replay</button>
          </fieldset>
        </form>
        <div className="meter-actions">
          <button className="pill-btn" type="button" data-testid="meter-clear" onClick={clear}
            disabled={!busy && !result && !error && !attested && !Object.values(files).some(Boolean)}>
            Clear files and results
          </button>
          <span role="status">{job === "sample" ? "Preparing download…" : busy ? "Running replay…" : ""}</span>
        </div>
        {error && <p className="meter-error" role="alert" data-testid="meter-error">{error}</p>}
        {result && <ReplayReport result={result} />}
      </div>
    </details>
  );
}

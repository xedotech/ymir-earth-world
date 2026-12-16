import { useState, type FormEvent } from "react";
import { api } from "../api";
import type { PackRunResult } from "../types";
import "./SolarEvidencePanel.css";

type Benchmark = {
  station_name: string;
  station_id: string;
  source_url: string;
  snapshot_sha256: string;
  hours: number;
  observed_w_m2: number[];
  synthetic_w_m2: number[];
};

type Evidence = { run: PackRunResult; series: Benchmark };
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });
const hours = 30 * 24;

function readEvidence(run: PackRunResult, station: string): Evidence {
  const series = run.series.solar_benchmark as Benchmark | undefined;
  if (!run.envelope_inside || !run.checks.length || run.checks.some(check => !check.passed)) {
    throw new Error("This comparison failed its model checks. Review the equipment limits.");
  }
  if (!series || series.station_id !== station || series.hours !== hours ||
    ![series.synthetic_w_m2, series.observed_w_m2].every(values =>
      Array.isArray(values) && values.length === hours && values.every(Number.isFinite)) ||
    run.claims.length !== 6 || !run.claims.every(({ quantity }) =>
      Number.isFinite(quantity.value) && Number.isFinite(quantity.uncertainty))) {
    throw new Error("The station data or comparison results are incomplete.");
  }
  return { run, series };
}

function DayTrace({ series }: { series: Benchmark }) {
  const [hour, setHour] = useState(0);
  const first = hour - hour % 24;
  const iso = new Date(Date.UTC(2026, 5, 1, hour)).toISOString();
  const time = iso.slice(0, 10) + " " + iso.slice(11, 16) + " UTC";
  const high = Math.max(1, ...series.synthetic_w_m2, ...series.observed_w_m2);
  const x = (index: number) => 8 + index * 10;
  const y = (value: number) => 84 - value / high * 74;
  const traces = [
    { name: "Observed", values: series.observed_w_m2, color: "var(--ymir-cyan)", dash: undefined },
    { name: "Generated", values: series.synthetic_w_m2, color: "#f3b65e", dash: "4 2" },
  ];
  return (
    <figure className="solar-trace">
      <figcaption>Hourly sunlight · W/m² · UTC day</figcaption>
      <svg viewBox="0 0 246 105" aria-hidden="true">
        {[10, 47, 84].map(row => <path key={row} d={`M8 ${row}H238`} stroke="currentColor" opacity=".2" />)}
        {[0, 6, 12, 18, 23].map(tick =>
          <text key={tick} x={x(tick)} y="99" fontSize="10" textAnchor="middle" fill="currentColor">
            {String(tick).padStart(2, "0")}
          </text>)}
        <path d={`M${x(hour % 24)} 6v80`} stroke="currentColor" />
        {traces.map(({ name, values, color, dash }) => (
          <g key={name}>
            <polyline fill="none" stroke={color} strokeDasharray={dash} strokeWidth="1.7"
              points={values.slice(first, first + 24).map((v, i) => x(i) + "," + y(v)).join(" ")} />
            <circle cx={x(hour % 24)} cy={y(values[hour])} r="3" fill={color} />
          </g>
        ))}
      </svg>
      <label>
        Hour starting <time dateTime={iso} data-testid="solar-time">{time}</time>
        <input data-testid="solar-hour" type="range" min={0} max={series.hours - 1} step={1} value={hour}
          aria-label="Hour starting in June 2026 UTC" aria-valuetext={time}
          onChange={event => setHour(event.currentTarget.valueAsNumber)} />
      </label>
      <div className="solar-key" aria-live="polite">
        {traces.map(({ name, values, color, dash }) => (
          <span key={name} style={{ color }}>
            <i style={{ borderTopStyle: dash ? "dashed" : "solid" }} />
            {name} {number.format(values[hour])} W/m²
          </span>
        ))}
      </div>
    </figure>
  );
}

function SolarResult({ evidence }: { evidence: Evidence }) {
  const { run, series } = evidence;
  function metric(index: number) {
    const q = run.claims[index].quantity;
    return <span>{index === 1 && q.value > 0 ? "+" : ""}{number.format(q.value)} ± {number.format(q.uncertainty)}</span>;
  }
  return (
    <section className="solar-result" data-testid="solar-result">
      <strong>{series.station_name} · {series.hours} hours</strong>
      <DayTrace series={series} />
      <dl>
        <div><dt>Mean absolute error</dt><dd>{metric(0)} W/m²</dd></div>
        <div><dt>Sunlight energy bias</dt><dd>{metric(1)}%</dd></div>
      </dl>
      <p>Positive bias means generated sunlight exceeded the measured total.</p>
      <table>
        <caption>Modeled June energy · kWh</caption>
        <thead><tr><th scope="col">Sunlight</th><th scope="col">PV output</th><th scope="col">Grid import</th></tr></thead>
        <tbody>
          <tr><th scope="row">Generated</th><td>{metric(2)}</td><td>{metric(4)}</td></tr>
          <tr><th scope="row">Observed</th><td>{metric(3)}</td><td>{metric(5)}</td></tr>
        </tbody>
      </table>
      <p>± shows sensitivity to shifting all readings by 1 W/m² up or down, with a floor of zero. Instrument uncertainty is unknown.</p>
      <p>Only global horizontal irradiance was measured. Both runs share modeled temperature, wind, load and equipment. The model remains uncalibrated.</p>
      <div className="solar-links">
        <a data-testid="solar-source" href={series.source_url} target="_blank" rel="noreferrer">NOAA station file ↗</a>
        <a data-testid="solar-proof" href={`/api/proofpack/${encodeURIComponent(run.run_id)}/json`} download>
          Download Proof Pack
        </a>
      </div>
      <details><summary>Snapshot SHA-256</summary><code>{series.snapshot_sha256}</code></details>
    </section>
  );
}

export function SolarEvidencePanel() {
  const [station, setStation] = useState("92826");
  const [pv, setPv] = useState("15");
  const [battery, setBattery] = useState("30");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [evidence, setEvidence] = useState<Evidence>();

  function resetResult() {
    setEvidence(undefined);
    setError("");
  }

  async function compare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    resetResult();
    setBusy(true);
    try {
      const run = await api.runPack("energy_microgrid", {
        solar_benchmark: station, pv_kwp: Number(pv), battery_kwh: Number(battery),
      });
      setEvidence(readEvidence(run, station));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not run the comparison.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="solar-panel" data-testid="solar-panel">
      <summary>Solar evidence · June 2026</summary>
      <p>Compare generated sunlight with offline NOAA readings at a reference station independent of this district. Both scenarios use 65 kWh/day of simulated demand and a continuous grid connection.</p>
      <form onSubmit={compare} onChange={resetResult}>
        <fieldset disabled={busy}>
          <legend>Reference system</legend>
          <label>NOAA station
            <select data-testid="solar-station" value={station} onChange={e => setStation(e.target.value)}>
              <option value="92826">FL Everglades City 5 NE</option>
              <option value="54808">IL Champaign 9 SW</option>
            </select>
          </label>
          <div className="solar-capacity">
            <label>PV (kWp)
              <input data-testid="solar-pv" type="number" required min="0.5" max="5000" step="any"
                value={pv} onChange={e => setPv(e.target.value)} />
            </label>
            <label>Battery (kWh)
              <input data-testid="solar-battery" type="number" required min="1" max="20000" step="any"
                value={battery} onChange={e => setBattery(e.target.value)} />
            </label>
          </div>
          <button className="pill-btn primary" type="submit" data-testid="solar-run">
            {busy ? "Comparing…" : "Compare solar inputs"}
          </button>
        </fieldset>
      </form>
      <span role="status">{busy ? "Running both scenarios…" : evidence ? "Comparison ready" : ""}</span>
      {error && <p data-testid="solar-error" role="alert">{error}</p>}
      {evidence && <SolarResult evidence={evidence} />}
    </details>
  );
}

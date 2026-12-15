import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { PackRunResult } from "../types";

interface TideReplay {
  station: { id: string; name: string };
  datum: string;
  fit_start_utc: string;
  fit_end_utc: string;
  holdout_start_utc: string;
  holdout_end_utc: string;
  fit_hours: number;
  holdout_hours: number;
  interval_hours: number;
  measured_m: number[];
  model_m: number[];
  noaa_prediction_m: number[];
  sources: { holdout: { url: string }; noaa_prediction: { url: string } };
}

function TideTrace({ replay, hour }: { replay: TideReplay; hour: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    const { width, height } = context.canvas;
    const traces = [
      { values: replay.noaa_prediction_m, color: "#a89dde" },
      { values: replay.model_m, color: "#e6a857" },
      { values: replay.measured_m, color: "#75d8ca" },
    ];
    const all = traces.flatMap(({ values }) => values);
    const min = Math.min(...all);
    const span = Math.max(...all) - min || 1;
    const x = (i: number) => 8 + i * (width - 16) / (replay.holdout_hours - 1);
    const y = (value: number) => height - 8 - (value - min) * (height - 16) / span;
    context.clearRect(0, 0, width, height);
    context.lineWidth = 1;
    context.strokeStyle = "#334344";
    context.beginPath();
    context.moveTo(8, y(0));
    context.lineTo(width - 8, y(0));
    context.stroke();
    for (const { values, color } of traces) {
      context.beginPath();
      context.strokeStyle = color;
      context.lineWidth = 2;
      values.forEach((value, i) => i === 0 ? context.moveTo(x(i), y(value)) : context.lineTo(x(i), y(value)));
      context.stroke();
    }
    context.beginPath();
    context.strokeStyle = "#e9dbc3";
    context.lineWidth = 1;
    context.moveTo(x(hour), 4);
    context.lineTo(x(hour), height - 4);
    context.stroke();
  }, [replay, hour]);

  return <canvas ref={canvas} width={580} height={128} aria-hidden="true" style={{ width: "100%", display: "block" }} />;
}

export function CoastalTideReplayPanel({
  onTideLevelChange,
}: {
  onTideLevelChange?: (levelM: number | null) => void;
} = {}) {
  const [result, setResult] = useState<PackRunResult | null>(null);
  const [hour, setHour] = useState(0);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const replay = result?.series.tide_replay as TideReplay | undefined;
  const onTideChangeRef = useRef(onTideLevelChange);
  onTideChangeRef.current = onTideLevelChange;
  useEffect(() => {
    onTideChangeRef.current?.(replay ? replay.measured_m[hour] : null);
  }, [replay, hour]);
  useEffect(() => () => onTideChangeRef.current?.(null), []);
  const hourUtc = replay && new Date(Date.parse(`${replay.holdout_start_utc}T00:00:00Z`) +
    hour * replay.interval_hours * 3_600_000).toISOString().slice(0, 16).replace("T", " ") + " UTC";

  const run = async () => {
    setRunning(true);
    setError("");
    try {
      const next = await api.runPack("coastal_tide_replay", {});
      if (!next.envelope_inside || next.checks.some(({ passed }) => !passed) || !next.series.tide_replay) {
        setError("This replay did not pass its verification checks.");
        return;
      }
      setHour(0);
      setResult(next);
    } catch {
      setError("The tide replay could not load. Try running it again.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <details data-testid="coastal-tide-replay" style={{ marginTop: 8 }}>
      <summary style={{ color: "var(--ymir-cyan)", cursor: "pointer" }}>San Francisco tide gauge replay</summary>
      <div style={{ margin: "4px 0" }}>NOAA gauge 9414290 · Historical water levels relative to station mean sea level</div>
      <button className="pill-btn" disabled={running} onClick={() => void run()}>
        {running ? "Running replay…" : result ? "Run again" : "Run tide replay"}
      </button>
      {error && <div role="alert" style={{ color: "var(--ymir-amber)" }}>{error}</div>}
      {result && replay && (
        <div style={{ marginTop: 6 }}>
          <div>{replay.fit_hours} fit hours · {replay.fit_start_utc} to {replay.fit_end_utc}</div>
          <div>{replay.holdout_hours} test hours · {replay.holdout_start_utc} to {replay.holdout_end_utc} UTC</div>
          <TideTrace replay={replay} hour={hour} />
          <label style={{ display: "block" }}>
            {hourUtc}
            <input
              aria-label="Tide replay hour"
              type="range"
              min={0}
              max={replay.holdout_hours - 1}
              value={hour}
              onChange={(event) => setHour(Number(event.target.value))}
              style={{ width: "100%" }}
            />
          </label>
          <div style={{ color: "#75d8ca" }}>Verified gauge · {replay.measured_m[hour].toFixed(3)} m</div>
          <div style={{ color: "#e6a857" }}>Ymir fit · {replay.model_m[hour].toFixed(3)} m</div>
          <div style={{ color: "#a89dde" }}>NOAA prediction · {replay.noaa_prediction_m[hour].toFixed(3)} m</div>
          <div style={{ marginTop: 4 }}>
            Ymir hourly RMSE · {result.claims[1].quantity.value.toFixed(3)} ± {result.claims[1].quantity.uncertainty.toFixed(3)} m
          </div>
          <div>NOAA hourly RMSE · {result.claims[4].quantity.value.toFixed(3)} ± {result.claims[4].quantity.uncertainty.toFixed(3)} m</div>
          <div>± day-block jackknife standard error</div>
          <div>Ymir test-window 95th percentile absolute error · {result.claims[3].quantity.value.toFixed(3)} m</div>
          <p style={{ margin: "4px 0" }}>Gauge readings and errors apply to this station and window. The terrain uses its own vertical reference.</p>
          <div className="tide-replay-links">
            <a href={replay.sources.holdout.url} target="_blank" rel="noreferrer">Verified data</a>
            <a href={replay.sources.noaa_prediction.url} target="_blank" rel="noreferrer">NOAA predictions</a>
            <a href={`/api/proofpack/${encodeURIComponent(result.run_id)}/json`} target="_blank" rel="noreferrer">Proof Pack</a>
          </div>
        </div>
      )}
    </details>
  );
}

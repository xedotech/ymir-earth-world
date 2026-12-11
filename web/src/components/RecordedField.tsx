import { useState } from "react";
import type { PackRunResult } from "../types";

const PACK = "electromagnetics";
const VERSION = "ymir-em-fdtd-v1";
const CAPTURE_INDEXES = [70, 120, 170, 215] as const;

export function matchesFieldInputs(report: PackRunResult, frequency: number, eps: number) {
  return report.pack_id === PACK &&
    Number.isFinite(frequency) && Number.isFinite(eps) &&
    report.inputs.frequency_GHz === frequency && report.inputs.dielectric_eps_r === eps;
}

function capture(report: PackRunResult) {
  const hex = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
  if (report.pack_id !== PACK || !hex(report.inputs_sha256) || !hex(report.outputs_sha256) ||
      report.run_id !== `run_electrom_${report.inputs_sha256.slice(0, 10)}` || !report.envelope_inside ||
      !Array.isArray(report.checks) ||
      !report.checks.some((c) => c?.name === "fdtd_courant_stability" && c.passed === true) ||
      !report.claims.length || !report.claims.every((c) =>
        c.run_id === report.run_id && c.provenance?.pack_id === PACK &&
        c.provenance.solver_version === VERSION &&
        c.provenance.inputs_sha256 === report.inputs_sha256 &&
        c.provenance.outputs_sha256 === report.outputs_sha256)) return null;
  const { fdtd_z_cells: cells, fdtd_snapshots: frames, fdtd_ez_final: last } = report.series;
  if (!Array.isArray(cells) || cells.length !== 80 || !cells.every((x, i) => x === 2 * i) ||
      !Array.isArray(frames) || frames.length !== CAPTURE_INDEXES.length ||
      !frames.every((f) => Array.isArray(f) && f.length === 80 &&
        f.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 5)) ||
      !Array.isArray(last) || last.length !== 80 ||
      !last.every((v, i) => v === frames[3][i])) return null;
  return { cells: cells as number[], frames: frames as number[][] };
}

export function RecordedField({ report }: { report: PackRunResult }) {
  const [frame, setFrame] = useState(3);
  const [sample, setSample] = useState(45);
  const recording = capture(report);
  if (!recording) return <p className="card">No compatible field frames for this run.</p>;
  const { cells, frames } = recording;
  // All time slices in the same run share the same symmetric y scale.
  const limit = Math.max(0.0001, ...frames.flat().map(Math.abs));
  const x = (cell: number) => 32 + (cell / 158) * 272;
  const y = (value: number) => 61 - (value / limit) * 47;
  const polyline = cells.map((cell, i) => `${x(cell).toFixed(4)},${y(frames[frame][i]).toFixed(4)}`).join(" ");
  const cell = cells[sample];
  const value = frames[frame][sample];
  return (
    <section className="card" aria-label="Recorded field frames" data-field-run={report.run_id}
      data-field-inputs={report.inputs_sha256} data-field-outputs={report.outputs_sha256}>
      <div className="card-title"><span>1D Maxwell FDTD Electric Field E_z (Dielectric Slab)</span></div>
      <p style={{ fontSize: 11 }}>Four captured model frames, not a measured field or the 3D illustration.</p>
      <div className="control-row">
        <div className="control-label"><span>Capture index</span><strong>{CAPTURE_INDEXES[frame]}</strong></div>
        <input type="range" min={0} max={3} step={1} value={frame} aria-label="Field frame"
          aria-valuetext={`Capture index ${CAPTURE_INDEXES[frame]}`}
          onChange={(e) => setFrame(Number(e.target.value))} />
      </div>
      <svg viewBox="0 0 320 132" width="100%" role="img" aria-label={`Modeled field at index ${CAPTURE_INDEXES[frame]}`}>
        <rect x={x(90)} y={14} width={x(125) - x(90)} height={94} fill="#d48a28" opacity={0.12} />
        <path d="M32 61H304" stroke="currentColor" opacity={0.4} strokeDasharray="4 3" />
        <polyline points={polyline} fill="none" stroke="#d48a28" strokeWidth={2} strokeLinejoin="round" />
        <circle cx={x(cell)} cy={y(value)} r={3} fill="#4fd1e0" />
        <g fill="currentColor" fontSize={9}>
          <text x={28} y={17} textAnchor="end">+{limit.toFixed(2)}</text>
          <text x={28} y={111} textAnchor="end">−{limit.toFixed(2)}</text>
          <text x={32} y={125}>0</text>
          <text x={304} y={125} textAnchor="end">158 · cell</text>
        </g>
      </svg>
      <div className="control-row">
        <div className="control-label"><span>Cell {cell}</span><strong data-testid="field-sample">{value.toFixed(4)}</strong></div>
        <input type="range" min={0} max={79} step={1} value={sample} aria-label="Field cell"
          aria-valuetext={`Cell ${cell}`} onChange={(e) => setSample(Number(e.target.value))} />
      </div>
      <p style={{ fontSize: 11 }}>Shading: dielectric cells 90–124. Vertical scale: model amplitude.
        The grid uses a fixed pulse and zeroed end cells; the carrier frequency applies to the separate RF calculations.</p>
    </section>
  );
}

import React from "react";

interface LineChartProps {
  title: string;
  xData: number[];
  series: Array<{ label: string; values: number[]; color: string }>;
  xLabel?: string;
  yUnit?: string;
  markerX?: number;
}

export const MiniLineChart: React.FC<LineChartProps> = ({
  title,
  xData,
  series,
  xLabel = "",
  yUnit = "",
  markerX,
}) => {
  const w = 320;
  const h = 132;
  const padL = 38;
  const padR = 10;
  const padT = 10;
  const padB = 22;

  const allY = series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
  const minY = allY.length ? Math.min(...allY) : 0;
  const maxY = allY.length ? Math.max(...allY) : 1;
  const spanY = Math.max(maxY - minY, 1e-6);

  const minX = xData.length ? Math.min(...xData) : 0;
  const maxX = xData.length ? Math.max(...xData) : 1;
  const spanX = Math.max(maxX - minX, 1e-6);

  const toX = (x: number) => padL + ((x - minX) / spanX) * (w - padL - padR);
  const toY = (y: number) => h - padB - ((y - minY) / spanY) * (h - padT - padB);

  return (
    <div className="card">
      <div className="card-title">
        <span>{title}</span>
        <span className="font-mono" style={{ color: "var(--ymir-cream-dim)", fontSize: 10 }}>
          {yUnit}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} style={{ width: "100%", height: "auto", display: "block" }}>
        {[0, 0.5, 1].map((f) => {
          const yVal = minY + f * spanY;
          const py = toY(yVal);
          return (
            <g key={f}>
              <line
                x1={padL}
                y1={py}
                x2={w - padR}
                y2={py}
                stroke="rgba(249,240,224,0.1)"
                strokeDasharray="2,3"
              />
              <text x={padL - 4} y={py + 3} textAnchor="end" fontSize="9" fill="rgba(249,240,224,0.65)" className="font-mono">
                {Math.abs(yVal) >= 100 ? yVal.toFixed(0) : yVal.toFixed(1)}
              </text>
            </g>
          );
        })}

        {series.map((s) => {
          const pts = xData
            .map((x, idx) => {
              const y = s.values[idx];
              if (y === undefined || !Number.isFinite(y)) return null;
              return `${toX(x).toFixed(1)},${toY(y).toFixed(1)}`;
            })
            .filter(Boolean)
            .join(" ");
          return (
            <polyline
              key={s.label}
              fill="none"
              stroke={s.color}
              strokeWidth="2"
              strokeLinejoin="round"
              points={pts}
            />
          );
        })}

        {markerX !== undefined && (
          <line
            x1={toX(Math.min(maxX, Math.max(minX, markerX)))}
            y1={padT}
            x2={toX(Math.min(maxX, Math.max(minX, markerX)))}
            y2={h - padB}
            stroke="#F9F0E0"
            strokeWidth="1.4"
            strokeDasharray="3,2"
          />
        )}

        <text x={padL} y={h - 5} fontSize="9" fill="rgba(249,240,224,0.55)" className="font-mono">
          {minX.toFixed(0)} {xLabel}
        </text>
        <text x={w - padR} y={h - 5} textAnchor="end" fontSize="9" fill="rgba(249,240,224,0.55)" className="font-mono">
          {maxX.toFixed(0)} {xLabel}
        </text>
      </svg>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 4 }}>
        {series.map((s) => (
          <span key={s.label} style={{ fontSize: 10, color: s.color, display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span style={{ width: 8, height: 2, background: s.color, display: "inline-block" }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
};

export const WaferDieMap: React.FC<{ grid: number[][] }> = ({ grid }) => {
  return (
    <div className="card">
      <div className="card-title">
        <span>300 mm Wafer Yield Map</span>
        <span style={{ fontSize: 10, color: "var(--ymir-green)" }}>GREEN = GOOD · RED = STOCHASTIC DEFECT</span>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: `repeat(${grid[0]?.length || 11}, 1fr)`, gap: 2, maxWidth: 190, margin: "4px auto" }}>
        {grid.flatMap((row, r) =>
          row.map((cell, c) => (
            <div
              key={`${r}-${c}`}
              style={{
                aspectRatio: "1",
                borderRadius: 2,
                background:
                  cell === -1
                    ? "transparent"
                    : cell === 1
                    ? "rgba(52, 211, 153, 0.8)"
                    : "rgba(248, 113, 113, 0.85)",
              }}
            />
          ))
        )}
      </div>
    </div>
  );
};

function thermalColor(t: number): string {
  const x = Math.max(0, Math.min(1, t));
  if (x < 0.33) {
    const k = x / 0.33;
    const r = Math.round(14 + k * 25);
    const g = Math.round(24 + k * 140);
    const b = Math.round(62 + k * 155);
    return `rgb(${r},${g},${b})`;
  }
  if (x < 0.66) {
    const k = (x - 0.33) / 0.33;
    const r = Math.round(39 + k * 195);
    const g = Math.round(164 - k * 20);
    const b = Math.round(217 - k * 175);
    return `rgb(${r},${g},${b})`;
  }
  const k = (x - 0.66) / 0.34;
  const r = Math.round(234 + k * 21);
  const g = Math.round(144 + k * 90);
  const b = Math.round(42 + k * 130);
  return `rgb(${r},${g},${b})`;
}

export const FieldHeatmap2D: React.FC<{ title: string; grid: number[][]; unit: string }> = ({
  title,
  grid,
  unit,
}) => {
  const rows = grid.length;
  const cols = grid[0]?.length || 1;
  const flat = grid.flat().filter((v) => Number.isFinite(v));
  const minVal = flat.length ? Math.min(...flat) : 0;
  const maxVal = flat.length ? Math.max(...flat) : 1;
  const span = Math.max(maxVal - minVal, 1e-9);

  return (
    <div className="card">
      <div className="card-title">
        <span>{title}</span>
        <span className="font-mono" style={{ color: "var(--ymir-cyan)", fontSize: 10 }}>
          {unit}
        </span>
      </div>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, 1fr)`,
          gap: 0,
          borderRadius: 6,
          overflow: "hidden",
          border: "1px solid rgba(212, 138, 40, 0.3)",
          aspectRatio: `${cols} / ${Math.max(rows, 1)}`,
          maxHeight: 155,
          width: "100%",
        }}
      >
        {grid.flatMap((row, r) =>
          row.map((val, c) => (
            <div
              key={`${r}-${c}`}
              style={{ background: thermalColor((val - minVal) / span), width: "100%", height: "100%" }}
            />
          ))
        )}
      </div>
      <div className="font-mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 10, color: "var(--ymir-cream-dim)", marginTop: 5 }}>
        <span>min {minVal.toFixed(3)} {unit}</span>
        <span>max {maxVal.toFixed(3)} {unit}</span>
      </div>
    </div>
  );
};

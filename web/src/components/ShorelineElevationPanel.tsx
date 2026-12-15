import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import raster from "../data/sf_embarcadero_elevation.json";

const rasterUrl = new URL("../data/sf_embarcadero_elevation.f32", import.meta.url);
const [rows, columns] = raster.shape;
const [west, dx, , north, , dy] = raster.geotransform;
const span = raster.maximum_m - raster.minimum_m;
const ocean = raster.source_open_water;
const mapAspect = columns * dx * Math.cos((north + rows * dy / 2) * Math.PI / 180) / (rows * -dy);
const isTerrain = (value: number) => Number.isFinite(value) && value !== ocean && value !== raster.source_nodata;
const clampIndex = (value: number, count: number) => Math.max(0, Math.min(count - 1, value));
const arrowSteps: Record<string, readonly [number, number]> = {
  ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1],
};

function ShorelineMap({ elevations }: { elevations: Float32Array }) {
  const map = useRef<HTMLCanvasElement>(null);
  const profile = useRef<HTMLCanvasElement>(null);
  // Start on the Ferry Building plaza at the district's existing street camera anchor.
  const [{ row, column }, select] = useState({
    row: Math.floor((37.794959 - north) / dy),
    column: Math.floor((-122.39445 - west) / dx),
  });
  const elevation = elevations[row * columns + column];
  const latitude = north + (row + 0.5) * dy;
  const longitude = west + (column + 0.5) * dx;

  useEffect(() => {
    const context = map.current?.getContext("2d");
    if (!context) return;
    const pixels = context.createImageData(columns, rows);
    elevations.forEach((value, index) => {
      const level = (value - raster.minimum_m) / span;
      const color = value === ocean ? [37, 80, 126] : !isTerrain(value) ? [12, 24, 34] :
        [16 + 234 * level, 111 + 105 * level, 105 + 28 * level];
      pixels.data.set([...color, 255], index * 4);
    });
    context.putImageData(pixels, 0, 0);
  }, [elevations]);

  useEffect(() => {
    const context = profile.current?.getContext("2d");
    if (!context) return;
    const { width, height } = context.canvas;
    const cellWidth = width / columns;
    const y = (value: number) => 5 + (raster.maximum_m - value) * (height - 12) / span;
    context.clearRect(0, 0, width, height);
    context.fillStyle = "#44545c";
    context.fillRect(0, y(0), width, 1);
    context.fillStyle = "#25507e";
    context.strokeStyle = "#9fe1bf";
    context.lineWidth = 1.6;
    context.beginPath();
    let adjacentTerrain = false;
    for (let index = 0; index < columns; index += 1) {
      const value = elevations[row * columns + index];
      const terrain = isTerrain(value);
      if (terrain && adjacentTerrain) context.lineTo((index + 0.5) * cellWidth, y(value));
      else if (terrain) context.moveTo((index + 0.5) * cellWidth, y(value));
      if (value === ocean) context.fillRect(index * cellWidth, height - 5, cellWidth + 0.4, 5);
      adjacentTerrain = terrain;
    }
    context.stroke();
    context.fillStyle = "#f5e2b5";
    context.fillRect((column + 0.5) * cellWidth, 0, 1, height);
  }, [elevations, row, column]);

  function moveCell(event: KeyboardEvent<HTMLCanvasElement>) {
    const step = arrowSteps[event.key];
    if (!step) return;
    event.preventDefault();
    event.stopPropagation();
    const size = event.shiftKey ? 10 : 1;
    select((cell) => ({
      row: clampIndex(cell.row + step[0] * size, rows),
      column: clampIndex(cell.column + step[1] * size, columns),
    }));
  }

  return (
    <div className="shoreline-sampling">
      <div className="shoreline-map" style={{ aspectRatio: mapAspect }}>
        <canvas ref={map} data-testid="shoreline-map" width={columns} height={rows} tabIndex={0}
          aria-label="Shoreline map. Click or use arrow keys to sample terrain."
          onKeyDown={moveCell}
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            select({
              row: clampIndex(Math.floor((event.clientY - rect.top) * rows / rect.height), rows),
              column: clampIndex(Math.floor((event.clientX - rect.left) * columns / rect.width), columns),
            });
          }} />
        <span className="shoreline-north" aria-hidden="true">↑ N</span>
        <span className="shoreline-transect" aria-hidden="true" style={{ top: `${(row + 0.5) * 100 / rows}%` }} />
        <span className="shoreline-cursor" aria-hidden="true"
          style={{ left: `${(column + 0.5) * 100 / columns}%`, top: `${(row + 0.5) * 100 / rows}%` }} />
      </div>
      <div className="shoreline-sample">
        <output className="shoreline-reading" data-testid="shoreline-reading">
          <strong>{isTerrain(elevation) ? `${elevation.toFixed(2)} m NAVD88` :
            elevation === ocean ? "Open water · no depth data" : "No elevation data"}</strong>
          <span>{latitude.toFixed(6)}°, {longitude.toFixed(6)}°</span>
          <span>{raster.horizontal_datum}</span>
        </output>
        <div className="shoreline-profile-labels"><span>West</span><span>East</span></div>
        <canvas className="shoreline-profile" ref={profile} width={columns * 2} height={115}
          aria-label="Elevation along the selected row in meters NAVD88. Blue marks open water." />
        <div className="shoreline-scale">
          <span>{raster.minimum_m.toFixed(2)} m</span><span className="shoreline-gradient" aria-hidden="true" />
          <span>{raster.maximum_m.toFixed(2)} m</span><span className="shoreline-water">Open water</span>
        </div>
      </div>
    </div>
  );
}

export function ShorelineElevationPanel() {
  const [open, setOpen] = useState(false);
  const [elevations, setElevations] = useState<Float32Array>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || elevations || failed) return;
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(rasterUrl, { signal: controller.signal });
        if (!response.ok) throw new Error("Shoreline raster request failed");
        const data = new DataView(await response.arrayBuffer());
        if (data.byteLength !== rows * columns * 4) throw new Error("Shoreline raster size mismatch");
        const values = new Float32Array(rows * columns);
        for (let index = 0; index < values.length; index += 1) {
          values[index] = data.getFloat32(index * 4, true);
        }
        if (!controller.signal.aborted) setElevations(values);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [open, elevations, failed]);

  return (
    <details className="shoreline-survey" data-testid="shoreline-elevation"
      onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Shoreline elevation</summary>
      <div className="shoreline-content">
        {elevations ? <ShorelineMap elevations={elevations} /> : failed ? (
          <div role="alert">Elevation could not load.{" "}
            <button className="pill-btn" onClick={() => setFailed(false)}>Retry</button>
          </div>
        ) : <div role="status">Loading NOAA terrain…</div>}
        <div className="shoreline-source">
          <a href={raster.source.process_metadata_url} target="_blank" rel="noreferrer">NOAA coastal elevation</a>
          <span>{columns} × {rows} cells</span>
        </div>
      </div>
    </details>
  );
}

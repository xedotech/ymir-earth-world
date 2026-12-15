import type { RealEarthSiteTwin } from "../types";

function timeLabel(value?: string | null): string {
  if (!value) return "Unavailable";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : date.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

export function SiteSourceEvidence({ twin }: { twin: RealEarthSiteTwin }) {
  const span = twin.osm_query_half_span_m;
  const terrain = twin.dem;
  return (
    <details data-testid="site-source-evidence" style={{ marginTop: 5 }}>
      <summary style={{ cursor: "pointer", color: "var(--ymir-cyan)" }}>Source coverage and timing</summary>
      <div>Map source · {twin.osm_attribution ?? "Unavailable"}</div>
      {twin.osm_snapshot_utc ? (
        <div>Curated snapshot · {timeLabel(twin.osm_snapshot_utc)}</div>
      ) : (
        <>
          <div>Requested half-span · {twin.radius_m} m</div>
          <div>Map query half-span · {span == null ? "Unavailable" : `${span} m`}</div>
          {span != null && span < twin.radius_m && <div>Map data covers a smaller query area than requested.</div>}
          <div>Map database time · {timeLabel(twin.osm_data_base_utc)}</div>
        </>
      )}
      <div>Weather model time · {timeLabel(twin.weather_model_time_utc)}</div>
      {twin.weather_model_interval_s != null && <div>Weather aggregation interval · {twin.weather_model_interval_s} s</div>}
      <div>
        Terrain · {terrain ? `${twin.dem_attribution ?? "Elevation model"} · ${terrain.grid_n} × ${terrain.grid_n} samples` : "Flat fallback"}
      </div>
      <div>Site assembled · {timeLabel(twin.fetched_at_utc)}</div>
    </details>
  );
}

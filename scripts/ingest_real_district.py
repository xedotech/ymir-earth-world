"""Live district ingestion script creating validated OSM + Copernicus DEM snapshots."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from ymir.engines.district_contract import ingest_live_district_snapshot

DATA_DIR = Path(__file__).resolve().parents[1] / "src" / "ymir" / "data"

DISTRICTS_TO_INGEST = [
    {
        "district_id": "tokyo_shibuya",
        "name": "Tokyo — Shibuya Crossing & Station Valley",
        "lat": 35.6595,
        "lon": 139.7004,
        "radius_m": 300,
        "scene_notes": "Sloped rail-valley commercial district with dense high-rise station core and Dogenzaka incline.",
        "walk_route": [
            {
                "id": "wp_scramble",
                "label": "Shibuya Scramble Crossing · Hachiko Axis",
                "pos_m": [-28.0, 26.0],
                "look_m": [10.0, -8.0],
                "note": "Eye-level approach at Shibuya Scramble Crossing looking northeast toward QFRONT and Station Valley.",
            },
            {
                "id": "wp_station_west",
                "label": "Shibuya Station West Forecourt",
                "pos_m": [8.0, 12.0],
                "look_m": [42.0, -6.0],
                "note": "Between Shibuya Mark City and the elevated Yamanote/Ginza viaducts inside the valley bowl.",
            },
            {
                "id": "wp_dogenzaka_slope",
                "label": "Dogenzaka Incline Overlook",
                "pos_m": [-88.0, -18.0],
                "look_m": [-10.0, 8.0],
                "note": "Elevated slope terrain climbing west out of Shibuya Valley toward Dogenzaka.",
            },
            {
                "id": "wp_center_gai",
                "label": "Center-Gai Pedestrian Corridor",
                "pos_m": [-42.0, -48.0],
                "look_m": [-18.0, -12.0],
                "note": "High-density pedestrian street canyon feeding north from Scramble Square.",
            },
        ],
        "inspectable_stations": [
            {
                "id": "station_shibuya_microgrid",
                "name": "Shibuya Station Concourse Solar + BESS Hub",
                "short_label": "Microgrid BESS",
                "pos_m": [16.0, 8.0],
                "pack_id": "energy_microgrid",
                "spec": {
                    "location_id": "tokyo",
                    "pv_kwp": 110.0,
                    "battery_kwh": 240.0,
                    "daily_load_kwh": 340.0,
                    "chemistry": "lfp_cell",
                },
                "description": "110 kWp station-roof solar array paired with 240 kWh LFP peak-shaving battery storage under Tokyo climate load.",
                "analytics_hint": "Runs pvlib Tokyo irradiance + 720h blackout dispatch + PyBaMM LFP thermal aging.",
            },
            {
                "id": "station_shibuya_grid",
                "name": "Shibuya 66 kV Urban Substation & Feeder",
                "short_label": "Urban DC-OPF",
                "pos_m": [54.0, -14.0],
                "pack_id": "urban_grid_supply_chain",
                "spec": {
                    "location_id": "tokyo",
                    "load_growth_factor": 1.15,
                    "supply_lead_days": 14.0,
                },
                "description": "High-density rail and retail distribution feeder evaluated with HiGHS 6-bus DC-OPF & N-1 contingency.",
                "analytics_hint": "Runs SciPy HiGHS 6-bus DC Optimal Power Flow & N-1 line-trip survival.",
            },
            {
                "id": "station_shibuya_fea",
                "name": "Shibuya Skybridge Steel Truss Bracket (Q4 FEM)",
                "short_label": "Structural FEA",
                "pos_m": [-20.0, 4.0],
                "pack_id": "structural_fea_2d",
                "spec": {
                    "material_id": "steel_304",
                    "length_m": 4.5,
                    "height_m": 0.48,
                    "thickness_m": 0.14,
                    "tip_load_N": 65000.0,
                },
                "description": "4.5 m steel-304 pedestrian concourse canopy cantilever verified with 2D plane-stress Q4 finite elements.",
                "analytics_hint": "Runs SciPy Q4 Selective Reduced Integration FEM & Timoshenko benchmark.",
            },
        ],
    },
    {
        "district_id": "lagos_victoria_island",
        "name": "Lagos — Victoria Island Coastal District",
        "lat": 6.4302,
        "lon": 3.4196,
        "radius_m": 320,
        "scene_notes": "Low-elevation tropical Atlantic coastal commercial corridor with mixed OSM height-tag sparsity.",
        "walk_route": [
            {
                "id": "wp_ahmadu_bello",
                "label": "Ahmadu Bello Way Coastal Boulevard",
                "pos_m": [-42.0, 28.0],
                "look_m": [14.0, -4.0],
                "note": "Eye-level approach along Ahmadu Bello Way facing coastal commercial towers.",
            },
            {
                "id": "wp_adeola_odeku",
                "label": "Adeola Odeku Commercial Junction",
                "pos_m": [12.0, -10.0],
                "look_m": [62.0, -32.0],
                "note": "Crossing the commercial avenue beside Victoria Island substations and office blocks.",
            },
            {
                "id": "wp_atlantic_edge",
                "label": "Bar Beach Waterfront Promenade",
                "pos_m": [-60.0, 74.0],
                "look_m": [20.0, 12.0],
                "note": "Atlantic shoreline margin looking north toward Victoria Island solar microgrid & feeders.",
            },
            {
                "id": "wp_vi_midrise",
                "label": "Victoria Island Midtown Grid Hub",
                "pos_m": [54.0, 18.0],
                "look_m": [-8.0, 22.0],
                "note": "Looking west across rooftop-solar commercial blocks & utility-backed LFP battery hub.",
            },
        ],
        "inspectable_stations": [
            {
                "id": "station_vi_microgrid",
                "name": "Victoria Island Coastal Solar + LFP Microgrid",
                "short_label": "Microgrid BESS",
                "pos_m": [-14.0, 16.0],
                "pack_id": "energy_microgrid",
                "spec": {
                    "location_id": "lagos",
                    "pv_kwp": 95.0,
                    "battery_kwh": 220.0,
                    "daily_load_kwh": 310.0,
                    "chemistry": "lfp_cell",
                },
                "description": "95 kWp commercial solar canopy + 220 kWh LFP bank evaluated against Lagos grid intermittency & heat.",
                "analytics_hint": "Runs pvlib tropical irradiance + 720h diesel-offset dispatch.",
            },
            {
                "id": "station_vi_battery",
                "name": "31°C Tropical Enclosure Battery Aging Node",
                "short_label": "Battery Ageing",
                "pos_m": [22.0, 14.0],
                "pack_id": "battery_electrochem",
                "spec": {
                    "chemistry": "lfp_cell",
                    "ambient_temp_C": 31.0,
                    "c_rate": 0.5,
                    "daily_cycles": 1.2,
                    "dod_pct": 80.0,
                    "pack_capacity_kwh": 220.0,
                },
                "description": "220 kWh LFP bank electrochemical & Arrhenius thermal degradation check under humid 31°C ambient load.",
                "analytics_hint": "Runs PyBaMM Marquis2019 SPM + multi-year SEI ageing envelope check.",
            },
            {
                "id": "station_vi_grid",
                "name": "Victoria Island 11 kV Primary Feeder & Supply Node",
                "short_label": "Urban DC-OPF",
                "pos_m": [48.0, -18.0],
                "pack_id": "urban_grid_supply_chain",
                "spec": {
                    "location_id": "lagos",
                    "load_growth_factor": 1.18,
                    "supply_lead_days": 28.0,
                },
                "description": "Metropolitan 6-bus DC-OPF dispatch & imported switchgear spare-parts lead-time resilience check.",
                "analytics_hint": "Runs HiGHS DC-OPF, N-1 contingency & Bullwhip stockout probability.",
            },
        ],
    },
]


def main() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    force = "--force" in sys.argv[1:]
    for idx, cfg in enumerate(DISTRICTS_TO_INGEST):
        out_path = DATA_DIR / f"{cfg['district_id']}_district.json"
        if out_path.exists() and not force:
            print(f"{cfg['district_id']}: already ingested -> {out_path}")
            continue
        if idx > 0:
            time.sleep(2.0)
        snap = ingest_live_district_snapshot(**cfg)
        out_path.write_text(json.dumps(snap, separators=(",", ":")), encoding="utf-8")
        elevs = [v for row in snap["dem"]["elevation_m"] for v in row]
        print(
            f"{cfg['district_id']}: {snap['building_count']} buildings, "
            f"{snap['road_count']} roads, {len(snap['trees'])} trees, "
            f"DEM [{min(elevs):.1f}..{max(elevs):.1f}] m -> {out_path}"
        )


if __name__ == "__main__":
    main()

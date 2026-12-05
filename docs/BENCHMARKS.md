# Ymir World Hardware & Runtime Benchmarks

This log records direct live measurements observed on `http://127.0.0.1:8000/` (production Vite build `index-faWhx2jF.js`, zero console/page errors) alongside documented visual-target gaps required by [WORLD_SCOPE.md](WORLD_SCOPE.md).

## 1. Live WebGL2 Viewport Measurements (Observed HUD Telemetry)

- **Host environment**: Windows workstation, headless WebView Chromium WebGL2 viewport (`http://127.0.0.1:8000/`, localhost OSM Fallback mode with instanced urban streetlamps, dynamic weather particles, AI traffic with EV yielding/collision, and real OSM+DEM geometry).
- **Measurement scope note**: The isolated browser worker cannot evaluate `window` JS directly, so `rendererName`, `avgFps`, `p1LowFps`, and `triangles` were not emitted to the DOM; the table below reports exact instantaneous DOM/HUD counters (`fps`, `frameTimeMs`, `drawCalls`, `buildingCount`, `roadCount`) observed directly after ~2 seconds settle per view.

| Scene / Workload | Geometry Loaded | Observed FPS | Frame Time | Draw Calls | Live Console Errors |
| --- | --- | --- | --- | --- | --- |
| **San Francisco — Embarcadero (`sf_embarcadero`, Day Walk)** | `143` building parts, `162` streets, `184` trees, Bay water + Ferry Nave | `38.1 FPS` (`38.3 FPS` peak read) | `26.2 ms` (`26.1 ms` peak read) | `204 DC` | `0` |
| **London — South Bank (`london_southbank`, Night EV Drive + Rain)** | `200` building parts, `152` streets, `180` trees, Night streetlamps + EV headlights | `48.1 FPS` | `20.8 ms` | `37 DC` | `0` |
| **São Paulo — Avenida Paulista (`osm_405790162` 59 m Sky-Lobby, Day)** | `200` building parts, `91` streets, `36` trees, Panoramic curtain-glass interior | `40.5 FPS` (`49 FPS` peak read) | `24.7 ms` (`20.4 ms` peak read) | `46 DC` | `0` |

## 2. Live Physics Solver Response Times (API `/api/packs/*/run`)

Observed on the same localhost `uvicorn` backend:
- **Aerodynamics & Brayton Cycle (`aerodynamics_thermo`, Sydney Aero Rig)**: `5.96 ms` (`5/5 VERIFIED`)
- **Electromagnetics 1D Yee FDTD + Friis (`electromagnetics`, London 5G Mast)**: `9.22 ms` (`5/5 VERIFIED`)
- **Microgrid PV + LFP BESS (`energy_microgrid`, São Paulo 59 m tower 3D raycast)**: `85.75 ms` (`6/6 VERIFIED`)
- **Cardiopulmonary & ISO 9920 Thermoregulation (`human_physiology_cardio`, London Cardio Pod)**: `99.74 ms` (`6/6 VERIFIED`)
- **2D Plane-Stress Q4 FEA (`structural_fea_2d`, Ti-6Al-4V vs C40 Concrete on São Paulo tower)**: `145.31 ms` (`Ti-6Al-4V`, `5/5 VERIFIED`) and `170.61 ms` (`C40 Reinforced Concrete`, `5/5 VERIFIED`)

## 3. Comparison Against Stated Visual Target (`WORLD_SCOPE.md`)

- **What holds**: Real 1:1 metric OSM + Copernicus DEM geometry sustains `38–48 FPS` (`20.8–26.2 ms`) with instanced draw-call batching (`37–204 DC`), dynamic day/dusk/night lighting, instanced road streetlamps, wet asphalt reflection modulation under rain, animated pedestrians/traffic with EV yielding & collision, and real-time Sky-Lobby interior rendering.
- **Explicit gap vs. GTA VI / AAA reference**: Browser WebGL2 on CPU/integrated workstation graphics cannot run path-traced global illumination, Nanite micropolygon foliage/meshes, hardware ray-traced reflections, or multi-gigabyte scanned photogrammetry interiors at `60+ FPS`. Achieving AAA photorealism exceeding GTA VI requires pairing Ymir's verified solver/ledger API (`src/ymir/`) with a native GPU client (such as **Unreal Engine 5 + Cesium for Unreal** on a discrete RTX-class GPU).

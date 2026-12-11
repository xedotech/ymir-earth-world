# Real District renderer lifecycle

The fallback Three.js viewport retains one WebGL renderer and canvas while moving among districts. Each district still owns and tears down its scene, controls, callbacks, lights and render resources. Exiting Real District releases the retained context; entering it again creates a new one. Cesium and other scene renderers are not pooled. Recording stops when its scene goes away; callers awaiting a capture get the old capture's final result rather than the state of the next district.

## Reproduce

Build the frontend (`cd web && npm ci && npm run build`) and run the normal Ymir API on a loopback address. Use a Python environment with Playwright and a compatible Chromium executable. From the repository root:

```sh
python web/scripts/smoke_district_lifecycle.py \
  --api http://127.0.0.1:8000 --chromium /path/to/chromium \
  --reuse --max-retired 0 --capture
python web/scripts/smoke_district_lifecycle.py \
  --api http://127.0.0.1:8000 --chromium /path/to/chromium \
  --reuse --max-retired 0 --capture-ui
```

For a paired comparison, pass `--dist` for the baseline production frontend and omit the candidate-only flags. Alternate run order and compare medians of the eight switch observations, excluding startup and capture. The fixture checks that each render batch belongs to the new scene, fingerprints the real loopback API district data and tracks attached/detached WebGL contexts without retaining them. The separate `smoke_beam_portability.py` checks edit, solver results, context-bound downloads and stale-state clearing.

Times are click-to-observed draw calls in software-rendered Chromium, not display latency, steady-state FPS or hardware memory use. Coverage is four curated districts, not all geographic data, native Android, VR or field-validated simulation.

## Observed results

| Counterbalanced pass | Baseline median | Reuse median | Baseline slowest | Reuse slowest |
| --- | ---: | ---: | ---: | ---: |
| Baseline then reuse | 4.22 s | 3.46 s | 5.83 s | 7.01 s |
| Reuse then baseline | 4.38 s | 4.16 s | 5.35 s | 7.27 s |

All four district-payload fingerprints matched in both pairs. After eight switches, the two baseline runs each had eight reachable detached live contexts; both reuse runs had one attached context and none detached. Browser capture finalized on switch, and entering Globe released the district context. The recording UI produced a local WebM download and returned to its idle state. The median passed the no-material-regression gate, but the worst observed switches were slower. These small samples do not estimate tail percentiles.

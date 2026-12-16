# Comparing generated sunlight with NOAA observations

Open **Solar evidence · June 2026** in the district panel. Select a reference station, set PV and battery size and run the comparison. Move the hour slider to inspect either trace. The End key selects the final UTC hour. Download the Proof Pack before changing equipment. The selector is independent of the district map.

## What changed in the reference runs

For each station, Ymir ran the same 15 kWp modeled array, 30 kWh battery, 65 kWh/day repeating demand and continuously available grid with two sunlight inputs. The first uses the existing generated sunlight. The second uses the full month of measured global horizontal irradiance (GHI). These are separate scenarios at each station. No station represents a specific customer installation.

| June 2026 UTC | Everglades City 5 NE, Florida | Champaign 9 SW, Illinois |
| --- | ---: | ---: |
| Hours with good NOAA solar flags | 720 | 720 |
| Observed horizontal solar energy, kWh/m² | 161.971 | 159.328 |
| Hourly GHI mean absolute error, W/m² | 99.81 | 101.70 |
| Generated sunlight energy bias | +17.27% | +26.71% |
| Modeled PV with generated sunlight, kWh | 2,402.79 | 2,675.98 |
| Modeled PV with observed sunlight, kWh | 2,055.70 | 2,121.96 |
| Modeled imports with generated sunlight, kWh | 299.20 | 212.68 |
| Modeled imports with observed sunlight, kWh | 479.26 | 438.75 |

Generated sunlight understated the simulated need for imported electricity in both comparisons. Treat any equipment choice based on generated sunlight as a scenario. For investment or commissioning, obtain site measurements and validate grid and PV flows separately. No performance or financial guarantee follows from these runs.

## Measurement boundaries

The [NOAA hourly product documentation](https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/README.txt) describes end-labeled observations and the radiation quality flag. Each UTC hour starting June 1 at 00:00 through June 30 at 23:00 uses the next hour's end stamp. Only good quality, nonnegative SOLARAD records are included. A missing, flagged, duplicate, shifted or out-of-order record rejects the window. The app contains a pinned extract of [Everglades City](https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/2026/CRNH0203-2026-FL_Everglades_City_5_NE.txt) and [Champaign](https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/2026/CRNH0203-2026-IL_Champaign_9_SW.txt) with [station coordinates and elevations](https://www.ncei.noaa.gov/access/crn/station-listing). Station selection depended on coverage. These sites and this month do not establish global or seasonal accuracy.

The existing dispatch uses a solar estimate at the start of each hour as the hourly value. NOAA reports a mean over the hour. The error includes both sampling and weather differences. Signed energy bias is the sum of generated minus measured values divided by the measured sum, expressed as a percentage. The default synthetic cloud modulation remains in the generated reference. The separate extreme-weather stress scenario is disabled.

A horizontal array is assumed. Temperature, wind, soiling and demand use the existing scenario assumptions. Both runs share storage, charge priority, thermal model and grid schedule. The measured-input run bypasses the generated cloud multiplier. Only sunlight was measured. No PV, import or storage observations enter this experiment. Results remain **NOT_YET_CALIBRATED**.

Two additional dispatches shift all observed GHI readings by one reported unit (1 W/m²) up and down, floored at zero. The displayed ± term is the largest absolute metric change from these perturbations. Generated-only metrics stay fixed. This is a deterministic sensitivity exercise. It excludes instrument uncertainty, structural error and other input uncertainty.

## Reproduction

Run `python scripts/pin_solar_observations.py candidate.json` in the checkout to download the two annual records and build a separate candidate. Compare its SHA-256 with the bundled snapshot and retain the original if NOAA revises the record. June source windows are hashed as the 720 original ASCII rows in UTC order with LF endings and a final LF. The extract digest is `d658a081ab8a38b79734f0a9e60571e2e0f270cbe8ac5fe4d80f821cbb1a4ae6`.

Use `uv run ymir verify <proof.json>` with the matching release and snapshot to recompute the claims. The snapshot ships with Ymir and is referenced by digest in each proof. Running `uv run --locked --with playwright==1.58.0 python scripts/check_solar_evidence.py <new-folder>` against a production web build downloads and independently checks both UI proofs in a temporary workspace.

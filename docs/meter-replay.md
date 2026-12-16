# Offline meter replay

## What the result means

A single continuously connected site can test how well a fixed self-consumption battery model reproduces metered grid imports given observed demand and PV. The user chooses the manifest before inspecting the holdout. A separate dated copy is necessary to demonstrate the timing of this choice. No automatic fitting or blind holdout enforcement is provided. All outputs remain **NOT_YET_CALIBRATED**.

Use the T1 desktop session, open Meter replay under the district controls and run the synthetic example. The district provides navigation only. Coordinates, regional weather and proposed charging plans do not enter this calculation. The two downloadable files are examples for a separate, fictional site.

## Pilot intake

Get written rights covering the export and derived totals and assign an independent reviewer. Keep the authorization, permitted uses and expiry, time zone, metering boundaries, channel origins, calibration records, operating history, nameplate, usable energy and overrides separately. Only a pseudonym belongs in the CSV. Do not send identities, keys, patient data or free text.

- Provide 28 consecutive UTC days at midnight start, fixed 15 or 60 minute cadence. Use the sample headers exactly. All energy channels are nonnegative AC kWh over the following interval. SoC is percent at the opening of each interval. Explicit zeros represent absent PV or EV. Grid availability must be 1 and quality must be ok. No interpolation or exclusions. Maximum CSV size is 1 MiB.
- Use the JSON template, up to 16 KiB. Keep the self_consumption policy, supply a revision token and set source to operator for authorized site files. Enter battery nameplate in kWh, AC limits in kW, efficiencies as fractions and min/max SoC in percent. The usable range is nameplate times the difference between these percentages divided by 100. Use the largest documented absolute interval error across the seven energy channels and the SoC meter error in percentage points. Zero means exact and needs justification.
- Reject grid-derived demand and PV inputs. Reject overrides, outages, maintenance or dispatch changes. Confirm these facts independently before checking the box. Flags cannot prove an operator declaration. The AC balance permits the sum of the seven stated error bounds plus numerical tolerance. The adapter also checks measured battery power and SoC limits. It cannot detect all time shifts or hidden dependencies.
- Use days 1–14 for configuration and source checks. Replay days 15–28 using only opening SoC, independently measured non-EV load, measured EV consumption and AC solar. Model each native interval, charge on surplus subject to the charge power and remaining room, discharge on deficit subject to power and reserve. Divide discharged AC energy by discharge efficiency and multiply charging energy by charge efficiency for the storage update. Export leftover surplus. Import any remaining demand. No idle loss, battery aging or demand response.
- Sum intervals to hourly energy and divide by one hour. Compare to the maximum hourly average import over the entire window, total import, hourly mean absolute error and start-of-hour SoC. The rolling comparison uses observed grid import exactly one week earlier, including week three as the reference for week four. Reject a measured peak or total indistinguishable from zero under its error bound.

## Review

Keep point-estimate gates separate from numerical checks. The pilot asks for import MAE at or below the weekly comparator, absolute signed energy bias at most 5%, relative peak error at most 10%, and SoC MAE at most 10 percentage points. Only the comparison meter errors are propagated under fixed inputs, opening state and parameters. No probability distribution or model uncertainty is implied. Billing, deadlines, controller suitability and causal savings require separate evidence.

The independent synthetic fixture repeats a daily 98 kWh demand. Solar serves 12 kWh directly. The observed battery supplies 9 kWh and the modeled one supplies 9.6 kWh due to different charge efficiencies. This deliberately loses to a perfect weekly baseline. The analytical regression checks both supported cadences.

The local service uses a temporary SQLite claim ledger for each computation. Original CSV rows and the site key stay out of the ledger and receipt. The receipt includes dates, aggregate results, hashes and solver version. Keep it private. To verify, choose the original receipt and run with the identical inputs again. Comparison uses the exact receipt text and the input file hashes. Changing line endings can break verification. A successful replay proves reproducibility under this version. It cannot authenticate authorship or hardware readings.

## References and reproduction

The [DOE FEMP measurement and verification guidance](https://www.energy.gov/cmei/femp/articles/mv-guidelines-measurement-and-verification-performance-based-contracts-version-0) informs the baseline and documentation approach. The [PyPSA storage equations](https://docs.pypsa.org/latest/user-guide/optimization/storage/) describe charge and discharge efficiency conventions. Ymir uses its own deterministic dispatch and pilot thresholds.

Run the backend tests in tests/test_meter_replay.py, tests/test_meter_intake.py and tests/test_islanded_balance.py. After building the web UI, run `uv run --locked --with playwright==1.58.0 python scripts/check_meter_replay.py`. The browser test starts an isolated local service and checks download, re-import, gate failure and tamper rejection. The Windows smoke test exercises the synthetic result inside WebView2.

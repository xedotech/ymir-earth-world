YMIR WORLD    |    Windows x64 technical preview

Run Ymir World.exe from this folder. Keep the adjacent runtime, source, and web
folders together. Microsoft Edge WebView2 Runtime and .NET Framework 4.8 are
expected on the PC. First startup initializes a separate local SQLite ledger.
Close the window to stop the bundled service. Reopen it to resume.

Workspace and logs
  %LOCALAPPDATA%\Ymir World\Workspace
  %LOCALAPPDATA%\Ymir World\Workspace\data\ymir_ledger.sqlite
  %LOCALAPPDATA%\Ymir World\Workspace\desktop.log

The service uses 127.0.0.1 port 8876 and a private session for the app window.
Keep backup copies of the data folder while the window is closed. The desktop
app uses its own ledger, separate from the source checkout and other machines.

In Real District, choose a district, then Compare microgrid plans. Run the
starter case, change the charging schedule and compare. Save Proof Packs for
both runs. Plan links work inside this desktop workspace. To review one, paste
its link under Share or import plans. For a separate PC, copy the plan JSON.
Plan JSON transfers settings. Proof Packs also record the site and results.

To test a decision at another site, select that district, open Compare microgrid
plans, and choose Review a Proof Pack here. Use a comparison JSON containing
one charging plan and one storage plan. Check the changed site inputs and the
comparison before adopting. Save the transfer record and the three associated
Proof Packs together. The record links their contents. It does not establish
who prepared them or whether a design will work in the field.

This is an unsigned local preview. It includes curated district snapshots.
Live weather, location search, remote imagery and fonts may use the network.
External sources can be unavailable. No provider credentials are bundled.
Do not use modeled examples for clinical, commissioning or safety decisions.

Rooftop solar design
  Select Design a rooftop array in a curated district. Pick a building and
  build the grid. Toggle panels with a click or use arrow keys and Enter on
  the roof. Use Plan for a top view. Compare June energy against the same
  site without PV. Module placement changes nameplate through panel count.
  Roof shade and obstruction effects are not modeled.

  Save the design before changing district or closing the app. Open design
  accepts a saved design or roof Proof Pack from the same district. It loads
  inputs only. Recalculate to obtain fresh results. The GLB export includes
  the building volume and active module envelopes in local metres.
  Use the original design JSON for editing. Keep OSM attribution with exports.
  Concept geometry only. The footprints, roof shape and loading are unverified.
  Reference module dimensions and nameplate from REC Alpha Pure-R datasheet.

Solar evidence
  Expand Solar evidence in the district panel to test one of two independent
  NOAA stations for June 2026. Select equipment and compare 720 hours.
  Only the sunlight record is observed. Temperature, wind, electricity demand,
  generation and imports are modeled. The default sunlight model samples the
  start of each hour. Observations average the hour. Sensitivity values show
  the effect of moving all station readings up or down by one W/m2.
  Download the Proof Pack to preserve the exact inputs and scores.
  Data from NOAA NCEI's US Climate Reference Network, hourly02 product.
  https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/2026/

Meter replay
  In the district panel, expand Meter replay and run the synthetic example.
  The result deliberately misses the previous-week error gate. Download the
  CSV and manifest templates. To verify a saved receipt, select it and repeat
  the same run with both original files. Changing even line endings matters.
  A receipt includes dates, totals and hashes. Keep it within the data rights.

  Use 28 uninterrupted UTC days at a fixed 15 or 60 minute interval starting
  at midnight. Energy columns are positive AC interval kWh or zero. Supply
  zero PV when absent. Use a pseudonym and independent load, EV and PV meters.
  Use source "operator" for authorized site data only. Set efficiency as a
  fraction, SoC as percent of nameplate and charge/discharge limits in AC kW.
  Use the largest absolute per-channel interval error for energy_error_kwh.
  Supply the absolute SoC meter error in percentage points for soc_error_pp.
  Confirm unchanged solar self-consumption policy and continuous grid access.
  Freeze parameters using only the first fortnight. Keep the dated original
  manifest separately. Ymir cannot establish when an operator chose settings.
  Only the second fortnight is scored. The replay uses measured opening SoC.
  Forecast uncertainty, equipment aging and standby losses are outside scope.

Verification
  Run "Ymir World.exe" --smoke-test to exercise the runtime and WebView2.
  This uses a separate Verification profile, port and ledger. Inspect desktop.log
  and preview.png under %LOCALAPPDATA%\Ymir World\Verification.

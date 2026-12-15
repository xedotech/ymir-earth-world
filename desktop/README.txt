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

This is an unsigned local preview. It includes curated district snapshots.
Live weather, location search, remote imagery and fonts may use the network.
External sources can be unavailable. No provider credentials are bundled.
Do not use modeled examples for clinical, commissioning or safety decisions.

Verification
  Run "Ymir World.exe" --smoke-test to exercise the runtime and WebView2.
  This uses a separate Verification profile, port and ledger. Inspect desktop.log
  and preview.png under %LOCALAPPDATA%\Ymir World\Verification.

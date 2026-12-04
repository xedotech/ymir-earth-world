"""Automated Chrome CDP Continuous Walkthrough Recorder, Reference Comparator & Real Hardware FPS Benchmark."""

from __future__ import annotations

import asyncio
import base64
import json
import pathlib
import re
import subprocess
import threading
import time
from typing import Any, Self

import websockets
from PIL import Image, ImageDraw, ImageOps

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "exports" / "walkthrough"
REF_DIR = OUT_DIR / "references"
CHROME_EXE = pathlib.Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
APP_URL = "http://127.0.0.1:8000/"
CDP_PORT = 9225


class BrowserCDPClient:
    """Direct Browser-WebSocket CDP client using Target.attachToTarget(flatten=True) — zero /json/list HTTP issues."""

    def __init__(self, browser_ws_url: str) -> None:
        self.ws_url = browser_ws_url
        self.ws: Any = None
        self._id = 0
        self.session_id: str | None = None
        self.console_errors: list[str] = []

    async def __aenter__(self) -> Self:
        self.ws = await websockets.connect(self.ws_url, max_size=90 * 1024 * 1024, proxy=None)
        print("  -> WS connected, creating target...", flush=True)
        target = await self.send("Target.createTarget", {"url": "about:blank"})
        tid = target["targetId"]
        print("  -> Target created:", tid, flush=True)
        attached = await self.send("Target.attachToTarget", {"targetId": tid, "flatten": True})
        self.session_id = attached["sessionId"]
        print("  -> Attached session:", self.session_id, flush=True)
        await self.send("Page.enable", session=True)
        await self.send("Runtime.enable", session=True)
        await self.send(
            "Emulation.setDeviceMetricsOverride",
            {"width": 1280, "height": 720, "deviceScaleFactor": 1, "mobile": False},
            session=True,
        )
        print("  -> Navigating to", APP_URL, flush=True)
        await self.send("Page.navigate", {"url": APP_URL}, session=True)
        return self

    async def __aexit__(self, *_args: object) -> None:
        if self.ws is not None:
            await self.ws.close()

    async def send(
        self, method: str, params: dict[str, Any] | None = None, session: bool = False
    ) -> dict[str, Any]:
        self._id += 1
        req_id = self._id
        payload: dict[str, Any] = {"id": req_id, "method": method, "params": params or {}}
        if session and self.session_id:
            payload["sessionId"] = self.session_id
        await self.ws.send(json.dumps(payload))
        while True:
            raw = await asyncio.wait_for(self.ws.recv(), timeout=45.0)
            msg = json.loads(raw)
            if msg.get("method") == "Runtime.exceptionThrown":
                exc = msg.get("params", {}).get("exceptionDetails", {})
                self.console_errors.append(str(exc.get("text", "JS exception")))
            elif msg.get("method") == "Runtime.consoleAPICalled":
                p = msg.get("params", {})
                if p.get("type") == "error":
                    args = " ".join(str(a.get("value") or a.get("description") or "") for a in p.get("args", []))
                    self.console_errors.append(args)
            if msg.get("id") == req_id:
                if "error" in msg:
                    raise RuntimeError(f"CDP {method} failed: {msg['error']}")
                return msg.get("result", {})

    async def eval(self, expr: str) -> Any:
        res = await self.send(
            "Runtime.evaluate",
            {"expression": expr, "returnByValue": True, "awaitPromise": True},
            session=True,
        )
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS error: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    async def screenshot(self, path: pathlib.Path) -> None:
        res = await self.send("Page.captureScreenshot", {"format": "png"}, session=True)
        path.write_bytes(base64.b64decode(res["data"]))


def make_comparison_plate(
    ref_path: pathlib.Path,
    twin_path: pathlib.Path,
    out_path: pathlib.Path,
    title: str,
    ref_caption: str,
    twin_caption: str,
) -> None:
    """Create a crisp 1590x570 side-by-side comparison plate (Real Reference Photo vs Live Ymir 3D Twin)."""
    panel_w, panel_h = 780, 480
    header_h, footer_h = 44, 46
    canvas = Image.new("RGB", (panel_w * 2 + 30, panel_h + header_h + footer_h), (18, 12, 8))
    draw = ImageDraw.Draw(canvas)

    draw.text((14, 13), title, fill=(249, 240, 224))

    ref_img = ImageOps.fit(Image.open(ref_path).convert("RGB"), (panel_w, panel_h), method=Image.Resampling.LANCZOS)
    twin_img = ImageOps.fit(Image.open(twin_path).convert("RGB"), (panel_w, panel_h), method=Image.Resampling.LANCZOS)

    canvas.paste(ref_img, (10, header_h))
    canvas.paste(twin_img, (panel_w + 20, header_h))

    draw.rectangle([10, header_h, 10 + panel_w, header_h + panel_h], outline=(212, 138, 40), width=2)
    draw.rectangle([panel_w + 20, header_h, panel_w * 2 + 20, header_h + panel_h], outline=(79, 209, 224), width=2)

    draw.text((14, header_h + panel_h + 12), f"REAL REFERENCE: {ref_caption}", fill=(212, 178, 120))
    draw.text((panel_w + 24, header_h + panel_h + 12), f"YMIR WORLD 3D TWIN: {twin_caption}", fill=(79, 209, 224))
    canvas.save(out_path, optimize=True)


async def run_benchmark() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    user_data_dir = (ROOT / "data" / "chrome_walkthrough_profile").resolve()
    user_data_dir.mkdir(parents=True, exist_ok=True)

    chrome_cmd = [
        str(CHROME_EXE),
        "--headless=new",
        f"--remote-debugging-port={CDP_PORT}",
        "--remote-allow-origins=*",
        f"--user-data-dir={user_data_dir}",
        "--window-size=1280,720",
        "--no-first-run",
        "--no-default-browser-check",
        "--autoplay-policy=no-user-gesture-required",
        "--use-angle=d3d11",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        "about:blank",
    ]
    proc = subprocess.Popen(  # noqa: ASYNC220
        chrome_cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True
    )
    try:
        browser_ws = None
        t0 = time.time()
        assert proc.stderr is not None
        while time.time() - t0 < 20.0:
            line = proc.stderr.readline()
            if not line:
                await asyncio.sleep(0.1)
                continue
            m = re.search(r"DevTools listening on (ws://\S+)", line)
            if m:
                browser_ws = m.group(1)
                break
        if not browser_ws:
            raise RuntimeError("Chrome did not emit DevTools listening URL.")

        # Drain stderr continuously in a daemon thread so Windows' pipe buffer never deadlocks Chrome!
        def _drain_stderr() -> None:
            assert proc.stderr is not None
            for _ in proc.stderr:
                pass

        threading.Thread(target=_drain_stderr, daemon=True).start()

        print("Connected to Chrome DevTools:", browser_ws, flush=True)

        async with BrowserCDPClient(browser_ws) as cdp:
            # Wait until Real District (SF Embarcadero) is fully loaded in Three.js
            ready = None
            for _ in range(60):
                ready = await cdp.eval(
                    "window.__ymirWorld && window.__ymirUI ? window.__ymirWorld.getTelemetry() : null"
                )
                if ready and ready.get("districtId") == "sf_embarcadero" and ready.get("buildingCount", 0) >= 100:
                    break
                await asyncio.sleep(0.4)
            if not ready or ready.get("districtId") != "sf_embarcadero":
                raise RuntimeError(f"District did not initialize cleanly: {ready}")

            print("Loaded SF Embarcadero Twin:", ready, flush=True)
            await asyncio.sleep(2.0)

            # Capture 1: Clean Eye-Level Harry Bridges Plaza -> Ferry Building (Daylight Clear)
            await cdp.eval(
                "window.__ymirUI.setHudVisible(false); window.__ymirUI.setSunHour(13.5); window.__ymirUI.setWeatherOverride('clear'); window.__ymirUI.setWalkMode(true);"
            )
            await cdp.eval(
                "window.__ymirWorld.setCameraPose(-18.0, 1.85, 34.0, 50.8, 22.0, -16.2); window.__ymirWorld.resetPerfStats();"
            )
            await asyncio.sleep(3.5)
            fps_day = await cdp.eval("window.__ymirWorld.getTelemetry()")
            await cdp.screenshot(OUT_DIR / "view_01_ferry_plaza_day.png")
            print(
                f"Day Clear FPS: {fps_day['avgFps']} (p1Low={fps_day['p1LowFps']}, {fps_day['frameTimeMs']}ms, DC={fps_day['drawCalls']}, tris={fps_day['triangles']}, GPU={fps_day['rendererName']})",
                flush=True,
            )

            # Capture 2: Elevated Hyatt Regency Overlook (Palms, Plaza, Ferry Building, SF Bay & Bay Bridge)
            await cdp.eval("window.__ymirWorld.setCameraPose(-78.0, 44.0, 72.0, 52.0, 14.0, -15.0);")
            await asyncio.sleep(1.3)
            await cdp.screenshot(OUT_DIR / "view_02_hyatt_overlook_bay_bridge.png")

            # Capture 3: Aerial Oblique Waterfront Overview (Ferry Building, Hyatt Pyramid, One Market, EC4)
            await cdp.eval("window.__ymirWorld.setCameraPose(142.0, 118.0, -110.0, -45.0, 22.0, 78.0);")
            await asyncio.sleep(1.3)
            await cdp.screenshot(OUT_DIR / "view_03_embarcadero_skyline_aerial.png")

            # Capture 4: Street-Level Embarcadero & Mission St view of The Audiffred Building (1889)
            await cdp.eval("window.__ymirWorld.setCameraPose(155.0, 3.2, 188.0, 125.0, 10.0, 218.0);")
            await asyncio.sleep(1.3)
            await cdp.screenshot(OUT_DIR / "view_04_audiffred_historic_street.png")

            # Capture 5: Eye-Level Microgrid BESS Station Inspection WITH Live Solver Analytics HUD & Claim Ledger
            await cdp.eval("window.__ymirUI.setHudVisible(true); window.__ymirUI.setSunHour(14.0); window.__ymirUI.setWeatherOverride('clear');")
            await cdp.eval("window.__ymirWorld.setCameraPose(49.5, 2.4, 32.5, 60.0, 2.1, 26.0);")
            await cdp.eval("window.__ymirUI.inspectStationById('station_ferry_microgrid');")
            await asyncio.sleep(2.8)
            await cdp.screenshot(OUT_DIR / "view_05_microgrid_inspection_hud.png")

            # Capture 6: Eye-Level Rain & Wet Reflective Pavement + FPS Benchmark
            await cdp.eval(
                "window.__ymirUI.clearInspectedStation(); window.__ymirUI.setHudVisible(false); window.__ymirUI.setSunHour(15.5); window.__ymirUI.setWeatherOverride('rain');"
            )
            await cdp.eval(
                "window.__ymirWorld.setCameraPose(-8.0, 1.85, 26.0, 50.8, 22.0, -16.2); window.__ymirWorld.resetPerfStats();"
            )
            await asyncio.sleep(3.5)
            fps_rain = await cdp.eval("window.__ymirWorld.getTelemetry()")
            await cdp.screenshot(OUT_DIR / "view_06_rain_wet_embarcadero.png")
            print(f"Rain (Wet) FPS: {fps_rain['avgFps']} (p1Low={fps_rain['p1LowFps']})", flush=True)

            # Capture 7: Eye-Level Coastal Fog + FPS Benchmark
            await cdp.eval("window.__ymirUI.setSunHour(11.0); window.__ymirUI.setWeatherOverride('fog');")
            await cdp.eval(
                "window.__ymirWorld.setCameraPose(-4.0, 1.9, 24.0, 50.8, 22.0, -16.2); window.__ymirWorld.resetPerfStats();"
            )
            await asyncio.sleep(3.0)
            fps_fog = await cdp.eval("window.__ymirWorld.getTelemetry()")
            await cdp.screenshot(OUT_DIR / "view_07_coastal_fog_ferry.png")
            print(f"Coastal Fog FPS: {fps_fog['avgFps']} (p1Low={fps_fog['p1LowFps']})", flush=True)

            # Capture 8: Eye-Level Night Skyline (Illuminated Windows, Clock Dial, Streetlights & Headlights)
            await cdp.eval("window.__ymirUI.setSunHour(22.0); window.__ymirUI.setWeatherOverride('clear');")
            await cdp.eval(
                "window.__ymirWorld.setCameraPose(-12.0, 1.85, 30.0, 50.8, 22.0, -16.2); window.__ymirWorld.resetPerfStats();"
            )
            await asyncio.sleep(3.5)
            fps_night = await cdp.eval("window.__ymirWorld.getTelemetry()")
            await cdp.screenshot(OUT_DIR / "view_08_night_ferry_skyline.png")
            print(f"Night Skyline FPS: {fps_night['avgFps']} (p1Low={fps_night['p1LowFps']})", flush=True)

            # Record Genuine Continuous Ground-Level Walkthrough Video (.webm) along the 260m Embarcadero route!
            await cdp.eval(
                "window.__ymirUI.setHudVisible(false); window.__ymirUI.setSunHour(13.5); window.__ymirUI.setWeatherOverride('clear'); window.__ymirUI.setWalkMode(true); window.__ymirUI.setAudioEnabled(true);"
            )
            await cdp.eval("window.__ymirWorld.setAutoWalkProgress(0.0); window.__ymirWorld.resetPerfStats();")
            await asyncio.sleep(0.6)
            rec_ok = await cdp.eval("window.__ymirWorld.startRecording()")
            await cdp.eval("window.__ymirUI.setAutoWalk(true);")
            print("Recording continuous walkthrough WebM started:", rec_ok, flush=True)

            await asyncio.sleep(4.5)  # Daylight clear across Harry Bridges Plaza & Embarcadero Crosswalk
            await cdp.eval("window.__ymirUI.setSunHour(17.8);")  # Golden Hour passing Ferry Building Arches
            await asyncio.sleep(4.0)
            await cdp.eval("window.__ymirUI.setWeatherOverride('rain'); window.__ymirUI.setSunHour(16.0);")  # Rain past Microgrid Hub
            await asyncio.sleep(4.0)
            await cdp.eval("window.__ymirUI.setWeatherOverride('clear'); window.__ymirUI.setSunHour(21.5);")  # Night Bay Overlook & Skyline
            await asyncio.sleep(4.0)

            fps_walk = await cdp.eval("window.__ymirWorld.getTelemetry()")
            await cdp.eval("window.__ymirUI.setAutoWalk(false);")
            chunks_n = await cdp.eval("window.__ymirWorld.getRecordingChunkCount()")
            webm_b64 = await cdp.eval("window.__ymirWorld.stopRecording()")
            print(f"Walkthrough Recording FPS: {fps_walk['avgFps']} (chunks={chunks_n}, audio={fps_walk['audioSummary']})", flush=True)

            webm_path = OUT_DIR / "sf_embarcadero_walkthrough.webm"
            webm_bytes_len = 0
            if webm_b64:
                raw_webm = base64.b64decode(webm_b64)
                webm_path.write_bytes(raw_webm)
                webm_bytes_len = len(raw_webm)
                print(f"Saved continuous walkthrough video: {webm_path} ({webm_bytes_len // 1024} KB)", flush=True)
            else:
                print("WARNING: WebM recording base64 was empty", flush=True)

            # Build Side-by-Side Real Reference vs Ymir Twin Comparison Plates
            plates = [
                (
                    "ref_ferry_building_plaza.jpg",
                    "view_01_ferry_plaza_day.png",
                    "comparison_01_ferry_building_plaza.png",
                    "View 1 · Eye-Level Harry Bridges Plaza -> San Francisco Ferry Building & 74.7m Clock Tower",
                    "Wikimedia Commons (CC BY-SA 3.0) · Ferry Building & Clock Tower",
                    f"OSM 9-Tier Clock Tower + CC0 Sandstone Arcade ({fps_day['avgFps']} FPS, {fps_day['drawCalls']} DC)",
                ),
                (
                    "ref_ferry_from_hyatt.jpg",
                    "view_02_hyatt_overlook_bay_bridge.png",
                    "comparison_02_hyatt_overlook_bay.png",
                    "View 2 · Elevated Embarcadero Plaza, Palm Boulevard, Ferry Building, SF Bay & Bay Bridge",
                    "Wikimedia Commons (CC BY-SA 4.0) · View from Hyatt Regency",
                    "OSM Footprints + 184 Mapped Trees + Bay Water & Bay Bridge Span",
                ),
                (
                    "ref_embarcadero_market.jpg",
                    "view_03_embarcadero_skyline_aerial.png",
                    "comparison_03_embarcadero_skyline.png",
                    "View 3 · District Massing · Ferry Building, Hyatt Pyramid, One Market Twin Towers & EC4",
                    "Wikimedia Commons (CC BY 2.0) · Embarcadero & Market Aerial",
                    "143 Real OSM Building Footprints & Stepped 3D Tiers + Copernicus DEM",
                ),
                (
                    "ref_audiffred_embarcadero.jpg",
                    "view_04_audiffred_historic_street.png",
                    "comparison_04_audiffred_building.png",
                    "View 4 · Street-Level Embarcadero & Mission · The Audiffred Building (1889)",
                    "Wikimedia Commons (CC BY-SA 3.0) · The Audiffred Building",
                    "OSM Footprint + CC0 Red Brick + Slate Mansard Roof Cap",
                ),
            ]
            for ref_f, twin_f, out_f, title, rcap, tcap in plates:
                rp = REF_DIR / ref_f
                tp = OUT_DIR / twin_f
                if rp.exists() and tp.exists():
                    make_comparison_plate(rp, tp, OUT_DIR / out_f, title, rcap, tcap)
                    print("Created comparison plate:", out_f, flush=True)

            metrics = {
                "timestamp_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "viewport_px": [1280, 720],
                "gpu_renderer": fps_day["rendererName"],
                "district": "San Francisco Embarcadero & Ferry Building (37.7953, -122.3942)",
                "building_tiers": fps_day["buildingCount"],
                "typed_roads": fps_day["roadCount"],
                "console_errors": cdp.console_errors,
                "audio_summary": fps_walk["audioSummary"],
                "walkthrough_video_file": str(webm_path.name) if webm_bytes_len else None,
                "walkthrough_video_kb": round(webm_bytes_len / 1024, 1),
                "benchmarks": {
                    "day_clear_eye_level": {
                        "avg_fps": fps_day["avgFps"],
                        "p1_low_fps": fps_day["p1LowFps"],
                        "frame_time_ms": fps_day["frameTimeMs"],
                        "draw_calls": fps_day["drawCalls"],
                        "triangles": fps_day["triangles"],
                    },
                    "rain_wet_streets": {
                        "avg_fps": fps_rain["avgFps"],
                        "p1_low_fps": fps_rain["p1LowFps"],
                        "frame_time_ms": fps_rain["frameTimeMs"],
                        "draw_calls": fps_rain["drawCalls"],
                        "triangles": fps_rain["triangles"],
                    },
                    "coastal_fog": {
                        "avg_fps": fps_fog["avgFps"],
                        "p1_low_fps": fps_fog["p1LowFps"],
                        "frame_time_ms": fps_fog["frameTimeMs"],
                        "draw_calls": fps_fog["drawCalls"],
                        "triangles": fps_fog["triangles"],
                    },
                    "night_illuminated_skyline": {
                        "avg_fps": fps_night["avgFps"],
                        "p1_low_fps": fps_night["p1LowFps"],
                        "frame_time_ms": fps_night["frameTimeMs"],
                        "draw_calls": fps_night["drawCalls"],
                        "triangles": fps_night["triangles"],
                    },
                    "continuous_walkthrough_recording": {
                        "avg_fps": fps_walk["avgFps"],
                        "p1_low_fps": fps_walk["p1LowFps"],
                        "frame_time_ms": fps_walk["frameTimeMs"],
                        "draw_calls": fps_walk["drawCalls"],
                        "triangles": fps_walk["triangles"],
                    },
                },
            }
            (OUT_DIR / "benchmark_metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
            print("\n=== BENCHMARK COMPLETE ===", flush=True)
            print(json.dumps(metrics, indent=2), flush=True)
    finally:
        subprocess.run(  # noqa: ASYNC221
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


if __name__ == "__main__":
    asyncio.run(run_benchmark())

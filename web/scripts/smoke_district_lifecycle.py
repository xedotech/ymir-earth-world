"""Measure live attached/retired WebGL contexts while changing curated districts."""
import argparse
import hashlib
import json
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SEQUENCE = ("lagos", "tokyo", "london", "sf", "lagos", "tokyo", "london", "sf")


class Static(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path == "/lab":
            self.path = "/index.html"
        super().do_GET()

    def log_message(self, *args):
        pass


def study(browser, origin, api, max_retired, reuse, capture, capture_ui):
    ctx = browser.new_context(
        viewport={"width": 1000, "height": 720}, service_workers="block", reduced_motion="reduce"
    )
    ctx.add_init_script(path=ROOT / "scripts/fixtures/webgl_lifetime.js")
    twins = {}

    def relay(route):
        if not route.request.url.startswith(origin + "/"):
            return route.abort()
        u = urlsplit(route.request.url)
        if not u.path.startswith("/api/"):
            return route.continue_()
        if u.path not in ("/api/world/bootstrap", "/api/earth/site-twin", "/api/earth/geocode"):
            return route.fulfill(status=404, body="not available in fixture", content_type="text/plain")
        response = route.fetch(
            url=api + u.path + ("?" + u.query if u.query else ""), timeout=55000, max_redirects=0
        )
        assert response.ok
        if u.path == "/api/earth/site-twin":
            obj = response.json()
            geom = {k: obj[k] for k in ("district_id", "buildings", "roads") if k in obj}
            fingerprint = hashlib.sha256(json.dumps(geom, sort_keys=True).encode()).hexdigest()
            assert twins.setdefault(obj["district_id"], fingerprint) == fingerprint
        return route.fulfill(response=response)

    ctx.route("**/*", relay)
    p = ctx.new_page()
    p.set_default_timeout(45000)
    errors, warnings = [], []
    p.on("pageerror", lambda e: errors.append(str(e)))
    p.on("console", lambda m: warnings.append(m.text) if "Too many active WebGL contexts" in m.text else None)
    p.goto(origin + "/lab?district=london", wait_until="domcontentloaded")
    cdp = ctx.new_cdp_session(p)
    prev = -1
    serial = 0
    start = time.monotonic()
    rows = []
    for name in ("london", *(("lagos",) if capture_ui else SEQUENCE)):
        if prev >= 0:
            start = time.monotonic()
            p.get_by_test_id("btn-district-" + name).click()
        p.wait_for_function(
            "old => __life().some(c => c.serial>old && c.connected && c.live && c.sceneDraw>=4)", arg=serial
        )
        pos = p.get_by_test_id("btn-district-" + name)
        assert "primary" in (pos.get_attribute("class") or "").split()
        states = p.evaluate("()=>__life()")
        live = [x for x in states if x["connected"] and x["live"]]
        assert len(live) == 1, states
        if prev >= 0:
            assert (live[0]["id"] == prev) if reuse else (live[0]["id"] > prev), states
        district = live[0]["district"]
        assert district in twins and district.startswith(name), (name, district, twins)
        serial = live[0]["serial"]
        prev = live[0]["id"]
        retired = [x for x in states if not x["connected"] and x["live"]]
        if max_retired is not None:
            assert len(retired) <= max_retired, states
        rows.append(
            {
                "district": name,
                "observed_ms": 1000 * (time.monotonic() - start),
                "heap": cdp.send("Runtime.getHeapUsage"),
                "active": prev,
                "retired_live": len(retired),
                "states": states,
            }
        )
    if max_retired is not None:
        p.wait_for_function("() => !__life().some(c => !c.connected && c.live)", timeout=9000)
    cdp.send("HeapProfiler.collectGarbage")
    p.wait_for_timeout(300)
    after = cdp.send("Runtime.getHeapUsage")
    assert not errors, errors
    assert not warnings, warnings
    assert all(not any(c["loss"]) for row in rows for c in row["states"]), "Attached context lost"
    extra = None
    if capture:
        assert p.evaluate("()=>__ymirWorld.startRecording()")
        p.wait_for_function("()=>__ymirWorld.getRecordingChunkCount()>0", timeout=18000)
        p.evaluate("()=>{ window.stopOldRecording=__ymirWorld.stopRecording; }")
        p.get_by_test_id("btn-district-lagos").click()
        p.wait_for_function("old=>__life().some(c=>c.serial>old && c.sceneDraw>=4 && c.connected && c.live)", arg=serial)
        old_video = p.evaluate("()=>window.stopOldRecording()")
        assert old_video and old_video.startswith("GkXf"), "expected old scene WebM"
        assert p.evaluate("()=>__ymirWorld.startRecording()")
        p.wait_for_function("()=>__ymirWorld.getRecordingChunkCount()>0", timeout=18000)
        new_video = p.evaluate("()=>__ymirWorld.stopRecording()")
        assert new_video and new_video.startswith("GkXf") and new_video != old_video
        extra = {"before_switch_base64_chars": len(old_video), "after_switch_base64_chars": len(new_video)}
        district_canvas_id = prev
        p.locator(".scene-nav").get_by_role("button", name="Globe", exact=True).click()
        p.wait_for_function(
            "old=>__life().some(c=>c.id===old && !c.connected && !c.live) && "
            "__life().some(c=>c.id>old && c.connected && c.live && c.sceneDraw>=4)",
            arg=district_canvas_id,
        )
        extra["district_context_released_on_exit"] = True
        p.locator(".scene-nav").get_by_role("button", name="Real District", exact=True).click()
        p.wait_for_function(
            "old=>__life().some(c=>c.id>old+1 && c.connected && c.live && c.district==='lagos_victoria_island')",
            arg=district_canvas_id,
        )
        extra["new_district_context_on_return"] = True
    if capture_ui:
        rec = p.get_by_role("button", name="Rec WebM", exact=True)
        rec.click()
        p.get_by_role("button", name="Stop Rec", exact=True).wait_for()
        p.wait_for_function("()=>__ymirWorld.getRecordingChunkCount()>0", timeout=18000)
        with p.expect_download(timeout=35000) as download_event:
            p.get_by_test_id("btn-district-london").click()
        video = download_event.value
        data = Path(video.path()).read_bytes()
        assert video.suggested_filename.endswith(".webm") and data.startswith(b"\x1a\x45\xdf\xa3")
        assert len(data) > 4096
        rec.wait_for()
        extra = {"ui_capture_stopped_on_switch": True, "download_bytes": len(data)}
    assert not errors, errors
    ctx.close()
    return {"capture": extra, "visits": rows, "post_collection_heap": after, "district_hashes": twins}


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--api", required=True)
    a.add_argument("--chromium", required=True)
    a.add_argument("--dist", type=Path, default=ROOT / "dist")
    a.add_argument("--max-retired", type=int)
    a.add_argument("--reuse", action="store_true")
    a.add_argument("--capture", action="store_true")
    a.add_argument("--capture-ui", action="store_true")
    args = a.parse_args()
    parsed = urlsplit(args.api)
    assert parsed.scheme == "http" and parsed.hostname == "127.0.0.1" and parsed.port
    static = ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=str(args.dist)))
    Thread(target=static.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            with pw.chromium.launch(
                executable_path=args.chromium,
                args=["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
                      "--disable-dev-shm-usage", "--disable-background-networking"],
            ) as browser:
                result = study(browser, f"http://127.0.0.1:{static.server_port}", args.api, args.max_retired, args.reuse, args.capture, args.capture_ui)
        print(json.dumps(result, indent=2))
    finally:
        static.shutdown()


if __name__ == "__main__":
    main()

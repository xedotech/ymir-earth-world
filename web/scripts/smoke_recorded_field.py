"""Compare the rendered field samples with live loopback API content."""
import argparse
import json
from functools import partial
from http.server import ThreadingHTTPServer
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from smoke_beam_portability import ROOT, Static


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", required=True)
    ap.add_argument("--chromium", required=True)
    ap.add_argument("--width", type=int, default=1280)
    args = ap.parse_args()
    up = urlsplit(args.api)
    assert up.scheme == "http" and up.hostname == "127.0.0.1" and up.port
    static = ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=ROOT / "dist"))
    Thread(target=static.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{static.server_port}"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, args=[
            "--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage",
        ])
        page = browser.new_page(viewport={"width": args.width, "height": 800}, service_workers="block")
        page.set_default_timeout(30000)
        errors = []
        em_path = "/api/packs/electromagnetics/run"
        state = {"mode": "normal", "held": None}
        page.on("pageerror", lambda error: errors.append(str(error)))

        def relay(route):
            if not route.request.url.startswith(origin + "/"):
                return route.abort()
            u = urlsplit(route.request.url)
            if u.path.startswith("/api/"):
                result = route.fetch(url=args.api + u.path + ("?" + u.query if u.query else ""), timeout=30000)
                if u.path == em_path:
                    assert result.ok, result.text()
                    data = result.json()
                    if state["mode"] == "malformed":
                        data["series"]["fdtd_snapshots"][2].pop()
                        return route.fulfill(response=result, json=data)
                    if state["mode"] == "bad-version":
                        data["claims"][0]["provenance"]["solver_version"] = "unrecognized"
                        return route.fulfill(response=result, json=data)
                    if state["mode"] == "wrong-input":
                        data["inputs"]["frequency_GHz"] += 1
                        return route.fulfill(response=result, json=data)
                    if state["mode"] == "hold":
                        state["held"] = (route, result)
                        return
                return route.fulfill(response=result)
            return route.continue_()

        page.route("**/*", relay)
        page.goto(origin + "/lab", wait_until="domcontentloaded")
        page.get_by_role("button", name="CFD/EM", exact=True).click()
        panel = page.get_by_role("region", name="Recorded field frames")
        run = page.get_by_role("button", name="Get solver result")
        frame = page.get_by_role("slider", name="Field frame")
        frequency = page.get_by_role("slider", name="RF carrier frequency")
        eps = page.get_by_role("slider", name="Dielectric permittivity")
        steps = [70, 120, 170, 215]

        def request(button):
            with page.expect_response(lambda r: urlsplit(r.url).path == em_path) as pending:
                button.click()
            res = pending.value
            assert res.ok, res.text()
            return res.json()

        def check_frames(data):
            expect(panel).to_have_attribute("data-field-run", data["run_id"])
            expect(panel).to_have_attribute("data-field-inputs", data["inputs_sha256"])
            expect(panel).to_have_attribute("data-field-outputs", data["outputs_sha256"])
            values = data["series"]["fdtd_snapshots"]
            limit = max(0.0001, *(abs(v) for line in values for v in line))
            for index, t in enumerate(steps):
                frame.press("Home")
                for _ in range(index):
                    frame.press("ArrowRight")
                expect(frame).to_have_attribute("aria-valuetext", f"Capture index {t}")
                points = panel.locator("polyline").get_attribute("points").split()
                assert len(points) == 80
                for cell, value, point in zip(data["series"]["fdtd_z_cells"], values[index], points, strict=True):
                    px, py = map(float, point.split(","))
                    assert abs(px - (32 + cell / 158 * 272)) <= 0.000051
                    assert abs(py - (61 - value / limit * 47)) <= 0.000051
                expect(page.get_by_test_id("field-sample")).to_have_text(f"{values[index][45]:.4f}")
            return data["run_id"]

        initial = request(page.get_by_role("button", name="Maxwell FDTD EM", exact=True))
        check_frames(initial)
        page.get_by_role("slider", name="Field cell").press("End")
        expect(page.get_by_test_id("field-sample")).to_have_text(f"{initial['series']['fdtd_snapshots'][3][-1]:.4f}")
        eps.press("ArrowRight")
        expect(panel).to_have_count(0)
        changed = request(run)
        assert changed["run_id"] != initial["run_id"]
        assert changed["series"]["fdtd_snapshots"] != initial["series"]["fdtd_snapshots"]
        check_frames(changed)
        frequency.press("ArrowRight")
        expect(panel).to_have_count(0)
        rf = request(run)
        assert rf["run_id"] != changed["run_id"]
        assert rf["series"]["fdtd_snapshots"] == changed["series"]["fdtd_snapshots"]
        check_frames(rf)

        state["mode"] = "malformed"
        request(run)
        expect(page.get_by_text("No compatible field frames for this run.")).to_be_visible()
        expect(panel).to_have_count(0)
        state["mode"] = "bad-version"
        request(run)
        expect(page.get_by_text("No compatible field frames for this run.")).to_be_visible()
        expect(panel).to_have_count(0)
        state["mode"] = "wrong-input"
        request(run)
        expect(page.get_by_text("Solver response did not match the selected field inputs.", exact=False)).to_be_visible()
        expect(panel).to_have_count(0)

        state["mode"] = "hold"
        with page.expect_request(lambda r: urlsplit(r.url).path == em_path):
            run.click()
        expect(page.get_by_role("button", name="Working...")).to_be_visible()
        eps.press("ArrowRight")
        expect(run).to_be_enabled()
        assert state["held"] is not None
        old_route, old_result = state["held"]
        state["mode"] = "normal"
        latest = request(run)
        assert latest["run_id"] != rf["run_id"]
        with page.expect_response(lambda r: urlsplit(r.url).path == em_path):
            old_route.fulfill(response=old_result)
        check_frames(latest)
        expect(page.get_by_text("The 3D particles and pulse are illustrations", exact=False)).to_be_visible()
        rows = {"runs": [j["run_id"] for j in (initial, changed, rf, latest)], "rendered_samples": 1280,
                "rejects": ["malformed", "bad_version", "wrong_input", "late_response"],
                "rf_only_keeps_profile": True, "viewport_width": args.width}
        if args.width >= 900:
            page.goto(origin + "/lab?district=london", wait_until="domcontentloaded")
            mast = page.locator(".hud-left").get_by_role("button", name="5G FDTD Mast", exact=False)
            station = request(mast)
            assert station["inputs"]["frequency_GHz"] == 3.5
            check_frames(station)
            rows["runs"].append(station["run_id"])
            rows["rendered_samples"] += 320
        page.wait_for_load_state("networkidle")
        assert not errors, errors
        print(json.dumps(rows))
        page.close()
        browser.close()


if __name__ == "__main__":
    main()

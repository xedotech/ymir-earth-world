"""Smoke-test the wind/field illustration and real loopback solver request."""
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
        page = browser.new_page(viewport={"width": 1280, "height": 800}, service_workers="block")
        page.set_default_timeout(30000)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))

        def relay(route):
            if not route.request.url.startswith(origin + "/"):
                return route.abort()
            u = urlsplit(route.request.url)
            if u.path.startswith("/api/"):
                result = route.fetch(url=args.api + u.path + ("?" + u.query if u.query else ""), timeout=30000)
                return route.fulfill(response=result)
            return route.continue_()

        page.route("**/*", relay)
        page.goto(origin + "/lab", wait_until="domcontentloaded")
        page.get_by_role("button", name="CFD/EM", exact=True).click()
        slider = page.get_by_role("slider", name="Angle of attack")
        expect(slider).to_be_visible()
        expect(page.get_by_text("The 3D particles and pulse are illustrations", exact=False)).to_be_visible()
        expect(page.get_by_text("Illustration ·", exact=False)).to_be_visible()
        expect(page.locator(".viewport-layer canvas")).to_be_visible()
        button = page.get_by_role("button", name="Get solver result")
        rows = []
        for angle in (-4, 0, 5.5):
            slider.focus()
            slider.press("Home")
            for _ in range(int((angle + 4) * 2)):
                slider.press("ArrowRight")
            expect(button).to_be_enabled()
            with page.expect_response(lambda r: urlsplit(r.url).path == "/api/packs/aerodynamics_thermo/run") as pending:
                button.click()
            res = pending.value
            assert res.ok, res.text()
            data = res.json()
            assert data["inputs"]["angle_of_attack_deg"] == angle
            q = data["claims"][0]["quantity"]
            assert (q["value"] < 0) == (angle < 0) and q["uncertainty"] >= 0
            expect(page.get_by_text("Finite-Wing Lift Polar C_L(AoA)", exact=True)).to_be_visible()
            rows.append({"angle": angle, "lift": q["value"], "uncertainty": q["uncertainty"]})
        page.get_by_role("button", name="Maxwell FDTD EM", exact=True).click()
        expect(page.get_by_text("1D Maxwell FDTD Electric Field E_z (Dielectric Slab)", exact=True)).to_be_visible()
        expect(page.get_by_text("The 3D particles and pulse are illustrations", exact=False)).to_be_visible()
        page.wait_for_load_state("networkidle")
        assert not errors, errors
        print(json.dumps(rows))
        page.close()
        browser.close()


if __name__ == "__main__":
    main()

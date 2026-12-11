"""Verify measured comparison labels using real local API and Chromium."""
import argparse, json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright
ROOT=Path(__file__).resolve().parents[1]
class Static(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path in ("/", "/lab"):
            self.path="/index.html"
        super().do_GET()
    def log_message(self,*args):
        pass


def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--api',required=True)
    ap.add_argument('--chromium',required=True)
    ap.add_argument('--screenshot',type=Path)
    args=ap.parse_args()
    up=urlsplit(args.api)
    assert up.scheme=='http' and up.hostname=='127.0.0.1' and up.port
    static=ThreadingHTTPServer(('127.0.0.1',0),partial(Static,directory=str(ROOT/'dist')))
    Thread(target=static.serve_forever,daemon=True).start()
    origin=f'http://127.0.0.1:{static.server_port}'
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path=args.chromium,args=['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage'])
        p=browser.new_page(viewport={'width':1050,'height':780},reduced_motion='reduce',service_workers='block')
        p.set_default_timeout(40000)
        path = "/api/evidence/comparison/nasa-ames-b0005-v1"
        state = {"available": True}
        metrics = {}
        errors = []
        p.on("pageerror", lambda error: errors.append(str(error)))

        def relay(route):
            if not route.request.url.startswith(origin + "/"):
                return route.abort()
            u = urlsplit(route.request.url)
            if not u.path.startswith("/api/"):
                return route.continue_()
            if u.path in ("/api/world/bootstrap", "/api/earth/site-twin", path):
                if u.path == path and not state["available"]:
                    return route.fulfill(status=503, json={"detail": "fixture unavailable"})
                res = route.fetch(
                    url=args.api + u.path + ("?" + u.query if u.query else ""),
                    timeout=60000,
                    max_redirects=0,
                )
                assert res.ok
                if u.path == path:
                    metrics.update(res.json()["all_after_baseline"])
                return route.fulfill(response=res)
            return route.fulfill(status=404, body="not in loopback fixture", content_type="text/plain")

        p.route("**/*", relay)
        p.goto(origin + "/lab?district=london", wait_until="domcontentloaded")
        gap = p.get_by_role("button", name="Gap (", exact=False)
        gap.click()
        expect(p.get_by_text("NASA B0005 measured capacity", exact=True)).to_be_visible()
        expect(p.get_by_text("Full battery model: not comparable.", exact=False)).to_be_visible()
        expect(p.get_by_text("Across 167 discharges", exact=False)).to_be_visible()
        expect(p.get_by_text("LEGACY BUNDLED CHECK", exact=True)).to_be_visible()
        p.keyboard.press("Escape")
        if p.get_by_text("NASA B0005 measured capacity", exact=True).is_visible():
            p.get_by_role("button", name="Close drawer").click()
        expect(p.get_by_text("NASA B0005 measured capacity", exact=True)).to_have_count(0)
        state["available"] = False
        gap.click()
        expect(p.get_by_text("Measured comparison unavailable.", exact=False)).to_be_visible()
        expect(p.get_by_text("Across 167 discharges", exact=False)).to_have_count(0)
        assert not errors, errors
        print(json.dumps({"metrics": metrics, "offline_clears": True, "legacy_badge": True}, indent=2))
        browser.close()
    static.shutdown()


if __name__ == "__main__":
    main()

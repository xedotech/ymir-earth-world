"""Loopback Chromium acceptance for the opt-in real-geometry preview."""
import argparse
import json
import re
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import ProxyHandler, build_opener

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LONDON = "london_southbank"
LAGOS = "lagos_victoria_island"
SF = "sf_embarcadero"


def first_edge(window, axis, sign):
    """Independent analytic line/polygon edge intersection in source coordinates."""
    hits = []
    transverse = 1 - axis
    for feature in window["buildings"]:
        if not feature.get("min_height_m", 0) < 1.7 < feature["height_m"]:
            continue
        polygon = feature["polygon_m"]
        for a, b in zip(polygon, polygon[1:] + polygon[:1]):
            if (a[transverse] > 48) == (b[transverse] > 48):
                continue
            x = a[axis] + (48-a[transverse]) * (b[axis]-a[axis]) / (b[transverse]-a[transverse])
            distance = (x - 48) * sign
            if distance > 0:
                hits.append((distance, feature["id"]))
    return min(hits, default=(float("inf"), None))


class Static(SimpleHTTPRequestHandler):
    def do_GET(self):
        if urlsplit(self.path).path in ("/", "/lab"):
            self.path = "/index.html"
        super().do_GET()

    def log_message(self, *args):
        pass


def independent_terrain(district, x, z):
    """Piecewise-plane evaluator from the original stored source, not the endpoint."""
    f = ROOT.parent / "src" / "ymir" / "data" / f"{district}_district.json"
    d = json.loads(f.read_text())["dem"]
    n = d["grid_n"]
    lo_x, lo_z = (d["center_m"][j]-d[k]/2 for j,k in enumerate(("width_m","depth_m")))
    dx, dz = d["width_m"]/(n-1), d["depth_m"]/(n-1)
    for j in range(n-1):
        for i in range(n-1):
            x0,z0=lo_x+i*dx,lo_z+j*dz
            if not (x0<=x<=x0+dx and z0<=z<=z0+dz):
                continue
            a,b=(x-x0)/dx,(z-z0)/dz
            grid=d["elevation_m"]
            ne,sw=grid[j][i+1],grid[j+1][i]
            if a+b<=1:
                anchor=grid[j][i]
                return anchor+(ne-anchor)*a+(sw-anchor)*b
            anchor=grid[j+1][i+1]
            return anchor+(sw-anchor)*(1-a)+(ne-anchor)*(1-b)
    return None


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--api", required=True)
    p.add_argument("--chromium", required=True)
    p.add_argument("--desktop", type=Path)
    p.add_argument("--mobile", type=Path)
    args = p.parse_args()
    target = urlsplit(args.api)
    assert target.scheme == "http" and target.hostname == "127.0.0.1" and target.port
    op = build_opener(ProxyHandler({}))

    def oracle(d, x, z):
        root = args.api + f"/api/earth/district-tiles/{d}"
        m = json.load(op.open(root + "/manifest", timeout=12))
        q = urlencode({"version": m["version"], "x": x, "z": z, "ring": 1})
        return json.load(op.open(root + "/window?" + q, timeout=12))

    w0 = oracle(LONDON, 0, 0)
    w1 = oracle(LONDON, 1, 0)
    lagos = oracle(LAGOS, 0, 0)
    overlap = {f["id"] for f in w0["buildings"]} & {f["id"] for f in w1["buildings"]}
    static = ThreadingHTTPServer(("127.0.0.1", 0), partial(Static, directory=ROOT / "dist"))
    Thread(target=static.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{static.server_port}"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, args=[
            "--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
            "--disable-dev-shm-usage", "--disable-background-networking",
        ])
        requests, errors = [], []
        state = {"fail": False, "hold": False, "held": []}

        def relay(route):
            if not route.request.url.startswith(origin + "/"):
                return route.abort()
            dest = urlsplit(route.request.url)
            if not dest.path.startswith("/api/"):
                return route.continue_()
            q = parse_qs(dest.query)
            geometry = dest.path.startswith("/api/earth/district-tiles/")
            if geometry and dest.path.endswith("/terrain") and state.get("fail_terrain"):
                return route.fulfill(status=503, json={"detail": "missing terrain test"})
            if geometry and q.get("x") == ["2"] and state["fail"]:
                return route.fulfill(status=503, json={"detail": "test fixture unavailable"})
            if not geometry and dest.path not in (
                "/api/world/bootstrap", "/api/earth/site-twin", "/api/earth/geocode",
            ):
                return route.fulfill(status=404, json={"detail": "not in loopback fixture"})
            response = route.fetch(
                url=args.api + dest.path + ("?" + dest.query if dest.query else ""),
                timeout=45000, max_redirects=0,
            )
            if geometry:
                assert response.ok
                obj = response.json()
                requests.append({
                    "path": dest.path, "x": q.get("x", [None])[0], "changed": "changes" in obj,
                    "bytes": len(response.body()),
                })
                if (state.get("hold_x") == q.get("x", [None])[0] and state.get("hold_x") is not None
                        and "london" in dest.path):
                    state["held"].append((route, response))
                    return
            return route.fulfill(response=response)

        def setup(viewport, mobile=False):
            page = browser.new_page(viewport=viewport, is_mobile=mobile, has_touch=mobile,
                                    device_scale_factor=1, service_workers="block")
            page.route("**/*", relay)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.set_default_timeout(25000)
            return page

        def loaded(page, district, cell):
            shell = page.get_by_test_id("district-preview")
            expect(shell).to_have_attribute("data-snapshot", district)
            expect(shell).to_have_attribute("data-window", f"{cell[0]},{cell[1]}")
            expect(page.get_by_test_id("preview-status")).to_contain_text("roads loaded")
            return shell

        def counts(page, w):
            host = page.get_by_test_id("preview-viewport")
            b = int(host.get_attribute("data-buildings"))
            r = int(host.get_attribute("data-roads"))
            assert 0 < b <= len(w["buildings"]) and 0 < r <= len(w["roads_typed"])
            return b, r

        desktop = setup({"width": 1290, "height": 840})
        desktop.goto(origin + "/lab?district=london", wait_until="domcontentloaded")
        expect(desktop.get_by_test_id("district-preview")).to_have_count(0)
        desktop.get_by_role("link", name="Open streamed geometry preview").click()
        shell = loaded(desktop, LONDON, (0,0))
        assert shell.get_attribute("data-membership") == w0["membership_sha256"]
        counts0 = counts(desktop, w0)
        canvas = desktop.locator(".yp-viewport canvas")
        expect(canvas).to_have_count(1)
        expect(canvas).to_have_attribute("data-triangles", re.compile(r"^[1-9]\d*$"))
        assert canvas.evaluate("c => c.getContext('webgl2') !== null && !c.getContext('webgl2').isContextLost()")
        canvas.evaluate("c => { c.dataset.originalPreviewCanvas='yes'; }")
        picker = desktop.get_by_test_id("preview-building")
        pick = desktop.get_by_test_id("preview-selected")
        pickable = picker.locator("option").evaluate_all("o => o.map(v=>v.value)")
        stable = next(f["id"] for f in w0["buildings"] if f["id"] in overlap and f["id"] in pickable)
        picked_from_canvas = None
        for rx, rz in ((.51,.45),(.56,.48),(.40,.57),(.60,.55),(.45,.51),(.34,.43),(.61,.39),(.54,.30),
                       (.55,.59),(.38,.34),(.45,.61),(.59,.63)):
            box = canvas.bounding_box()
            canvas.click(position={"x": box["width"]*rx, "y": box["height"]*rz})
            if pick.count():
                picked_from_canvas = pick.get_attribute("data-id")
                break
        assert picked_from_canvas in pickable, picked_from_canvas
        picker.select_option(stable)
        expect(pick).to_have_attribute("data-id",stable)
        instance = pick.get_attribute("data-instance")
        desktop.get_by_test_id("preview-viewport").press("ArrowRight")
        loaded(desktop,LONDON,(1,0))
        counts1 = counts(desktop,w1)
        assert shell.get_attribute("data-membership") == w1["membership_sha256"]
        expect(pick).to_have_attribute("data-id",stable)
        expect(pick).to_have_attribute("data-instance",instance)
        expect(canvas).to_have_attribute("data-original-preview-canvas", "yes")
        assert any(r["changed"] for r in requests if r["x"]=="1")
        if args.desktop:
            desktop.screenshot(path=str(args.desktop), timeout=20000, animations="disabled")

        state["fail"] = True
        desktop.get_by_role("button", name="Move east").click()
        expect(shell.get_by_role("alert")).to_contain_text("last confirmed geometry stays visible")
        expect(shell).to_have_attribute("data-window","1,0")
        expect(pick).to_have_attribute("data-instance",instance)
        state["fail"] = False
        desktop.get_by_role("button", name="Retry").click()
        loaded(desktop,LONDON,(2,0))
        state["hold_x"] = "3"
        desktop.get_by_role("button", name="Move east").click()
        # Keep the old response pending. Change district before releasing the client request.
        expect(desktop.get_by_test_id("preview-status")).to_contain_text("3, 0")
        for _ in range(35):
            if state["held"]:
                break
            desktop.wait_for_timeout(40)
        assert state["held"], "expected a genuinely pending London response"
        desktop.get_by_label("Curated district").select_option(LAGOS)
        loaded(desktop,LAGOS,(0,0))
        expect(pick).to_have_count(0)
        expect(canvas).to_have_attribute("data-original-preview-canvas", "yes")
        late_results = []
        for held, deferred in state["held"]:
            try:
                held.fulfill(response=deferred)
                late_results.append("released")
            except PlaywrightError as exc:
                # A cancelled browser request may already have been removed.
                if not any(term in str(exc).lower() for term in
                           ("aborted", "cancelled", "canceled", "already handled", "invalid interception")):
                    raise
                late_results.append("cancelled")
        assert shell.get_attribute("data-membership")==lagos["membership_sha256"]
        counts_lagos = counts(desktop,lagos)
        lagos_manifest = json.load(op.open(args.api + f"/api/earth/district-tiles/{LAGOS}/manifest"))
        east = lagos_manifest["tile_extent_inclusive_xz"][2]
        for n in range(1,east+1):
            desktop.get_by_role("button", name="Move east").click()
            loaded(desktop,LAGOS,(n,0))
        expect(desktop.get_by_role("button", name="Move east")).to_be_disabled()
        expect(desktop.locator('[data-coverage="outside_snapshot_extent"]').first).to_be_visible()

        state["hold_x"] = "1"
        state["held"].clear()
        walk = setup({"width": 1100, "height": 800})
        walk.goto(origin + "/lab?previewDistrict=" + LONDON, wait_until="domcontentloaded")
        walk_shell = loaded(walk,LONDON,(0,0))
        walk.get_by_test_id("preview-building").select_option(stable)
        walk_pick = walk.get_by_test_id("preview-selected")
        walk_instance = walk_pick.get_attribute("data-instance")
        walk_canvas = walk.locator(".yp-viewport canvas")
        walk.get_by_role("button",name="First-person view").click()
        expect(walk_canvas).to_have_attribute("data-camera-x-z","48.000,48.000")
        walk_canvas.evaluate("""c => {
            c.trace = [];
            new MutationObserver(() => {
                const p = c.dataset.cameraXZ;
                if (p) c.trace.push(p.split(',').map(Number));
            }).observe(c, {attributes:true,attributeFilter:['data-camera-x-z']});
        }""")
        walk.keyboard.down("d")
        expect(walk.get_by_test_id("preview-walk-status")).to_have_text("Waiting for the next cell…",
                                                                       timeout=45000)
        for _ in range(50):
            if state["held"]:
                break
            walk.wait_for_timeout(50)
        assert len(state["held"]) == 1
        parked = walk_canvas.get_attribute("data-camera-x-z")
        assert 95.599 <= float(parked.split(",")[0]) < 96
        walk.wait_for_timeout(250)
        expect(walk_canvas).to_have_attribute("data-camera-x-z",parked)
        expect(walk_shell).to_have_attribute("data-window","0,0")
        state["hold_x"] = None
        held, deferred = state["held"].pop()
        held.fulfill(response=deferred)
        loaded(walk,LONDON,(1,0))
        walk.wait_for_function("Number(document.querySelector('.yp-viewport canvas').dataset.cameraXZ.split(',')[0])>97")
        walk.keyboard.up("d")
        trace = [[48,48]] + walk_canvas.evaluate("c=>c.trace")
        assert all(z == 48 for _,z in trace)
        assert all(0 <= b[0]-a[0] <= .402 for a,b in zip(trace,trace[1:]))
        expect(walk_pick).to_have_attribute("data-instance",walk_instance)
        expect(walk_shell).to_have_attribute("data-membership",w1["membership_sha256"])
        walk.keyboard.press("Escape")
        expect(walk_canvas).not_to_have_attribute("data-camera-x-z", re.compile(".+"))
        expect(walk.get_by_role("button",name="Move west")).to_be_enabled()
        walk.close()

        wall_results = {}
        for district, axis, hit_key, clear_key in ((LAGOS, 1, "s", "a"), (SF, 0, "d", "a")):
            wall = setup({"width":1000, "height":720})
            actual = oracle(district,0,0)
            edge, feature = first_edge(actual, axis, 1)
            assert 20 < edge < 48 and first_edge(actual, 0, -1)[0] > 6
            wall.goto(origin + "/lab?previewDistrict=" + district, wait_until="domcontentloaded")
            ws = loaded(wall,district,(0,0))
            cv = wall.locator(".yp-viewport canvas")
            assert feature in wall.get_by_test_id("preview-building").locator("option").evaluate_all("o=>o.map(x=>x.value)")
            wall.get_by_role("button", name="First-person view").click()
            expect(cv).to_have_attribute("data-camera-x-z","48.000,48.000")
            wall.keyboard.down(hit_key)
            expect(wall.get_by_test_id("preview-walk-status")).to_have_text(
                "A rendered wall blocks the camera.", timeout=40000)
            stopped = cv.get_attribute("data-camera-x-z")
            wall.wait_for_timeout(250)
            expect(cv).to_have_attribute("data-camera-x-z",stopped)
            wall.keyboard.up(hit_key)
            coords = tuple(map(float, stopped.split(",")))
            gap = 48 + edge - coords[axis]
            assert .178 <= gap <= .583 and coords[1-axis] == 48, (gap,coords)
            expect(ws).to_have_attribute("data-window","0,0")
            # Retreat before testing an independently clear point path.
            wall.keyboard.down("w" if axis == 1 else "a")
            wall.wait_for_function(
                "(v)=>Number(document.querySelector('.yp-viewport canvas').dataset.cameraXZ.split(',')[v[0]])<v[1]",
                arg=[axis,coords[axis]-2])
            wall.keyboard.up("w" if axis == 1 else "a")
            wall.keyboard.press("Escape")
            wall.get_by_role("button", name="First-person view").click()
            expect(cv).to_have_attribute("data-camera-x-z","48.000,48.000")
            wall.keyboard.down(clear_key)
            wall.wait_for_function("Number(document.querySelector('.yp-viewport canvas').dataset.cameraXZ.split(',')[0])<43")
            wall.keyboard.up(clear_key)
            wall_results[district] = {"feature":feature,"oracle_distance_m":edge,
                                      "stopped_xz":coords,"gap_m":gap,"clear_control":True}
            if district == SF:
                wall.keyboard.press("Escape")
                wall.get_by_role("button", name="Move north").click()
                loaded(wall,SF,(0,-1))
                wall.get_by_role("button", name="First-person view").click()
                expect(wall.get_by_test_id("preview-walk-status")).to_contain_text("center is obstructed")
                expect(cv).not_to_have_attribute("data-camera-x-z", re.compile(".+"))
                wall_results[district]["obstructed_center_refused"] = True
            wall.close()

        terrain_results = {}
        for d in (LONDON,LAGOS,SF):
            surface = setup({"width":1170,"height":800})
            surface.goto(origin+"/lab?previewDistrict="+d,wait_until="domcontentloaded")
            loaded(surface,d,(0,0))
            c=surface.locator(".yp-viewport canvas")
            c.evaluate("c=>c.dataset.singleOriginal='yes'")
            surface.get_by_role("button",name="Open terrain reference").click()
            panel=surface.get_by_test_id("preview-terrain")
            expect(panel).to_contain_text("11 × 11")
            expect(c).to_have_attribute("data-terrain-triangles","200")
            expect(surface.get_by_role("button",name="First-person view")).to_be_disabled()
            expect(surface.get_by_test_id("preview-building")).to_be_disabled()
            surface.get_by_role("button",name="Sample current cell center").click()
            probe=surface.get_by_test_id("preview-terrain-probe")
            assert abs(float(probe.get_attribute("data-probe").split(",")[2])-independent_terrain(d,48,48))<1e-7
            center=float(probe.get_attribute("data-probe").split(",")[2])
            b=c.bounding_box()
            c.click(position={"x":b["width"]*.48,"y":b["height"]*.52})
            v=list(map(float,probe.get_attribute("data-probe").split(",")))
            assert (v[0],v[1])!=(48,48) and abs(v[2]-independent_terrain(d,*v[:2]))<1e-7
            terrain_results[d]={"center_m_as_stored":center,"picked_point":v}
            if d==SF:
                source = json.loads((ROOT.parent/"src/ymir/data/sf_relief_reference.json").read_text())
                surface.get_by_role("button",name="Compare relative elevation with USGS").click()
                relief=surface.get_by_test_id("preview-relief")
                expect(relief).to_contain_text("The vertical datums are not aligned")
                expect(relief.get_by_role("img")).to_be_visible()
                expect(relief.locator("polyline")).to_have_count(2)
                for idx in (0,5):
                    relief.get_by_label("East–west profile").select_option(str(idx))
                    ref=source["profiles"][idx]
                    gap=max(abs(a-b) for a,b in zip(ref["stored_rel_m"],ref["usgs_rel_m"]))
                    expect(surface.get_by_test_id("preview-relief-gap")).to_contain_text(f"{gap:.2f} m")
                relief.get_by_text("Seven matched coordinates").click()
                expect(relief.get_by_role("row")).to_have_count(8)
                terrain_results[d]["two_real_relative_profiles"] = True
            else:
                expect(surface.get_by_role("button",name="Compare relative elevation with USGS")).to_have_count(0)
            if d==LAGOS:
                for x in range(1,east+1):
                    surface.get_by_role("button",name="Move east").click()
                    loaded(surface,LAGOS,(x,0))
                surface.get_by_role("button",name="Sample current cell center").click()
                expect(probe).to_contain_text("Outside the stored grid")
                assert probe.get_attribute("data-probe") is None
            surface.get_by_role("button",name="Return to footprints").click()
            expect(c).not_to_have_attribute("data-terrain-triangles",re.compile(".+"))
            expect(c).to_have_attribute("data-single-original","yes")
            if d==LAGOS:
                for x in reversed(range(east)):
                    surface.get_by_role("button",name="Move west").click()
                    loaded(surface,LAGOS,(x,0))
            expect(surface.get_by_test_id("preview-building")).to_be_enabled()
            if d==SF:
                state["fail_terrain"]=True
                surface.get_by_role("button",name="Open terrain reference").click()
                expect(surface.get_by_text("Terrain reference unavailable. The footprint view is unchanged.")).to_be_visible()
                expect(c).not_to_have_attribute("data-terrain-triangles",re.compile(".+"))
                state["fail_terrain"]=False
            surface.close()

        mobile = setup({"width":390, "height":844}, True)
        mobile.goto(origin + "/lab?previewDistrict=" + LAGOS, wait_until="domcontentloaded")
        loaded(mobile,LAGOS,(0,0))
        assert mobile.evaluate("()=>document.querySelector('.yp-shell').scrollWidth===document.querySelector('.yp-shell').clientWidth")
        mobile.get_by_role("button", name="Move north").click()
        loaded(mobile,LAGOS,(0,-1))
        expect(mobile.locator(".yp-viewport canvas")).to_have_count(1)
        if args.mobile:
            mobile.screenshot(path=str(args.mobile), timeout=20000, full_page=False, animations="disabled")
        desktop.get_by_role("link", name="Full lab").click()
        expect(desktop.get_by_test_id("district-preview")).to_have_count(0)
        expect(desktop.get_by_test_id("btn-district-london")).to_have_class(re.compile("primary"))
        assert not errors, errors
        browser.close()
    static.shutdown()
    print(json.dumps({
        "default_lab_entry_unchanged": True, "london_origin_drawn_counts":counts0,
        "london_east_drawn_counts":counts1,"lagos_origin_drawn_counts":counts_lagos,
        "retained_selected_feature":stable,"actual_canvas_picked_feature":picked_from_canvas,
        "retained_mesh_instance_and_canvas":True,"failed_move_kept_confirmed_geometry":True,
        "exact_failed_coordinate_retry":True, "district_switch_cleared_selection":True,
        "mobile_controls_and_no_horizontal_overflow":True,
        "full_lab_return":True,"outside_extent_labeled_and_blocked":True,
         "held_london_request_did_not_overwrite_lagos":bool(late_results),
        "first_person": {"samples":len(trace), "parked":parked, "last_x":trace[-1][0],
                         "max_step":max(b[0]-a[0] for a,b in zip(trace,trace[1:])),
                         "retained_mesh_instance":True},
        "rendered_wall_controls":wall_results,"terrain_probes":terrain_results,
        "late_delivery_outcomes":late_results, "requests":requests,
    },indent=2))


if __name__ == "__main__":
    main()

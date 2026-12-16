"""Check 3D editing, exported decisions and restoration in a clean offline session."""

import argparse
import json
import math
import struct
from pathlib import Path
from tempfile import TemporaryDirectory

from check_shared_plans import chrome_executable, fresh_session, local_server
from playwright.sync_api import expect, sync_playwright


def control(page, name):
    return page.get_by_test_id("roof-" + name)


def opened(page, base):
    assert page.goto(base).ok
    with page.expect_response(base + "/api/earth/roof-layout") as preview:
        control(page, "open").click()
    assert preview.value.ok, preview.value.text()[:200]
    expect(control(page, "canvas")).to_be_visible()


def download(page, button, path):
    with page.expect_download() as event:
        control(page, button).click()
    event.value.save_as(path)
    return json.loads(path.read_bytes())


def check_export(page, layout, path):
    with page.expect_download() as event:
        control(page, "glb").click()
    event.value.save_as(path)
    data = path.read_bytes()
    magic, version, length, size, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, length, kind) == (b"glTF", 2, len(data), b"JSON")
    doc = json.loads(data[20 : 20 + size])
    meta = doc["scenes"][doc["scene"]]["extras"]
    assert meta["slots_sha256"] == layout["slots_sha256"] and meta["excluded"] == [3]
    assert meta["source"] == layout["source"]
    # Check actual triangle winding and area in the binary payload. Side walls
    # alone have the same bounding box as a closed building.
    building = next(n for n in doc["nodes"] if n["name"] == "Footprint")
    primitive = doc["meshes"][building["mesh"]]["primitives"][0]
    assert "indices" not in primitive
    accessor = doc["accessors"][primitive["attributes"]["POSITION"]]
    assert accessor["componentType"] == 5126 and accessor["type"] == "VEC3"
    view = doc["bufferViews"][accessor["bufferView"]]
    offset = 28 + size + view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
    vertices = [
        struct.unpack_from("<fff", data, offset + i * view.get("byteStride", 12))
        for i in range(accessor["count"])
    ]
    top = bottom = 0.0
    for i in range(0, len(vertices), 3):
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = vertices[i : i + 3]
        signed = ((bz - az) * (cx - ax) - (bx - ax) * (cz - az)) / 2
        if signed > 0:
            assert all(math.isclose(y, layout["height_m"], abs_tol=1e-5) for y in (ay, by, cy))
            top += signed
        elif signed < 0:
            assert all(abs(y) < 1e-5 for y in (ay, by, cy))
            bottom -= signed
    ring = layout["polygon_m"]
    area = (
        abs(sum(a * d - b * c for (a, b), (c, d) in zip(ring, ring[1:] + ring[:1], strict=True)))
        / 2
    )
    assert all(math.isclose(candidate, area, rel_tol=1e-6) for candidate in (top, bottom))
    print("Verified top and base areas", top, bottom, "against", area, flush=True)
    ox, oz = meta["district_origin_xz_m"]
    nodes = [n for n in doc["nodes"] if n["name"].startswith("Module_")]
    assert len(nodes) == 39 and len(doc["nodes"]) == 40
    assert {n["extras"]["slot_index"] for n in nodes} == set(range(40)) - {3}
    for node in nodes:
        x, y, z = node["translation"]
        cx, cz = layout["centers_m"][node["extras"]["slot_index"]]
        assert math.isclose(cx, x + ox, abs_tol=1e-6) and math.isclose(cz, z + oz, abs_tol=1e-6)
        assert math.isclose(y, layout["height_m"] + node["extras"]["display_offset_m"])
        primitive = doc["meshes"][node["mesh"]]["primitives"][0]
        pos = doc["accessors"][primitive["attributes"]["POSITION"]]
        for axis, dim in [(0, "width_m"), (2, "length_m")]:
            assert math.isclose(pos["max"][axis] - pos["min"][axis], layout[dim], abs_tol=1e-6)
    print("GLB matches the edited grid at every active slot.", flush=True)


def edit(page, base, evidence):
    opened(page, base)
    c = lambda name: control(page, name)
    target = "osm_193054131"
    c("building").select_option(target)
    if c("build").is_enabled():
        with page.expect_response(base + "/api/earth/roof-layout") as preview:
            c("build").click()
        layout = preview.value.json()
    else:
        layout = page.request.post(
            "/api/earth/roof-layout",
            data={
                "district_id": "sf_embarcadero",
                "building_id": target,
                "rotate": False,
                "gap_mm": 50,
                "clearance_mm": 1000,
            },
        ).json()
    expect(c("count")).to_have_text("40")
    c("canvas").press("ArrowRight")
    c("canvas").press("Enter")
    expect(c("count")).to_have_text("39")
    c("undo").click()
    expect(c("count")).to_have_text("40")
    c("top").click()
    box = c("canvas").bounding_box()
    xs, zs = zip(*layout["polygon_m"], strict=True)
    scale = min(box["width"], box["height"]) / (
        1.28 * math.hypot(max(xs) - min(xs), max(zs) - min(zs))
    )
    x, z = layout["centers_m"][3]
    c("canvas").click(
        position={
            "x": box["width"] / 2 + (x - (min(xs) + max(xs)) / 2) * scale,
            "y": box["height"] / 2 + (z - (min(zs) + max(zs)) / 2) * scale,
        }
    )
    expect(c("count")).to_have_text("39")
    c("battery").fill("35")
    c("run").click()
    expect(c("results")).to_be_visible()
    c("reset").click()
    page.mouse.move(2, 2)
    page.screenshot(path=evidence / "roof.png")
    c("top").click()
    page.screenshot(path=evidence / "plan.png")
    check_export(page, layout, evidence / "roof.glb")
    draft = download(page, "save", evidence / "design.json")
    assert draft["roof_design"]["excluded"] == [3]
    bundle = download(page, "proof", evidence / "proof.json")
    assert bundle["inputs"]["roof_design"] == draft["roof_design"]
    assert bundle["inputs"]["module_count"] == 39 and bundle["inputs"]["battery_kwh"] == 35
    assert bundle["inputs"]["pv_kwp"] == 16.38
    assert bundle["calibration_status"] == "NOT_YET_CALIBRATED"
    verdict = page.request.post("/api/proofpack/verify", data=bundle).json()
    assert verdict["verified"] and verdict["claims_match"]
    (evidence / "verified.json").write_text(json.dumps(verdict, indent=2))
    c("rotate").check()
    expect(c("results")).to_have_count(0)
    expect(c("run")).to_be_disabled()
    c("build").click()
    expect(c("run")).to_be_enabled()
    c("close").click()
    print("Edited by keyboard and pointer. Verified proof.", flush=True)


def restore(page, base, evidence):
    opened(page, base)
    c = lambda name: control(page, name)
    for name in ["design.json", "proof.json"]:
        with page.expect_response(base + "/api/earth/roof-layout") as request:
            c("file").set_input_files(evidence / name)
        assert request.value.ok
        expect(c("count")).to_have_text("39")
        expect(c("battery")).to_have_value("35")
        c("run").click()
        expect(c("results")).to_be_visible()
        expected = json.loads((evidence / "proof.json").read_bytes())
        assert expected["run_id"] in c("proof").get_attribute("href")
    altered = json.loads((evidence / "design.json").read_bytes())
    altered["roof_design"]["slots_sha256"] = "0" * 64
    c("file").set_input_files(
        {
            "name": "altered.json",
            "mimeType": "application/json",
            "buffer": json.dumps(altered).encode(),
        }
    )
    expect(c("error")).to_contain_text("does not match")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(c("canvas")).to_be_visible()
    assert c("studio").evaluate("el => el.scrollWidth <= el.clientWidth+1")
    page.screenshot(path=evidence / "narrow.png")
    print("Reopened design and proof, rejected changed grid, checked narrow screen.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    evidence = parser.parse_args().folder
    evidence.mkdir(parents=True, exist_ok=False)
    expect.set_options(timeout=90000)
    with (
        TemporaryDirectory(prefix="ymir-roof-") as folder,
        local_server(Path(folder), "roof.log") as base,
        sync_playwright() as pw,
    ):
        browser = pw.chromium.launch(
            executable_path=chrome_executable(None),
            args=[
                "--disable-background-networking",
                "--no-proxy-server",
                "--enable-unsafe-swiftshader",
            ],
        )
        try:
            for check in (edit, restore):
                with fresh_session(browser, base) as page:
                    page.on("pageerror", lambda error: print(str(error)[:200], flush=True))
                    try:
                        check(page, base, evidence)
                    except Exception:
                        page.screenshot(path=evidence / "failure.png")
                        raise
        finally:
            browser.close()


if __name__ == "__main__":
    main()

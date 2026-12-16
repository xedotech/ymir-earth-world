"""Exercise both station replays and reverify the downloaded claims offline."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from check_shared_plans import chrome_executable, fresh_session, local_server
from playwright.sync_api import expect, sync_playwright


def check(page, base, evidence):
    assert page.goto(base).ok
    panel = page.get_by_test_id("solar-panel")
    panel.locator("summary").first.click()

    def control(name):
        return panel.get_by_test_id("solar-" + name)

    for station in ("92826", "54808"):
        control("station").select_option(station)
        expect(control("result")).to_have_count(0)
        control("run").click()
        expect(control("result")).to_contain_text("720 hours")
        expect(control("time")).to_contain_text("2026-06-01 00:00 UTC")
        control("hour").press("End")
        expect(control("time")).to_contain_text("2026-06-30 23:00 UTC")
        assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        with page.expect_download() as event:
            control("proof").click()
        path = evidence / f"{station}.json"
        event.value.save_as(path)
        bundle = json.loads(path.read_bytes())
        assert bundle["inputs"]["solar_benchmark"] == station
        assert control("source").get_attribute("href") == bundle["inputs"]["source_url"]
        assert bundle["calibration_status"] == "NOT_YET_CALIBRATED"
        assert all(c["passed"] for c in bundle["checks"])
        verdict = page.request.post("/api/proofpack/verify", data=bundle).json()
        assert verdict["verified"] and verdict["claims_match"]
        (evidence / f"{station}-verified.json").write_text(json.dumps(verdict, indent=2))
        print(station, [round(c["quantity"]["value"], 4) for c in bundle["claims"]], flush=True)
    control("pv").fill("0")
    expect(control("result")).to_have_count(0)
    assert not control("pv").evaluate("el => el.validity.valid")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    args = parser.parse_args()
    args.folder.mkdir(parents=True, exist_ok=False)
    expect.set_options(timeout=90000)
    with (
        TemporaryDirectory(prefix="ymir-solar-") as folder,
        local_server(Path(folder), "solar.log") as base,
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
            with fresh_session(browser, base) as page:
                check(page, base, args.folder)
        finally:
            browser.close()

"""Reproduce a synthetic SF comparison in a separate workspace and reuse its plans in Lagos."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from check_shared_plans import (
    PANEL,
    PREVIEW,
    RESULT,
    assert_rendered_quantities,
    chrome_executable,
    fresh_session,
    json_response,
    local_server,
    table_rows,
    verify_export,
)
from playwright.sync_api import expect, sync_playwright


def check(page, base, packet, evidence):
    original = json.loads(packet.read_bytes())
    assert "San Francisco" in original["inputs"]["location_name"]
    assert page.goto(base).ok
    district = page.get_by_test_id("district-environment")
    expect(district).to_contain_text("San Francisco")
    page.get_by_test_id("btn-district-lagos").click()
    expect(district).to_contain_text("Lagos")
    panel = page.get_by_test_id(PANEL)
    panel.locator("summary").first.click()
    picker = panel.get_by_label("Comparison Proof Pack file")
    hours = panel.get_by_label("Hours per day")
    unchanged = hours.input_value()
    broken = {**original, "bundle_sha256": "0" * 64}
    endpoint = base + "/api/microgrid/review-proof"
    with page.expect_response(endpoint) as rejected:
        picker.set_input_files(
            {
                "name": "altered.json",
                "mimeType": "application/json",
                "buffer": json.dumps(broken).encode(),
            }
        )
    assert rejected.value.status == 422
    expect(panel.get_by_role("status")).to_contain_text("Could not reproduce")
    expect(panel.get_by_test_id(PREVIEW)).to_have_count(0)
    expect(hours).to_have_value(unchanged)

    def preview():
        with page.expect_response(endpoint) as checked:
            picker.set_input_files(packet)
        response = json_response(checked.value)
        assert response["source_bundle_sha256"] == original["bundle_sha256"]
        assert response["source"]["run_id"] == original["run_id"]
        transfer = panel.get_by_test_id("plan-transfer")
        expect(transfer).to_contain_text("San Francisco")
        expect(transfer).to_contain_text("Lagos")
        expect(hours).to_have_value(unchanged)
        return panel.get_by_test_id(PREVIEW)

    review = preview()
    review.get_by_role("button", name="Keep current plans").click()
    expect(review).to_have_count(0)
    expect(hours).to_have_value(unchanged)
    review = preview()
    previous = verify_export(
        page, review.get_by_text("Current Proof Pack", exact=True), "lagos-previous", evidence
    )
    proposed = verify_export(
        page, review.get_by_text("Proposed Proof Pack", exact=True), "lagos-proposed", evidence
    )
    assert_rendered_quantities(table_rows(review), previous, proposed, preview=True)
    assert proposed["inputs"]["plans"] == original["inputs"]["plans"]
    assert "Lagos" in proposed["inputs"]["location_name"]
    for key, value in previous["inputs"].items():
        if key != "plans":
            assert proposed["inputs"][key] == value
    assert proposed["hashes"]["inputs_sha256"] != original["hashes"]["inputs_sha256"]
    review.get_by_role("button", name="Adopt revisions").click()
    result = panel.get_by_test_id(RESULT)
    assert_rendered_quantities(table_rows(result), previous, proposed, preview=False)
    with page.expect_download() as download:
        result.get_by_text("Save transfer record", exact=True).click()
    target = evidence / "transfer.json"
    download.value.save_as(target)
    receipt = json.loads(target.read_text(encoding="utf-8"))
    assert receipt["source_bundle_sha256"] == original["bundle_sha256"]
    for key, bundle in (("source", original), ("previous", previous), ("adopted", proposed)):
        ref = receipt[key]
        assert ref["run_id"] == bundle["run_id"]
        assert all(ref[k] == v for k, v in bundle["hashes"].items())
    assert receipt["source"]["plan_digests"] == receipt["adopted"]["plan_digests"]
    changes = {row["key"]: row["local"] for row in receipt["overrides"]}
    assert changes == {
        key: value for key, value in proposed["inputs"].items() if value != original["inputs"][key]
    }
    print(f"PASS {original['run_id']} -> {proposed['run_id']}, {len(changes)} changed site inputs")
    print(
        "Rejected modified file, preserved original on decline, verified both proofs and receipt."
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("proof", type=Path, help="first-proposed.json from check_shared_plans.py")
    parser.add_argument("evidence", type=Path, help="New output folder for synthetic evidence")
    args = parser.parse_args()
    args.evidence.mkdir(parents=True, exist_ok=False)
    expect.set_options(timeout=90_000)
    with (
        TemporaryDirectory(prefix="ymir-site-transfer-") as folder,
        local_server(Path(folder), "review.log") as base,
        sync_playwright() as playwright,
    ):
        browser = playwright.chromium.launch(
            executable_path=chrome_executable(None),
            args=[
                "--disable-background-networking",
                "--no-proxy-server",
                "--enable-unsafe-swiftshader",
            ],
        )
        try:
            with fresh_session(browser, base) as page:
                check(page, base, args.proof.resolve(), args.evidence)
        finally:
            browser.close()


if __name__ == "__main__":
    main()

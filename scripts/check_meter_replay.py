"""Verify the meter UI in an isolated temporary workspace with outbound traffic blocked."""

import json
from pathlib import Path
from tempfile import TemporaryDirectory

from check_shared_plans import chrome_executable, fresh_session, local_server
from playwright.sync_api import expect, sync_playwright


def check(page, base, folder):
    assert page.goto(base).ok
    panel = page.get_by_test_id("meter-replay-panel")
    panel.locator("summary").first.click()

    def control(name):
        return panel.get_by_test_id("meter-" + name)

    def download(name):
        with page.expect_download() as event:
            control(name).click()
        path = folder / event.value.suggested_filename
        event.value.save_as(path)
        return path

    csv = download("sample-csv")
    manifest = download("sample-manifest")
    control("run-synthetic").click()
    expect(control("result")).to_contain_text("Synthetic replay")
    receipt = download("download-receipt")
    record = json.loads(receipt.read_bytes())
    assert record["hours"] == 336 and not record["gates"]["import_mae"]
    control("clear").click()
    for name, path in [("csv", csv), ("manifest", manifest), ("receipt", receipt)]:
        control(name + "-file").set_input_files(path)
    control("attestation").check()
    control("run-site").click()
    expect(control("verification")).to_contain_text("independently reproduced")
    control("receipt-file").set_input_files(
        {
            "name": "changed.json",
            "mimeType": "application/json",
            "buffer": receipt.read_bytes() + b" ",
        }
    )
    control("run-site").click()
    expect(control("error")).to_contain_text("Receipt mismatch")
    expect(control("result")).to_have_count(0)
    print("Verified sample downloads, holdout gate, receipt replay and tamper rejection.")


if __name__ == "__main__":
    expect.set_options(timeout=90000)
    with (
        TemporaryDirectory(prefix="ymir-meter-") as folder,
        local_server(Path(folder), "meter.log") as base,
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
                check(page, base, Path(folder))
        finally:
            browser.close()

"""Exercise shared microgrid plans on a built Ymir app and disposable SQLite workspace.

From the repository root, after building web/dist:
    uv run --locked --with playwright==1.58.0 python scripts/check_shared_plans.py

Uses local Google Chrome by default. Pass --browser with a Chromium executable
or install Playwright Chromium and pass --browser playwright.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from ymir.kernel.spec import sha256_of

ROOT = Path(__file__).resolve().parents[1]
PANEL = "microgrid-plans"
PREVIEW = "microgrid-revision-preview"
RESULT = "microgrid-plan-result"
PLAN_PATH = "/api/microgrid/plan-revisions"
COMPARISON_PATH = "/api/packs/microgrid_plan_comparison/run"
FIRST_HOURS = 2
LATER_HOURS = 3


def chrome_executable(value):
    if value == "playwright":
        return None
    if value:
        return str(Path(value).resolve(strict=True))
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser"):
        if path := shutil.which(name):
            return path
    candidates = [
        Path(os.environ[name]) / "Google/Chrome/Application/chrome.exe"
        for name in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")
        if name in os.environ
    ]
    candidates.append(Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"))
    for path in candidates:
        if path.is_file():
            return str(path)
    raise SystemExit("Chrome was not found. Pass --browser PATH or --browser playwright.")


@contextmanager
def local_server(workspace, log_name, port=0):
    log_path = workspace / log_name
    isolated_keys = {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"}
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith("YMIR_") and key.upper() not in isolated_keys
    }
    # Use the real bundled district and modeled weather fallback without live providers.
    environment.update(
        HTTP_PROXY="http://127.0.0.1:0",
        HTTPS_PROXY="http://127.0.0.1:0",
        ALL_PROXY="http://127.0.0.1:0",
        NO_PROXY="127.0.0.1,localhost",
    )
    launcher = (
        "from pathlib import Path\n"
        "import os, threading, uvicorn\n"
        "from ymir.engines import cesium_local\n"
        "cesium_local.default_local_config_path = lambda: Path('config/cesium.local.json')\n"
        f"config = uvicorn.Config('ymir.api.server:app', host='127.0.0.1', port={port})\n"
        "config.load()\n"
        "server = uvicorn.Server(config)\n"
        "def shutdown():\n"
        "    os.read(0, 1)\n"
        "    server.should_exit = True\n"
        "threading.Thread(target=shutdown, daemon=True).start()\n"
        "server.run()\n"
    )
    with log_path.open("wb") as log:
        server = subprocess.Popen(
            [sys.executable, "-c", launcher],
            cwd=workspace,
            env=environment,
            stdin=subprocess.PIPE,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        try:
            deadline = time.monotonic() + 420
            while server.poll() is None and time.monotonic() < deadline:
                contents = log_path.read_text(encoding="utf-8", errors="replace")
                if address := re.search(r"Uvicorn running on (http://127\.0\.0\.1:\d+)", contents):
                    break
                time.sleep(0.2)
            else:
                raise RuntimeError(f"Isolated API failed to start. See {log_path.name} below.")
            yield address[1]
        except Exception:
            print(log_path.read_text(encoding="utf-8", errors="replace")[-6000:], file=sys.stderr)
            raise
        finally:
            # Signal the actual Uvicorn interpreter, including behind a Windows venv launcher.
            server.stdin.close()
            try:
                server.wait(timeout=45)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=10)
                raise RuntimeError("The isolated API did not shut down cleanly.") from None


@contextmanager
def fresh_session(browser, base):
    context = browser.new_context(base_url=base, viewport={"width": 1440, "height": 960})
    try:
        context.route(re.compile(rf"^(?!{re.escape(base)}/).*"), lambda route: route.abort())
        context.set_default_timeout(90_000)
        yield context.new_page()
    finally:
        context.close()


def json_response(response, expected_status=200):
    assert response.status == expected_status, f"HTTP {response.status} from {response.url}"
    return response.json()


def publish(page, base, hours):
    panel = page.get_by_test_id(PANEL)
    panel.get_by_label("Hours per day").fill(str(hours))
    label = panel.get_by_label("Revision to publish").locator("option:checked")
    revision = int(label.text_content().rsplit("r", 1)[1])
    with page.expect_response(lambda response: response.url == f"{base}{PLAN_PATH}") as result:
        panel.get_by_role("button", name="Publish plan link").click()
    publication = json_response(result.value, expected_status=201)
    expect(panel.get_by_role("status")).to_have_text("Plan revision published to this workspace.")
    link = panel.get_by_label("Published plan link")
    expect(link).to_be_visible()
    url = link.input_value()
    assert url == f"{base}/?plan={publication['digest']}"
    assert re.fullmatch(r"[0-9a-f]{64}", publication["digest"])
    plan = publication["revision"]
    assert plan["kind"] == "ev_charging" and plan["duration_hours"] == hours
    assert plan["revision"] == revision and publication["digest"] == sha256_of(plan)
    print(f"Published r{revision} ({hours} h/day), {publication['digest']}", file=sys.stderr)
    return url, publication


def verify_export(page, link, name, evidence):
    path = link.get_attribute("href")
    assert path and re.fullmatch(r"/api/proofpack/[^/]+/json", path), path
    response = page.request.get(path)
    bundle = json_response(response)
    assert response.headers["content-disposition"].startswith("attachment;")
    assert bundle["run_id"] == path.split("/")[3]
    assert bundle["pack_id"] == "microgrid_plan_comparison" and bundle["envelope_inside"]
    assert len(bundle["claims"]) == 6 and all(check["passed"] for check in bundle["checks"])
    verdict = json_response(
        page.request.post(
            "/api/proofpack/verify",
            data=response.body(),
            headers={"Content-Type": "application/json"},
        )
    )
    for field in ("verified", "manifest_intact", "inputs_match", "outputs_match", "claims_match"):
        assert verdict[field] is True, verdict
    if evidence is not None:
        (evidence / f"{name}.json").write_bytes(response.body())
    print(f"Verified {name}, run {bundle['run_id']}", file=sys.stderr)
    return bundle


def quantities(bundle):
    return [(claim["quantity"]["value"], claim["quantity"]["unit"]) for claim in bundle["claims"]]


def assert_rendered_quantities(rows, current_proof, proposed_proof, preview):
    assert len(rows) == 3, rows
    current = quantities(current_proof)
    proposed = quantities(proposed_proof)
    for index, cells in enumerate(rows):
        if preview:
            before, after = current[index + 3], proposed[index + 3]
            actual = [(float(cell), after[1]) for cell in cells[1:3]]
            assert cells[0].endswith(f"({after[1]})")
            assert math.isclose(float(cells[3]), after[0] - before[0], abs_tol=0.00501)
        else:
            before, after = proposed[index], proposed[index + 3]
            actual = [
                (float(value), unit) for value, unit in (cell.split(" ", 1) for cell in cells[1:])
            ]
        for (value, unit), (expected_value, expected_unit) in zip(
            actual, (before, after), strict=True
        ):
            assert unit == expected_unit
            assert math.isclose(value, expected_value, abs_tol=0.00501), cells


def solves_revision(response, revision):
    if response.request.method != "POST" or not response.url.endswith(COMPARISON_PATH):
        return False
    return revision in response.request.post_data_json["spec"]["plans"]


def read_and_adopt(page, link, publication, name, evidence):
    assert page.goto(link).ok
    panel = page.get_by_test_id(PANEL)
    expect(panel).to_have_attribute("open", "")
    expect(panel.get_by_label("Plan JSON or share link")).to_have_value(link)
    hours = panel.get_by_label("Hours per day")
    starter_hours = hours.input_value()
    revision = publication["revision"]
    assert starter_hours != str(revision["duration_hours"])
    baseline = panel.get_by_text(re.compile(r"^Baseline .*kWp solar"))
    baseline_text = baseline.inner_text()

    with (
        page.expect_response(
            lambda response: response.url.endswith(f"{PLAN_PATH}/{publication['digest']}")
        ) as fetched,
        page.expect_response(lambda response: solves_revision(response, revision)) as solved,
    ):
        panel.get_by_role("button", name="Preview revisions").click()
    assert json_response(fetched.value) == publication
    comparison = json_response(solved.value)
    assert {**revision, "sha256": publication["digest"]} in comparison["series"]["plans"]
    preview = panel.get_by_test_id(PREVIEW)
    expect(preview).to_contain_text(f"Proposed charging r{revision['revision']}")
    expect(baseline).to_have_text(baseline_text)
    expect(hours).to_have_value(starter_hours)
    current_link = preview.get_by_role("link", name="Current Proof Pack", exact=True)
    proposed_link = preview.get_by_role("link", name="Proposed Proof Pack", exact=True)
    current_href, proposed_href = (
        current_link.get_attribute("href"),
        proposed_link.get_attribute("href"),
    )
    current = verify_export(page, current_link, f"{name}-current", evidence)
    proposed = verify_export(page, proposed_link, f"{name}-proposed", evidence)
    assert current["run_id"] != proposed["run_id"]
    assert {key: value for key, value in current["inputs"].items() if key != "plans"} == {
        key: value for key, value in proposed["inputs"].items() if key != "plans"
    }
    assert quantities(current)[:3] == quantities(proposed)[:3]
    assert quantities(current)[3:] != quantities(proposed)[3:]
    assert revision in proposed["inputs"]["plans"]
    assert revision not in current["inputs"]["plans"]
    assert comparison["run_id"] == proposed["run_id"]
    assert proposed["inputs"]["location_id"] == "san_francisco_embarcadero"
    assert proposed["hashes"] == {
        "inputs_sha256": comparison["inputs_sha256"],
        "outputs_sha256": comparison["outputs_sha256"],
    }
    assert_rendered_quantities(table_rows(preview), current, proposed, preview=True)

    preview.get_by_role("button", name="Adopt revisions").click()
    expect(preview).to_have_count(0)
    expect(hours).to_have_value(str(revision["duration_hours"]))
    expect(baseline).to_have_text(baseline_text)
    result = panel.get_by_test_id(RESULT)
    expect(result.get_by_role("link", name="Proof Pack", exact=True)).to_have_attribute(
        "href", proposed_href
    )
    expect(result.get_by_role("link", name="Previous Proof Pack", exact=True)).to_have_attribute(
        "href", current_href
    )
    assert_rendered_quantities(table_rows(result), current, proposed, preview=False)
    return {
        "link": link,
        "publication": publication,
        "current_run": current["run_id"],
        "proposed_run": proposed["run_id"],
        "hashes": proposed["hashes"],
        "quantities": quantities(proposed),
        "comparison_cache_hit": comparison["cache_hit"],
    }


def table_rows(container):
    return [
        row.locator("th, td").all_text_contents() for row in container.locator("tbody tr").all()
    ]


def verify_scope(page, base, publication):
    # Exercise the Host and Origin checks through a loopback socket only.
    denied = {"Host": "review.invalid"}
    path = f"{PLAN_PATH}/{publication['digest']}"
    assert json_response(page.request.get(path, headers=denied)) == publication
    plan = publication["revision"]
    assert page.request.post(PLAN_PATH, data=plan, headers=denied).status == 403
    assert (
        page.request.post(PLAN_PATH, data=plan, headers={"Origin": "https://review.invalid"}).status
        == 403
    )
    assert page.request.get(f"{PLAN_PATH}/invalid").status == 404
    page.goto(f"{base}/?plan=invalid")
    panel = page.get_by_test_id(PANEL)
    panel.get_by_role("button", name="Preview revisions").click()
    expect(panel.get_by_role("status")).to_have_text(
        "This link does not identify a published Ymir plan."
    )
    expect(panel.get_by_test_id(PREVIEW)).to_have_count(0)


def run(browser, workspace, evidence, first_server, base):
    with first_server:
        with fresh_session(browser, base) as publisher:
            assert (
                json_response(publisher.request.get("/api/health"))["database_backend"]
                == "sqlite-wal"
            )
            print(f"Isolated SQLite preview ready at {base}", file=sys.stderr)
            assert publisher.goto(base).ok
            panel = publisher.get_by_test_id(PANEL)
            panel.get_by_text("Compare microgrid plans", exact=True).click()
            panel.get_by_role("button", name="Share or import plans").click()
            old_link, old_plan = publish(publisher, base, FIRST_HOURS)
            with fresh_session(browser, base) as reader:
                first = read_and_adopt(reader, old_link, old_plan, "first", evidence)
            new_link, new_plan = publish(publisher, base, LATER_HOURS)
            assert old_link != new_link
            assert new_plan["revision"]["revision"] > old_plan["revision"]["revision"]
        with fresh_session(browser, base) as reader:
            newer = read_and_adopt(reader, new_link, new_plan, "newer", evidence)
        with fresh_session(browser, base) as reader:
            pinned = read_and_adopt(reader, old_link, old_plan, "after-new-publication", evidence)
            verify_scope(reader, base, old_plan)

    port = urlsplit(base).port
    with local_server(workspace, "restart.log", port) as restarted_base:
        assert base == restarted_base
        with fresh_session(browser, base) as reader:
            restarted = read_and_adopt(reader, old_link, old_plan, "after-restart", evidence)
    for replay in (pinned, restarted):
        assert replay["hashes"] == first["hashes"] and replay["quantities"] == first["quantities"]
        assert replay["proposed_run"] == first["proposed_run"]
    assert restarted["comparison_cache_hit"] is False
    assert newer["hashes"] != first["hashes"] and newer["quantities"] != first["quantities"]
    return {
        "first": first,
        "newer": newer,
        "after_new_publication": pinned,
        "after_restart": restarted,
        "scope_and_malformed_link": "passed",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", help="Path to Chrome/Chromium or the value 'playwright'")
    parser.add_argument(
        "--evidence-dir", type=Path, help="New directory for synthetic Proof Packs and summary"
    )
    args = parser.parse_args()
    expect.set_options(timeout=90_000)
    index = ROOT / "web/dist/index.html"
    if not index.is_file():
        parser.error("Build web/dist first with npm run build from web/.")
    if args.evidence_dir is not None:
        args.evidence_dir.mkdir(parents=True, exist_ok=False)
    with (
        TemporaryDirectory(prefix="ymir-shared-plans-") as workspace,
        ExitStack() as first_server,
        sync_playwright() as playwright,
    ):
        base = first_server.enter_context(local_server(Path(workspace), "first.log"))
        browser = playwright.chromium.launch(
            executable_path=chrome_executable(args.browser),
            args=[
                "--disable-background-networking",
                "--no-proxy-server",
                "--enable-unsafe-swiftshader",
            ],
        )
        try:
            report = run(browser, Path(workspace), args.evidence_dir, first_server.pop_all(), base)
            report["browser_version"] = browser.version
        finally:
            browser.close()
    report["frontend_index_sha256"] = hashlib.sha256(index.read_bytes()).hexdigest()
    if shutil.which("git"):
        revision = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True, check=False
        )
        if revision.returncode == 0:
            report["source_commit"] = revision.stdout.strip()
            status = subprocess.check_output(["git", "status", "--short"], cwd=ROOT, text=True)
            report["source_dirty"] = bool(status.strip())
    summary = json.dumps(report, indent=2)
    if args.evidence_dir is not None:
        (args.evidence_dir / "summary.json").write_text(summary + "\n", encoding="utf-8")
    print(summary)


if __name__ == "__main__":
    main()

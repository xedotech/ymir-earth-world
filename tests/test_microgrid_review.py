import json
from copy import deepcopy

import pytest
from fastapi.testclient import TestClient

from ymir.api import server
from ymir.kernel.spec import sha256_of
from ymir.packs import get_pack
from ymir.proofpack import microgrid_review
from ymir.proofpack.builder import build_proof_pack_json

PATH = "/api/microgrid/review-proof"


@pytest.fixture(scope="module")
def bundle():
    comparison = get_pack("microgrid_plan_comparison")
    source = comparison.execute({
        "location_id": "lagos",
        "days": 7,
        "plans": [
            {
                "plan_id": "fleet-night",
                "revision": 1,
                "kind": "ev_charging",
                "start_hour_utc": 23,
                "duration_hours": 2,
                "power_kw": 7.2,
            },
            {
                "plan_id": "storage-bank",
                "revision": 3,
                "kind": "storage_addition",
                "capacity_kwh": 30.0,
            },
        ],
    })
    return build_proof_pack_json(source)


@pytest.fixture
def client():
    # The review endpoint should work without starting background seeding.
    return TestClient(server.app)


def with_manifest(bundle):
    bundle.pop("bundle_sha256", None)
    return {**bundle, "bundle_sha256": sha256_of(bundle)}


def test_review_runs_without_writing_and_returns_fresh_result(client, bundle, monkeypatch):
    pack = get_pack("microgrid_plan_comparison")
    original_execute = pack.execute
    reruns = []

    def execute(inputs, **kwargs):
        assert kwargs["ledger"] is None
        result = original_execute(inputs, **kwargs)
        reruns.append(result)
        return result

    monkeypatch.setattr(microgrid_review, "get_pack", lambda _: pack)
    monkeypatch.setattr(pack, "execute", execute)
    incoming = deepcopy(bundle)
    assert client.post(PATH, json=incoming).status_code == 200
    incoming["summary"] = "Untrusted summary"
    incoming["calibration_status"] = "CALIBRATED"
    incoming["claims"][0]["proposed_by"] = "Untrusted identity"
    incoming["inputs"]["plans"][1]["capacity_kwh"] = 30
    incoming = with_manifest(incoming)

    response = client.post(PATH, json=incoming)

    assert response.status_code == 200, response.text
    reviewed = response.json()
    source = reviewed["source"]
    assert reviewed["source_bundle_sha256"] == incoming["bundle_sha256"]
    assert source == reruns[1].model_dump(mode="json")
    assert source["run_id"] == bundle["run_id"]
    assert source["inputs"] == bundle["inputs"]
    assert source["outputs_sha256"] == bundle["hashes"]["outputs_sha256"]
    assert source["calibration_status"] == "NOT_YET_CALIBRATED"
    assert source["summary"] == bundle["summary"]


@pytest.mark.parametrize(("path", "change", "error"), [
    (("run_id",), "another_run", "run ID"),
    (("hashes", "inputs_sha256"), "forged", "solver hashes"),
    (("hashes", "outputs_sha256"), "forged", "solver hashes"),
    (("claims", 0, "quantity", "value"), 0, "claim statements or quantities"),
    (("claims", 0, "quantity", "unit"), "MWh", "claim statements or quantities"),
    (("claims", 0, "quantity", "uncertainty"), 2, "claim statements or quantities"),
    (("envelope_inside",), False, "solver envelope"),
    (("envelope_violations",), ["Outside"], "solver envelope"),
    (("checks", 0, "passed"), False, "pass all verification checks"),
    (("checks", 0, "name"), "invented", "checks differ"),
    (("inputs", "days"), "7", "exact normalized"),
    (("inputs", "cloudy_week_stress"), 1, "exact normalized"),
    (("inputs", "plans", 0, "revision"), 2**53, "interoperable integer range"),
])
def test_rehashed_changes_do_not_bypass_comparison(client, bundle, path, change, error):
    incoming = deepcopy(bundle)
    field = incoming
    for key in path[:-1]:
        field = field[key]
    field[path[-1]] = change

    response = client.post(PATH, json=with_manifest(incoming))

    assert response.status_code == 422, response.text
    assert error in response.json()["detail"]


def test_plan_precision_must_survive_manifest_rounding(client, bundle):
    incoming = deepcopy(bundle)
    incoming["inputs"]["plans"][0]["power_kw"] += 1e-12
    assert with_manifest(deepcopy(incoming))["bundle_sha256"] == bundle["bundle_sha256"]

    response = client.post(PATH, json=incoming)

    assert response.status_code == 422, response.text
    assert "at most 10 decimal places" in response.json()["detail"]


@pytest.mark.parametrize("change", [
    {"schema_version": "ymir.proofpack.v2"},
    {"pack_id": "energy_microgrid"},
    {"pack_id": ["microgrid_plan_comparison"]},
    {"summary": "Unhashed modification"},
])
def test_version_pack_and_manifest_are_checked_before_solver(client, bundle, monkeypatch, change):
    def unexpected_solver(pack_id):
        pytest.fail(f"Dispatched solver {pack_id} for a rejected Proof Pack")

    monkeypatch.setattr(microgrid_review, "get_pack", unexpected_solver)
    incoming = {**bundle, **change}
    if "summary" not in change:
        incoming = with_manifest(incoming)

    assert client.post(PATH, json=incoming).status_code == 422


@pytest.mark.parametrize("selection", [[0], [0, 0], [1, 1], [1, 0]])
def test_plan_count_kind_and_order_are_verified(client, bundle, selection):
    incoming = deepcopy(bundle)
    old_plans = incoming["inputs"]["plans"]
    plans = [dict(old_plans[index]) for index in selection]
    if len(plans) == 2 and selection[0] == selection[1]:
        plans[1]["plan_id"] = "z-another-plan"
    incoming["inputs"]["plans"] = plans

    response = client.post(PATH, json=with_manifest(incoming))

    assert response.status_code == 422, response.text


@pytest.mark.parametrize("body", [
    b"", b"{", b"[]", b"null", b'{"x": NaN}', b'{"x": -Infinity}', b'{"x": 1e999}',
    b'{"x": 1, "x": 2}', b'{"x": "\xff"}', b"[" * 2000 + b"]" * 2000,
])
def test_malformed_payloads_return_safe_422(client, body):
    response = client.post(PATH, content=body, headers={"content-type": "application/json"})
    assert response.status_code == 422, response.text
    assert isinstance(response.json()["detail"], str)


def test_rate_limit_applies_before_body_parsing(client, monkeypatch):
    monkeypatch.setattr(server.FABRIC.rate_limiter, "allow", lambda *_: (False, 0))
    assert client.post(PATH, content="{").status_code == 429


def test_oversized_bodies_are_rejected_with_or_without_content_length(client):
    max_bytes = 1024 * 1024
    response = client.post(PATH, content=b" ", headers={"content-length": str(max_bytes + 1)})
    assert response.status_code == 413
    response = client.post(PATH, content=iter([b" " * max_bytes, b" "]))
    assert "content-length" not in response.request.headers
    assert response.status_code == 413


def test_rerun_must_pass_checks(client, bundle, monkeypatch):
    pack = get_pack("microgrid_plan_comparison")
    original_execute = pack.execute

    def execute(inputs, **kwargs):
        result = original_execute(inputs, **kwargs)
        result.checks[0].passed = False
        return result

    monkeypatch.setattr(microgrid_review, "get_pack", lambda _: pack)
    monkeypatch.setattr(pack, "execute", execute)

    response = client.post(PATH, content=json.dumps(bundle))

    assert response.status_code == 422, response.text
    assert "solver rerun must pass" in response.json()["detail"]

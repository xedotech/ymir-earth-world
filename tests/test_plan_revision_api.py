import json
import sqlite3

import pytest
from fastapi.testclient import TestClient

from ymir.api import server
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import sha256_of
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle

CHARGING = {
    "plan_id": "fleet-night", "revision": 1, "kind": "ev_charging",
    "start_hour_utc": 23, "duration_hours": 1, "power_kw": 7.2,
}


def test_local_publication_and_external_read_pin_the_exact_revision(tmp_path, monkeypatch):
    db_path = tmp_path / "plans.sqlite"
    monkeypatch.setattr(server, "LEDGER", ClaimLedger(db_path, database_url=""))
    monkeypatch.setattr(server.AUTH, "require_auth", False)
    publisher = TestClient(server.app, base_url="http://127.0.0.1")
    reader = TestClient(server.app, base_url="https://ymir.example")

    first = publisher.post("/api/microgrid/plan-revisions", json=CHARGING)
    assert first.status_code == 201, first.text
    saved = first.json()
    assert saved["digest"] == sha256_of(CHARGING)
    assert saved["revision"] == CHARGING
    assert publisher.post("/api/microgrid/plan-revisions", json=CHARGING).json() == saved

    revised = {**CHARGING, "revision": 2, "duration_hours": 2}
    later = publisher.post("/api/microgrid/plan-revisions", json=revised)
    assert later.status_code == 201, later.text
    assert later.json()["digest"] != saved["digest"]
    monkeypatch.setattr(server, "LEDGER", ClaimLedger(db_path, database_url=""))
    assert reader.get(f"/api/microgrid/plan-revisions/{saved['digest']}").json() == saved
    assert reader.get(f"/api/microgrid/plan-revisions/{later.json()['digest']}").json()["revision"] == revised

    assert reader.post("/api/microgrid/plan-revisions", json=revised).status_code == 403
    assert publisher.post("/api/microgrid/plan-revisions", json={**CHARGING, "site": "private"}).status_code == 422
    assert reader.get("/api/microgrid/plan-revisions/invalid").status_code == 404


@pytest.mark.parametrize("payload", ["{", "NaN", "Infinity", "1e999", "-Infinity"])
def test_malformed_plan_body_returns_validation_error(payload, tmp_path, monkeypatch):
    monkeypatch.setattr(server, "LEDGER", ClaimLedger(tmp_path / "plans.sqlite", database_url=""))
    monkeypatch.setattr(server.AUTH, "require_auth", False)
    client = TestClient(server.app, base_url="http://127.0.0.1")
    body = (
        '{"kind":"ev_charging","plan_id":"fleet-night","revision":1,"start_hour_utc":23,'
        f'"duration_hours":1,"power_kw":{payload}' + "}"
    )

    response = client.post("/api/microgrid/plan-revisions", content=body, headers={"Content-Type": "application/json"})

    assert response.status_code == 422, response.text


def test_publication_rejects_precision_loss_and_keeps_solver_digest(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "LEDGER", ClaimLedger(tmp_path / "plans.sqlite", database_url=""))
    monkeypatch.setattr(server.AUTH, "require_auth", False)
    client = TestClient(server.app, base_url="http://127.0.0.1")
    path = "/api/microgrid/plan-revisions"
    for power_kw in (1e-11, 7.200000000001):
        revision = {**CHARGING, "power_kw": power_kw}
        response = client.post(path, json=revision)
        assert response.status_code == 422, response.text
        assert "decimal places" in response.json()["detail"]
        assert client.get(f"{path}/{sha256_of(revision)}").status_code == 404

    revision = {**CHARGING, "power_kw": 7.2000000001}
    response = client.post(path, json=revision)
    assert response.status_code == 201, response.text
    saved = response.json()
    assert saved["revision"] == revision
    solver = get_pack("microgrid_plan_comparison")
    result = solver.execute({"location_id": "lagos", "days": 7, "plans": [saved["revision"]]})
    assert result.series["plans"][0]["sha256"] == saved["digest"]
    assert verify_proof_pack_bundle(build_proof_pack_json(result))["verified"]


@pytest.mark.parametrize("tampered", [
    '{"truncated"',
    json.dumps({**CHARGING, "power_kw": 7.200000000001}, sort_keys=True, separators=(",", ":")),
    json.dumps({**CHARGING, "power_kw": 80}, sort_keys=True, separators=(",", ":")),
])
def test_corrupted_revision_fails_on_read_and_republish(tampered, tmp_path, monkeypatch):
    db_path = tmp_path / "plans.sqlite"
    ledger = ClaimLedger(db_path, database_url="")
    monkeypatch.setattr(server, "LEDGER", ledger)
    monkeypatch.setattr(server.AUTH, "require_auth", False)
    client = TestClient(server.app, base_url="http://127.0.0.1")
    published = ledger.put_plan_revision(CHARGING)
    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "UPDATE plan_revisions SET revision_json = ? WHERE digest = ?",
            (tampered, published["digest"]),
        )

    path = "/api/microgrid/plan-revisions"
    read = client.get(f"{path}/{published['digest']}")
    republish = client.post(path, json=CHARGING)
    assert read.status_code == republish.status_code == 500
    assert read.json() == republish.json() == {"detail": "The saved plan contents do not match this link."}

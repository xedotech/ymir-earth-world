import json

import pytest
from fastapi.testclient import TestClient

from ymir.api import server
from ymir.kernel.tiers import AccessTier, screen_request
from ymir.proofpack.meter_receipt import replay, sample

URL = "/api/microgrid/meter-replay"


def test_only_t1_can_replay():
    assert [
        tier for tier in AccessTier if screen_request("", "meter_dispatch_replay", tier).allowed
    ] == [AccessTier.T1_VERIFIED_PRO]


def run(inputs):
    return json.loads(replay(json.dumps(dict(**inputs, attested=True)))["receipt"])


@pytest.mark.parametrize("step", [1, 4])
def test_known_schedule(step):
    data = sample(step)
    receipt = run(data)
    assert "synthetic-campus" not in json.dumps(receipt)
    assert receipt["calibration"] == "NOT_YET_CALIBRATED"
    metrics = receipt["metrics"]
    # 98 kWh load, 12 served directly and 9 from storage. Model delivers 9.6.
    assert metrics["measured_kwh"]["value"] == 77 * 14
    assert metrics["modeled_kwh"]["value"] == pytest.approx(76.4 * 14)
    assert metrics["import_mae_kw"]["value"] == pytest.approx(0.6 / 24)
    assert metrics["weekly_mae_kw"]["value"] == 0
    assert metrics["bias_pct"]["value"] == pytest.approx(-60 / 77)
    assert receipt["gates"] == {"import_mae": False, "energy_bias": True, "peak": True, "soc": True}
    assert all(x["passed"] for x in receipt["checks"])


def test_no_grid_or_later_soc_leakage():
    data = sample()
    rows = data["csv"].splitlines()
    fields = rows[340].split(",")
    fields[3], fields[4], fields[9] = "6", "2", "24"
    rows[340] = ",".join(fields)
    changed = run(dict(data, csv="\n".join(rows)))
    old = run(data)
    assert changed["metrics"]["modeled_kwh"] == old["metrics"]["modeled_kwh"]
    for name in ["measured_kwh", "soc_mae_pp", "import_mae_kw"]:
        assert changed["metrics"][name] != old["metrics"][name]


def test_api_local_only_and_verification():
    client = TestClient(server.app, base_url="http://localhost")
    payload = dict(**client.get("/api/microgrid/meter-sample").json(), attested=True)
    for headers in [
        {"Origin": "http://elsewhere"},
        {"x-forwarded-for": "127.0.0.1"},
        {"host": "elsewhere"},
    ]:
        assert client.post(URL, json=payload, headers=headers).status_code == 403
    result = client.post(URL, json=payload)
    assert result.status_code == 200, result.text[:160]
    assert not result.json()["verified"]
    payload["receipt"] = result.json()["receipt"]
    assert client.post(URL, json=payload).json()["verified"]
    payload["receipt"] += " "
    assert client.post(URL, json=payload).status_code == 422
    payload["attested"] = 1
    assert client.post(URL, json=payload).status_code == 422


def test_reject_bad_balance_and_dependency():
    data = sample()
    with pytest.raises(ValueError, match="balance"):
        run(dict(data, csv=data["csv"].replace(",60,4.0,", ",60,8.0,", 1)))
    with pytest.raises(ValueError, match="Independent"):
        run(dict(data, manifest=data["manifest"].replace("true", "false")))


@pytest.mark.parametrize("step", [1, 4])
def test_downloadable_template_has_full_coverage_and_balances(step):
    from ymir.engines.meter_intake import parse_meter_csv
    from ymir.packs.meter_replay import Settings

    files = sample(step)
    settings = Settings.model_validate_json(files["manifest"])
    assert settings.source == "synthetic"
    c = parse_meter_csv(files["csv"].encode())["channels"]
    assert len(c["grid_import_kwh"]) == 672 * step
    for i, grid in enumerate(c["grid_import_kwh"]):
        assert grid + c["battery_ac_discharge_kwh"][i] + c["pv_ac_kwh"][i] == (
            c["non_ev_load_kwh"][i]
            + c["ev_ac_kwh"][i]
            + c["battery_ac_charge_kwh"][i]
            + c["grid_export_kwh"][i]
        )

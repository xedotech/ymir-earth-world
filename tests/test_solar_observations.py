"""Cross-check station hours, generated reference equivalence and independent proof replay."""

import json
from datetime import timedelta

import numpy as np
import pytest

from scripts.pin_solar_observations import START, extract
from ymir.engines import solar_observations as solar
from ymir.kernel.spec import CalibrationStatus
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle


@pytest.mark.parametrize("station,total,first", [("92826", 161971, 0), ("54808", 159328, 30)])
def test_observation_and_dispatch_replay(station, total, first):
    pack = get_pack("energy_microgrid")
    result = pack.execute({"solar_benchmark": station})
    assert result.calibration_status == CalibrationStatus.NOT_YET_CALIBRATED
    assert all(check.passed for check in result.checks)
    assert len(result.checks) == 14
    assert pack.build_input(result.inputs) == result.inputs
    series = result.series["solar_benchmark"]
    actual = np.array(series["observed_w_m2"])
    generated = np.array(series["synthetic_w_m2"])
    assert len(actual) == 720 and actual[0] == first and actual.sum() == total
    mae, bias, pv, observed_pv, imports, observed_imports = [
        c.quantity.value for c in result.claims
    ]
    assert mae == pytest.approx(
        sum(abs(a - b) for a, b in zip(actual, generated, strict=True)) / 720
    )
    assert bias == pytest.approx((sum(generated) / total - 1) * 100)
    reference = pack.run(
        pack.build_input({k: v for k, v in result.inputs.items() if k != "solar_benchmark"})
    )
    assert pv == reference["total_pv_kwh"] and imports == reference["total_grid_kwh"]
    assert observed_pv != pv and observed_imports != imports
    assert result.claims[2].quantity.uncertainty == 0 and result.claims[3].quantity.uncertainty > 0
    proof = json.loads(json.dumps(build_proof_pack_json(result)))
    assert verify_proof_pack_bundle(proof)["verified"]
    for key, replacement in [
        ("snapshot_sha256", "0" * 64),
        ("days", 14),
        ("latitude", 0),
        ("source_url", "invalid"),
    ]:
        with pytest.raises(ValueError):
            pack.build_input({**result.inputs, key: replacement})


def test_guards_and_snapshot_integrity(monkeypatch, tmp_path):
    pack = get_pack("energy_microgrid")
    for bad in [
        {"solar_benchmark": "XX"},
        {"pv_kwp": True},
        {"battery_kwh": float("inf")},
        {"cloudy_week_stress": True},
    ]:
        with pytest.raises(ValueError):
            pack.build_input({"solar_benchmark": "54808", **bad})
    with pytest.raises(ValueError):
        get_pack("microgrid_plan_comparison").build_input({"solar_benchmark": "54808"})
    damaged = tmp_path / "solar.json"
    damaged.write_bytes(solar.SNAPSHOT.read_bytes() + b" ")
    monkeypatch.setattr(solar, "SNAPSHOT", damaged)
    with pytest.raises(ValueError, match="integrity"):
        pack.build_input({"solar_benchmark": "92826"})


def test_end_labeled_hours_and_qc():
    def row(hour):
        stamp = (START + timedelta(hours=hour)).strftime("%Y%m%d %H%M")
        return f"92826 {stamp} 0 0 0 -81.32 25.90 0 0 0 0 0 {hour} 0\n".encode()

    body = b"".join(row(i) for i in range(722))
    assert extract(body, "92826")["ghi"] == list(range(1, 721))
    for replacement in (b"", row(50), row(51)[:-2] + b"3\n", row(51).replace(b" 51 ", b" -99999 ")):
        with pytest.raises(ValueError):
            extract(body.replace(row(51), replacement), "92826")

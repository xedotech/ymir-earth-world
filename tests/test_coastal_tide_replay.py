from copy import deepcopy

import numpy as np
import pytest

from ymir.kernel.ledger import ClaimLedger
from ymir.packs import coastal_tide_replay as tide
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle


def test_harmonic_basis_reconstructs_a_known_wave_at_unseen_times():
    speed = np.array([30.0])
    hours = np.arange(72, dtype=float)

    def known_wave(time):
        return 0.25 + 0.75 * np.cos(np.pi * time / 6.0) - 0.35 * np.sin(np.pi * time / 6.0)

    fit = np.linalg.lstsq(tide._design(hours, speed), known_wave(hours), rcond=None)[0]
    held_out = np.arange(72, 96, dtype=float)
    np.testing.assert_allclose(tide._design(held_out, speed) @ fit, known_wave(held_out), atol=1e-12)


def test_verified_hourly_window_scores_and_records_a_proof_run(tmp_path):
    pack = get_pack("coastal_tide_replay")
    ledger = ClaimLedger(str(tmp_path / "tide.sqlite"))
    result = pack.execute({}, ledger=ledger)
    assert result.envelope_inside and all(check.passed for check in result.checks)
    replay = result.series["tide_replay"]
    assert replay["station"]["id"] == "9414290"
    assert (replay["unit"], replay["datum"], replay["holdout_hours"]) == ("m", "MSL", 336)
    assert len(replay["measured_m"]) == len(replay["model_m"]) == len(replay["noaa_prediction_m"])
    assert replay["fit_end_utc"] < replay["holdout_start_utc"]
    residual = np.array(replay["model_m"]) - replay["measured_m"]
    assert result.claims[1].quantity.value == pytest.approx(np.sqrt(np.mean(residual**2)), abs=1e-6)
    assert result.claims[1].quantity.uncertainty > 0
    assert result.calibration_status.value == "NOT_YET_CALIBRATED"
    assert ledger.get_run(result.run_id).outputs_sha256 == result.outputs_sha256

    proof = build_proof_pack_json(result)
    assert verify_proof_pack_bundle(proof)["verified"]
    changed = deepcopy(proof)
    changed["inputs"]["datum"] = "MLLW"
    rejected = verify_proof_pack_bundle(changed)
    assert not rejected["verified"] and not rejected["manifest_intact"]


def test_held_out_observations_cannot_change_fitted_predictions(monkeypatch):
    pack = get_pack("coastal_tide_replay")
    snapshot, digest = tide._load_snapshot()
    baseline = pack.run(pack.build_input({}))
    changed = deepcopy(snapshot)
    changed["measured_m"] = [value + 0.2 for value in snapshot["measured_m"]]
    monkeypatch.setattr(tide, "_load_snapshot", lambda: (changed, digest))
    replay = pack.run(pack.build_input({}))
    np.testing.assert_array_equal(replay["model"], baseline["model"])
    assert replay["model_scores"][2] == pytest.approx(baseline["model_scores"][2] - 0.2)
    with pytest.raises(ValueError, match="fixed gauge"):
        pack.build_input({"station": "another place"})

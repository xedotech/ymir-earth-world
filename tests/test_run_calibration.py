import math
from pathlib import Path

from ymir.kernel.gap import RealityGapMeter
from ymir.kernel.ledger import ClaimLedger
from ymir.kernel.spec import CalibrationStatus, PackRunResult
from ymir.packs import get_pack
from ymir.proofpack.builder import build_proof_pack_json, verify_proof_pack_bundle


def _record_unrelated_benchmark(ledger: ClaimLedger, pack_id: str) -> float:
    benchmark = RealityGapMeter().evaluate(
        pack_id=pack_id,
        anchor_name="Unrelated benchmark fixture",
        anchor_source="Synthetic test observations",
        predicted=[19.0],
        measured=[20.0],
        tolerance_pct=10.0,
        envelope_note="Benchmark-specific conditions",
        ledger=ledger,
    )
    assert benchmark.calibrated
    return benchmark.mae_pct


def _assert_uncalibrated(result: PackRunResult, expected: CalibrationStatus) -> None:
    assert result.calibration_status == expected
    assert result.reality_gap_pct is None
    assert result.claims
    for claim in result.claims:
        assert claim.calibration == expected
        assert claim.reality_gap_pct is None


def test_pack_benchmark_stays_in_ledger_without_calibrating_sf_run(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "calibration.sqlite", database_url="")
    pack = get_pack("energy_microgrid")
    gap_pct = _record_unrelated_benchmark(ledger, pack.pack_id)

    result = pack.execute({"location_id": "san_francisco_embarcadero", "days": 7}, ledger=ledger)

    anchor = ledger.get_calibrated_gap_for_pack(pack.pack_id)
    assert anchor is not None and anchor["mae_pct"] == gap_pct
    persisted = ledger.get_run(result.run_id)
    assert persisted is not None
    _assert_uncalibrated(result, CalibrationStatus.NOT_YET_CALIBRATED)
    _assert_uncalibrated(persisted, CalibrationStatus.NOT_YET_CALIBRATED)
    claim = ledger.get_claim(result.claims[0].claim_id)
    assert claim is not None and claim.calibration == CalibrationStatus.NOT_YET_CALIBRATED
    assert claim.reality_gap_pct is None

    legacy_status = {"calibration_status": CalibrationStatus.CALIBRATED, "reality_gap_pct": gap_pct}
    legacy_claim_status = {"calibration": CalibrationStatus.CALIBRATED, "reality_gap_pct": gap_pct}
    legacy_claims = [claim.model_copy(update=legacy_claim_status) for claim in result.claims]
    legacy_result = result.model_copy(update={**legacy_status, "claims": legacy_claims})
    assert verify_proof_pack_bundle(build_proof_pack_json(legacy_result))["verified"]
    assert verify_proof_pack_bundle(build_proof_pack_json(result))["verified"]


def test_pack_class_calibration_is_benchmark_metadata() -> None:
    pack = get_pack("mathematics_verifier")
    assert pack.calibration_status == CalibrationStatus.CALIBRATED

    _assert_uncalibrated(pack.execute({}), CalibrationStatus.NOT_YET_CALIBRATED)


def test_hypothesis_remains_hypothesis_with_benchmark(tmp_path: Path) -> None:
    ledger = ClaimLedger(tmp_path / "hypothesis.sqlite", database_url="")
    pack = get_pack("hypothesis_relativity")
    _record_unrelated_benchmark(ledger, pack.pack_id)

    _assert_uncalibrated(pack.execute({}, ledger=ledger), CalibrationStatus.HYPOTHESIS_ONLY)


def test_microgrid_preserves_custom_coordinates_supplied_with_district_id() -> None:
    pack = get_pack("energy_microgrid")
    district = pack.build_input({"location_id": "san_francisco_embarcadero"})
    latitude = math.nextafter(district["latitude"], math.inf)
    custom = pack.build_input({**district, "latitude": latitude})

    assert custom["location_id"].startswith("custom_")
    assert custom["latitude"] == latitude
    assert pack.build_input(custom) == custom

import pytest

from ymir.kernel.spec import CalibrationStatus
from ymir.packs import get_pack
from ymir.packs.microgrid_plan_comparison import ChargingPlan, StoragePlan, plan_effects

CHARGE = {
    "plan_id": "fleet-night", "revision": 1, "kind": "ev_charging",
    "start_hour_utc": 23, "duration_hours": 2, "power_kw": 5.0,
}
STORAGE = {
    "plan_id": "storage-bank", "revision": 1, "kind": "storage_addition", "capacity_kwh": 30.0,
}


def test_linked_plans_compose_without_moving_charge_energy_or_losing_revision():
    profile, demand, storage = plan_effects([ChargingPlan(**CHARGE), StoragePlan(**STORAGE)])
    assert profile.tolist() == [5.0] + [0.0] * 22 + [5.0]
    assert demand == 10.0
    assert storage == 30.0
    solver = get_pack("microgrid_plan_comparison")
    spec = {"location_id": "lagos", "battery_kwh": 30.0, "plans": [CHARGE, STORAGE], "days": 7}
    result = solver.execute(spec)
    assert result.calibration_status == CalibrationStatus.NOT_YET_CALIBRATED
    assert all(check.passed for check in result.checks)
    assert result.series["combined_battery_kwh"] == 60.0
    assert result.claims[3].quantity.value - result.claims[0].quantity.value == 70.0
    assert result.series["plans"][0]["revision"] == 1
    canonical = solver.build_input(spec)
    assert solver.build_input(canonical) == canonical
    assert solver.execute(canonical).outputs_sha256 == result.outputs_sha256
    assert solver.build_input({**spec, "plans": [STORAGE, CHARGE]}) == canonical


def test_conflicting_revisions_and_out_of_envelope_compositions_are_refused():
    solver = get_pack("microgrid_plan_comparison")
    with pytest.raises(ValueError, match="one revision"):
        solver.build_input({"plans": [CHARGE, {**CHARGE, "revision": 2}]})
    with pytest.raises(ValueError, match="outside the solver envelope"):
        solver.build_input({"battery_kwh": 20000.0, "plans": [STORAGE]})

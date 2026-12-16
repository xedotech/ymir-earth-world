import numpy as np
import pytest

from ymir.kernel.spec import TrustLabel, sha256_of
from ymir.packs import get_pack

ISLANDED_SITE = {
    "location_id": "lagos",
    "grid_uptime_hours": 0.0,
    "has_diesel_backup": False,
    "pv_kwp": 25.0,
    "battery_kwh": 6.0,
    "days": 7,
}


def _assert_islanded_energy_budget(raw, battery_kwh, min_soc_pct):
    assert raw["total_grid_kwh"] == raw["peak_grid_import_kw"] == raw["total_diesel_kwh"] == 0

    demand_kwh = raw["total_load_kwh"]
    unserved_kwh = raw["total_unserved_kwh"]
    served_kwh = demand_kwh - unserved_kwh
    assert 0 < unserved_kwh < demand_kwh
    assert raw["total_curtailed_kwh"] > 0
    assert raw["reliability_pct"] == pytest.approx(100 * served_kwh / demand_kwh)
    assert raw["solar_fraction_pct"] == pytest.approx(raw["reliability_pct"])

    soc_pct = np.array(raw["window_soc_pct"])
    assert soc_pct.min() == min_soc_pct
    assert soc_pct.max() == 95.0
    soc_kwh = soc_pct / 100 * battery_kwh
    soc_change = np.diff(soc_kwh)
    charge_efficiency = discharge_efficiency = 0.94
    # State of charge is sampled after each hourly step and rounded to 0.1 percentage points.
    charge_kwh = np.maximum(soc_change, 0) / charge_efficiency
    discharge_kwh = np.maximum(-soc_change, 0) * discharge_efficiency
    window_tolerance_kwh = 0.015 + battery_kwh * 0.001 / charge_efficiency
    assert 0 < charge_kwh.max() <= 0.6 * battery_kwh + window_tolerance_kwh
    assert 0 < discharge_kwh.max() <= 0.6 * battery_kwh + window_tolerance_kwh

    pv_kwh = np.array(raw["window_pv_kw"][1:])
    load_kwh = np.array(raw["window_load_kw"][1:])
    shortage_kwh = np.array(raw["window_unserved_kw"][1:])
    assert np.all((0 <= shortage_kwh) & (shortage_kwh <= load_kwh))
    surplus = pv_kwh >= load_kwh
    assert np.all(charge_kwh[surplus] <= (pv_kwh - load_kwh)[surplus] + window_tolerance_kwh)
    assert np.all(shortage_kwh[surplus] == 0)
    np.testing.assert_allclose(
        (pv_kwh + discharge_kwh)[~surplus], (load_kwh - shortage_kwh)[~surplus],
        rtol=0, atol=window_tolerance_kwh,
    )

    period_discharge_kwh = raw["effective_daily_cycles"] * battery_kwh * ISLANDED_SITE["days"]
    storage_change_kwh = soc_kwh[-1] - 0.70 * battery_kwh
    period_charge_kwh = (
        storage_change_kwh + period_discharge_kwh / discharge_efficiency
    ) / charge_efficiency
    assert raw["total_pv_kwh"] + period_discharge_kwh == pytest.approx(
        served_kwh + period_charge_kwh + raw["total_curtailed_kwh"],
        rel=0, abs=battery_kwh * 0.0005 / charge_efficiency,
    )


def _assert_repaired_run_identity(pack, result):
    assert result.inputs["energy_balance_revision"] == 2
    assert pack.build_input(result.inputs) == result.inputs
    previous_inputs = result.inputs.copy()
    del previous_inputs["energy_balance_revision"]
    previous_hash = sha256_of({
        "pack_id": pack.pack_id,
        "solver": pack.solver_name,
        "solver_version": pack.solver_version,
        "inputs": previous_inputs,
    })
    assert result.run_id != f"run_{pack.pack_id[:8]}_{previous_hash[:10]}"
    assert all(claim.claim_id != f"c_{previous_hash[:8]}_{i:02d}" for i, claim in enumerate(result.claims))


@pytest.mark.parametrize(("chemistry", "min_soc_pct"), [("lfp_cell", 20.0), ("lead_acid_tubular", 45.0)])
def test_islanded_microgrid_balances_served_demand(chemistry, min_soc_pct):
    pack = get_pack("energy_microgrid")
    site = {**ISLANDED_SITE, "chemistry": chemistry}
    raw = pack.run(pack.build_input(site))
    _assert_islanded_energy_budget(raw, site["battery_kwh"], min_soc_pct)

    result = pack.execute(site)
    assert all(check.passed for check in result.checks)
    assert all(claim.trust == TrustLabel.VERIFIED for claim in result.claims)
    _assert_repaired_run_identity(pack, result)


def test_islanded_comparison_balances_baseline_and_combined_plans():
    pack = get_pack("microgrid_plan_comparison")
    site = {
        **ISLANDED_SITE,
        "plans": [
            {
                "plan_id": "fleet-night", "revision": 1, "kind": "ev_charging",
                "start_hour_utc": 23, "duration_hours": 2, "power_kw": 5.0,
            },
            {
                "plan_id": "storage-bank", "revision": 1, "kind": "storage_addition",
                "capacity_kwh": 8.0,
            },
        ],
    }
    raw = pack.run(pack.build_input(site))
    _assert_islanded_energy_budget(raw["baseline"], 6.0, 20.0)
    _assert_islanded_energy_budget(raw["combined"], 14.0, 20.0)
    assert raw["combined"]["total_load_kwh"] - raw["baseline"]["total_load_kwh"] == pytest.approx(70)

    result = pack.execute(site)
    assert all(check.passed for check in result.checks)
    assert all(claim.trust == TrustLabel.VERIFIED for claim in result.claims)
    _assert_repaired_run_identity(pack, result)


@pytest.mark.parametrize("pack_id", ["energy_microgrid", "microgrid_plan_comparison"])
def test_balance_revision_requires_an_outage_without_backup(pack_id):
    pack = get_pack(pack_id)
    diesel = pack.build_input({**ISLANDED_SITE, "has_diesel_backup": True})
    full_grid = pack.build_input({**ISLANDED_SITE, "grid_uptime_hours": 24.0, "days": 30})
    grid_rounded_up = {**ISLANDED_SITE, "grid_uptime_hours": 23.8}
    short_period = pack.build_input(grid_rounded_up)
    blackout = pack.build_input({**grid_rounded_up, "days": 17})
    for standard in (diesel, full_grid, short_period):
        assert "energy_balance_revision" not in standard
        assert pack.build_input({**standard, "energy_balance_revision": 2}) == standard
    assert blackout["energy_balance_revision"] == 2

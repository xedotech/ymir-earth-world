"""Keep the map and solver anchored to the same site across comparison and replay."""

import pytest

from ymir.engines.earth_twin import FEATURED_DISTRICTS
from ymir.engines.environment import get_location
from ymir.packs import get_pack


@pytest.mark.parametrize("district", FEATURED_DISTRICTS, ids=lambda d: d["district_id"])
def test_district_anchor_resolves_its_registered_grid_and_replays(district):
    profile = get_location(district["district_id"])
    solver = get_pack("microgrid_plan_comparison")
    inputs = solver.build_input({
        "location_id": district["district_id"],
        "location_name": district["name"],
        "latitude": district["lat"],
        "longitude": district["lon"],
    })
    assert inputs["location_id"] == profile.location_id
    assert inputs["grid_uptime_hours"] == profile.grid_uptime_hours_per_day
    assert inputs["soiling_loss_pct"] == profile.dust_soiling_loss_pct
    assert solver.build_input(inputs) == inputs


def test_old_coordinate_based_proof_does_not_switch_assumptions_on_replay():
    profile = get_location("san_francisco_embarcadero")
    solver = get_pack("microgrid_plan_comparison")
    legacy = solver.build_input({
        "location_id": "custom_37.80_-122.39",
        "location_name": "San Francisco Embarcadero & Ferry Building District",
        "latitude": profile.latitude, "longitude": profile.longitude,
    })
    assert legacy["location_id"] == "custom_37.80_-122.39"
    assert solver.build_input(legacy) == legacy

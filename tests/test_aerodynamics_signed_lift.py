"""A signed force and the magnitude of its uncertainty are distinct."""

import pytest
from fastapi.testclient import TestClient

from ymir.api.server import app


@pytest.mark.parametrize(("angle", "negative"), [(-4.0, True), (-2.5, True), (0.0, False), (5.5, False)])
def test_aerodynamics_api_preserves_signed_lift(angle: float, negative: bool) -> None:
    with TestClient(app) as client:
        response = client.post(
            "/api/packs/aerodynamics_thermo/run",
            json={"use_cache": False, "spec": {"angle_of_attack_deg": angle, "airspeed_m_s": 45.0}},
        )
    assert response.status_code == 200, response.text
    quantity = response.json()["claims"][0]["quantity"]
    assert (quantity["value"] < 0) == negative
    assert quantity["uncertainty"] == pytest.approx(abs(quantity["value"]) * 0.05, abs=0.006)

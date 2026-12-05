"""Regression checks for the provenance of world locations and mapped inputs."""

import httpx
import pytest

from ymir.engines import earth_twin
from ymir.engines.environment import custom_location


@pytest.fixture
def isolated_district_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(earth_twin, "_SITE_TWIN_CACHE", {})
    monkeypatch.setattr(
        earth_twin,
        "_fetch_live_weather",
        lambda *_args: {
            "elevation_m": 8,
            "ambient_temp_C": 20,
            "wind_speed_m_s": 2,
            "weather_live": False,
        },
    )
    monkeypatch.setattr(earth_twin, "_fetch_dem_grid", lambda *_args, **_kwargs: None)


def test_provider_outage_is_a_preview_and_can_recover(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        earth_twin.httpx, "post", lambda *args, **kwargs: httpx.Response(503)
    )
    lat, lon = 37.7961, -122.3942
    preview = earth_twin.fetch_real_earth_site_twin(lat, lon)
    assert preview["lat"] == lat
    assert preview["district_id"] is None
    assert preview["geometry_source"] == "synthetic_preview"
    assert preview["buildings"]
    assert preview["total_rooftop_m2"] == preview["total_rooftop_pv_kwp"] == 0
    assert preview["inspectable_stations"] == []

    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": []}),
    )
    recovered = earth_twin.fetch_real_earth_site_twin(lat, lon)
    assert recovered["geometry_source"] == "no_mapped_features"
    assert recovered["buildings"] == []
    assert recovered["roads"] == []
    assert recovered["inspectable_stations"] == []


def test_mapped_roads_are_kept_without_inventing_rooftops(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    elements = [
        {"type": "node", "id": 1, "lat": 6.4280, "lon": 3.4219},
        {"type": "node", "id": 2, "lat": 6.4282, "lon": 3.4219},
        {"type": "way", "id": 3, "nodes": [1, 2], "tags": {"highway": "residential"}},
    ]
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )
    twin = earth_twin.fetch_real_earth_site_twin(6.4281, 3.4219)
    assert twin["geometry_source"] == "live_osm"
    assert twin["road_count"] == 1
    assert twin["buildings"] == []
    assert twin["total_rooftop_pv_kwp"] == 0
    assert twin["inspectable_stations"] == []


def test_partial_weather_does_not_present_blended_data_as_live(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loc = custom_location(6.4281, 3.4219)
    monkeypatch.setattr(
        earth_twin.httpx,
        "get",
        lambda *args, **kwargs: httpx.Response(
            200, json={"elevation": 8, "current": {"temperature_2m": 42}}
        ),
    )
    weather = earth_twin._fetch_live_weather(loc.latitude, loc.longitude, loc)
    assert weather["weather_live"] is False
    assert weather["ambient_temp_C"] == loc.ambient_temp_mean_C


def test_nearby_place_transitions_never_bleed_curated_districts(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": []}),
    )

    sf_curated = earth_twin.fetch_real_earth_site_twin(37.7953, -122.3942)
    assert sf_curated["district_id"] == "sf_embarcadero"
    assert sf_curated["geometry_source"] == "curated_osm"

    sf_nearby = earth_twin.fetch_real_earth_site_twin(37.7961, -122.3942)
    assert sf_nearby["district_id"] is None
    assert sf_nearby["geometry_source"] == "no_mapped_features"

    london_curated = earth_twin.fetch_real_earth_site_twin(51.5033, -0.1195)
    assert london_curated["district_id"] == "london_southbank"
    assert london_curated["geometry_source"] == "curated_osm"

    london_nearby = earth_twin.fetch_real_earth_site_twin(51.5007, -0.1246)
    assert london_nearby["district_id"] is None
    assert london_nearby["geometry_source"] == "no_mapped_features"

    tokyo = earth_twin.fetch_real_earth_site_twin(35.6595, 139.7004)
    assert tokyo["district_id"] == "tokyo_shibuya"
    assert tokyo["geometry_source"] == "curated_osm"

    lagos_curated = earth_twin.fetch_real_earth_site_twin(6.4302, 3.4196)
    assert lagos_curated["district_id"] == "lagos_victoria_island"
    assert lagos_curated["geometry_source"] == "curated_osm"

    lagos_nearby = earth_twin.fetch_real_earth_site_twin(6.4281, 3.4219)
    assert lagos_nearby["district_id"] is None
    assert lagos_nearby["geometry_source"] == "no_mapped_features"

    sydney_curated = earth_twin.fetch_real_earth_site_twin(-33.8614, 151.2108)
    assert sydney_curated["district_id"] == "sydney_harbour"
    assert sydney_curated["geometry_source"] == "curated_osm"

    sydney_nearby = earth_twin.fetch_real_earth_site_twin(-33.8568, 151.2153)
    assert sydney_nearby["district_id"] is None
    assert sydney_nearby["geometry_source"] == "no_mapped_features"

    sp_curated = earth_twin.fetch_real_earth_site_twin(-23.5614, -46.6559)
    assert sp_curated["district_id"] == "saopaulo_paulista"
    assert sp_curated["geometry_source"] == "curated_osm"

    sp_nearby = earth_twin.fetch_real_earth_site_twin(-23.5505, -46.6333)
    assert sp_nearby["district_id"] is None
    assert sp_nearby["geometry_source"] == "no_mapped_features"

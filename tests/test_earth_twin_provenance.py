"""Regression checks for the provenance of world locations and mapped inputs."""

import httpx
import pytest

from ymir.engines import earth_twin
from ymir.engines.environment import custom_location


@pytest.fixture
def isolated_district_sources(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(earth_twin, "_SITE_TWIN_CACHE", {})
    monkeypatch.setattr(earth_twin.httpx, "get", lambda *args, **kwargs: httpx.Response(503))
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
    assert weather["weather_model_time_utc"] is None


def test_current_weather_keeps_provider_valid_time_and_aggregation_interval(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loc = custom_location(6.4281, 3.4219)

    def response(*_args: object, **kwargs: object) -> httpx.Response:
        assert kwargs["params"]["timezone"] == "UTC"
        return httpx.Response(200, json={
            "elevation": 8, "utc_offset_seconds": 0,
            "current": {
                "time": "2026-12-06T08:15", "interval": 900, "temperature_2m": 29,
                "relative_humidity_2m": 68, "wind_speed_10m": 18,
                "shortwave_radiation": 360, "surface_pressure": 1010,
                "precipitation": 0, "cloud_cover": 46,
            },
        })

    monkeypatch.setattr(earth_twin.httpx, "get", response)
    weather = earth_twin._fetch_live_weather(loc.latitude, loc.longitude, loc)
    assert weather["weather_live"] is True
    assert weather["weather_model_time_utc"] == "2026-12-06T08:15:00Z"
    assert weather["weather_model_interval_s"] == 900


def test_curated_site_weather_refreshes_after_provider_recovers(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch,
) -> None:
    current = [0.0]
    calls = []

    def fetch_weather(*_args: object) -> dict[str, object]:
        calls.append(current[0])
        return {
            "elevation_m": 10,
            "weather_live": len(calls) > 1,
            "weather_model_time_utc": "2026-12-06T08:15:00Z" if len(calls) > 1 else None,
        }

    monkeypatch.setattr(earth_twin, "monotonic", lambda: current[0])
    monkeypatch.setattr(earth_twin, "_fetch_live_weather", fetch_weather)
    fetch = earth_twin.fetch_real_earth_site_twin
    assert fetch(37.7953, -122.3942)["weather_live"] is False
    current[0] = 29
    assert fetch(37.7953, -122.3942)["weather_live"] is False
    current[0] = 30
    recovered = fetch(37.7953, -122.3942)
    assert recovered["weather_live"] is True
    assert recovered["weather_model_time_utc"] == "2026-12-06T08:15:00Z"
    current[0] = 329
    assert fetch(37.7953, -122.3942) is recovered
    current[0] = 330
    assert fetch(37.7953, -122.3942) is not recovered
    assert calls == [0, 30, 330]


def test_overpass_replication_time_is_distinct_from_site_assembly(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        earth_twin.httpx, "post",
        lambda *args, **kwargs: httpx.Response(200, json={
            "osm3s": {"timestamp_osm_base": "2026-11-28T12:30:05Z"}, "elements": [],
        }),
    )
    twin = earth_twin.fetch_real_earth_site_twin(48.8566, 2.3522, radius_m=310)
    assert twin["geometry_source"] == "no_mapped_features"
    assert twin["osm_query_half_span_m"] == 310
    assert twin["osm_data_base_utc"] == "2026-11-28T12:30:05Z"
    assert twin["fetched_at_utc"] != twin["osm_data_base_utc"]
    terrain = next(note for note in twin["approximations"] if note["layer"] == "Terrain")
    assert terrain["source"] == "Flat fallback"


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


def test_live_osm_site_generates_five_grounded_multi_domain_stations_that_run_cleanly(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    from ymir.packs import get_pack

    # Central Paris (outside all 6 curated snapshots) with two named buildings and one primary road.
    elements = [
        {"type": "node", "id": 10, "lat": 48.8566, "lon": 2.3522},
        {"type": "node", "id": 11, "lat": 48.8568, "lon": 2.3522},
        {"type": "node", "id": 12, "lat": 48.8568, "lon": 2.3525},
        {"type": "node", "id": 13, "lat": 48.8566, "lon": 2.3525},
        {
            "type": "way",
            "id": 100,
            "nodes": [10, 11, 12, 13, 10],
            "tags": {"building": "yes", "name": "Tour Saint-Jacques", "height": "54"},
        },
        {"type": "node", "id": 20, "lat": 48.8562, "lon": 2.3516},
        {"type": "node", "id": 21, "lat": 48.8564, "lon": 2.3516},
        {"type": "node", "id": 22, "lat": 48.8564, "lon": 2.3519},
        {"type": "node", "id": 23, "lat": 48.8562, "lon": 2.3519},
        {
            "type": "way",
            "id": 101,
            "nodes": [20, 21, 22, 23, 20],
            "tags": {"building": "civic", "name": "Hôtel de Ville", "building:levels": "7"},
        },
        {"type": "node", "id": 30, "lat": 48.8565, "lon": 2.3512},
        {"type": "node", "id": 31, "lat": 48.8565, "lon": 2.3532},
        {"type": "way", "id": 200, "nodes": [30, 31], "tags": {"highway": "primary", "name": "Rue de Rivoli"}},
    ]
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )

    twin = earth_twin.fetch_real_earth_site_twin(48.8566, 2.3522)
    assert twin["district_id"] is None
    assert twin["geometry_source"] == "live_osm"
    assert len(twin["inspectable_stations"]) == 5
    assert len(twin["walk_route"]) >= 3

    pack_ids = {st["pack_id"] for st in twin["inspectable_stations"]}
    assert pack_ids == {
        "energy_microgrid",
        "structural_fea_2d",
        "electromagnetics",
        "aerodynamics_thermo",
        "human_physiology_cardio",
    }

    for st in twin["inspectable_stations"]:
        pack = get_pack(st["pack_id"])
        res = pack.execute(st["spec"])
        assert res.checks, f"{st['id']} produced no checks"
        assert all(c.passed for c in res.checks), f"{st['id']} failed checks: {res.checks}"


def test_live_osm_inline_out_geom_parsing(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    elements = [
        {
            "type": "way",
            "id": 500,
            "tags": {"building": "yes", "name": "Seine Wing", "height": "32"},
            "geometry": [
                {"lat": 48.8566, "lon": 2.3522},
                {"lat": 48.8568, "lon": 2.3522},
                {"lat": 48.8568, "lon": 2.3525},
                {"lat": 48.8566, "lon": 2.3525},
                {"lat": 48.8566, "lon": 2.3522},
            ],
        },
        {
            "type": "way",
            "id": 600,
            "tags": {"highway": "secondary", "name": "Quai de l'Hôtel de Ville"},
            "geometry": [
                {"lat": 48.8564, "lon": 2.3515},
                {"lat": 48.8564, "lon": 2.3532},
            ],
        },
    ]
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )

    twin = earth_twin.fetch_real_earth_site_twin(48.8566, 2.3522)
    assert twin["geometry_source"] == "live_osm"
    assert twin["building_count"] == 1
    assert twin["road_count"] == 1
    assert len(twin["inspectable_stations"]) == 5


def test_osm_v06_map_json_fallback_when_overpass_times_out(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _raise_timeout(*_args: object, **_kwargs: object) -> httpx.Response:
        raise httpx.ReadTimeout("overpass timeout")

    elements = [
        {"type": "node", "id": 10, "lat": 48.8566, "lon": 2.3522},
        {"type": "node", "id": 11, "lat": 48.8568, "lon": 2.3522},
        {"type": "node", "id": 12, "lat": 48.8568, "lon": 2.3525},
        {"type": "node", "id": 13, "lat": 48.8566, "lon": 2.3525},
        {
            "type": "way",
            "id": 700,
            "nodes": [10, 11, 12, 13, 10],
            "tags": {"building": "yes", "name": "Hôtel de Ville", "height": "28"},
        },
        {"type": "node", "id": 30, "lat": 48.8565, "lon": 2.3512},
        {"type": "node", "id": 31, "lat": 48.8565, "lon": 2.3532},
        {"type": "way", "id": 701, "nodes": [30, 31], "tags": {"highway": "primary", "name": "Rue de Rivoli"}},
    ]
    monkeypatch.setattr(earth_twin.httpx, "post", _raise_timeout)
    monkeypatch.setattr(
        earth_twin.httpx,
        "get",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )

    twin = earth_twin.fetch_real_earth_site_twin(48.8566, 2.3522, radius_m=340)
    assert twin["geometry_source"] == "live_osm"
    assert "v0.6" in twin["osm_attribution"]
    assert twin["radius_m"] == 340
    assert twin["osm_query_half_span_m"] == 200
    assert twin["osm_data_base_utc"] is None
    assert twin["building_count"] == 1
    assert twin["road_count"] == 1
    assert len(twin["inspectable_stations"]) == 5


def test_unknown_geocode_returns_empty_instead_of_fabricating_san_francisco(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(earth_twin, "_GEOCODE_CACHE", {})
    monkeypatch.setattr(earth_twin.httpx, "get", lambda *args, **kwargs: httpx.Response(503))
    assert earth_twin.geocode_place("Atlantis Nonexistent Sector 999") == []


def test_live_osm_extracts_real_water_polygons_and_canal_ribbons(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    elements = [
        {"type": "node", "id": 1, "lat": 45.4378, "lon": 12.3350},
        {"type": "node", "id": 2, "lat": 45.4382, "lon": 12.3350},
        {"type": "node", "id": 3, "lat": 45.4382, "lon": 12.3360},
        {"type": "node", "id": 4, "lat": 45.4378, "lon": 12.3360},
        {"type": "way", "id": 801, "nodes": [1, 2, 3, 4, 1], "tags": {"natural": "water", "name": "Canal Grande"}},
        {"type": "node", "id": 5, "lat": 45.4374, "lon": 12.3352},
        {"type": "node", "id": 6, "lat": 45.4384, "lon": 12.3358},
        {"type": "way", "id": 802, "nodes": [5, 6], "tags": {"waterway": "canal", "name": "Rio de San Salvador"}},
    ]
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )

    twin = earth_twin.fetch_real_earth_site_twin(45.4380, 12.3355)
    assert twin["geometry_source"] == "live_osm"
    assert len(twin["water_polygons"]) == 1
    assert len(twin["waterways"]) == 1
    assert twin["waterways"][0]["name"] == "Rio de San Salvador"
    assert twin["waterways"][0]["width_m"] == 16.0
    assert twin["inspectable_stations"] == []


def test_live_osm_extracts_parks_and_pedestrian_footways(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    elements = [
        {"type": "node", "id": 1, "lat": 48.8560, "lon": 2.3510},
        {"type": "node", "id": 2, "lat": 48.8562, "lon": 2.3510},
        {"type": "node", "id": 3, "lat": 48.8562, "lon": 2.3514},
        {"type": "node", "id": 4, "lat": 48.8560, "lon": 2.3514},
        {"type": "way", "id": 901, "nodes": [1, 2, 3, 4, 1], "tags": {"leisure": "park", "name": "Square Saint-Jacques"}},
        {"type": "node", "id": 5, "lat": 45.4378, "lon": 12.3352},
        {"type": "node", "id": 6, "lat": 45.4381, "lon": 12.3356},
        {"type": "way", "id": 902, "nodes": [5, 6], "tags": {"highway": "footway", "name": "Ponte di Rialto Steps"}},
        {"type": "way", "id": 903, "nodes": [5, 6], "tags": {"highway": "steps"}},
    ]
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )

    twin = earth_twin.fetch_real_earth_site_twin(45.4380, 12.3355)
    assert twin["geometry_source"] == "live_osm"
    assert len(twin["green_polygons"]) == 1
    assert len(twin["roads_typed"]) == 2
    assert {r["highway"] for r in twin["roads_typed"]} == {"footway", "steps"}
    assert twin["inspectable_stations"] == []


def test_osm_building_material_tags_map_to_verified_structural_materials(
    isolated_district_sources: None, monkeypatch: pytest.MonkeyPatch
) -> None:
    elements = [
        {
            "type": "way",
            "id": 1001,
            "tags": {"building": "yes", "name": "Timber Hall", "building:material": "wood", "height": "14"},
            "geometry": [
                {"lat": 47.3769, "lon": 8.5417},
                {"lat": 47.3771, "lon": 8.5417},
                {"lat": 47.3771, "lon": 8.5420},
                {"lat": 47.3769, "lon": 8.5420},
                {"lat": 47.3769, "lon": 8.5417},
            ],
        },
        {
            "type": "way",
            "id": 1002,
            "tags": {"building": "yes", "name": "Stone Exchange", "building:material": "limestone", "height": "26"},
            "geometry": [
                {"lat": 47.3764, "lon": 8.5412},
                {"lat": 47.3766, "lon": 8.5412},
                {"lat": 47.3766, "lon": 8.5415},
                {"lat": 47.3764, "lon": 8.5415},
                {"lat": 47.3764, "lon": 8.5412},
            ],
        },
        {
            "type": "way",
            "id": 1003,
            "tags": {"building": "commercial", "name": "Glass Tower", "building:material": "glass", "height": "55"},
            "geometry": [
                {"lat": 47.3773, "lon": 8.5422},
                {"lat": 47.3775, "lon": 8.5422},
                {"lat": 47.3775, "lon": 8.5425},
                {"lat": 47.3773, "lon": 8.5425},
                {"lat": 47.3773, "lon": 8.5422},
            ],
        },
    ]
    monkeypatch.setattr(
        earth_twin.httpx,
        "post",
        lambda *args, **kwargs: httpx.Response(200, json={"elements": elements}),
    )

    twin = earth_twin.fetch_real_earth_site_twin(47.3769, 8.5417)
    by_name = {b["name"]: b for b in twin["buildings"]}
    assert by_name["Timber Hall"]["structural_material"] == "glulam_timber_gl28"
    assert by_name["Stone Exchange"]["archetype"] == "historic_brick"
    assert by_name["Stone Exchange"]["structural_material"] == "reinforced_concrete_c40"
    assert by_name["Glass Tower"]["structural_material"] == "steel_304"

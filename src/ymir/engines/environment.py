"""Earth Environment & Standards Library — real coordinates, ISA atmosphere, climate stress, and live data feeds."""

from __future__ import annotations

import logging
import math
from datetime import UTC, datetime
from typing import Any

import httpx
from pydantic import BaseModel, Field

from ymir.engines.matter import get_constant

LOGGER = logging.getLogger(__name__)


class EarthLocationProfile(BaseModel):
    location_id: str
    name: str
    country: str
    latitude: float
    longitude: float
    altitude_m: float
    ambient_temp_mean_C: float
    ambient_temp_peak_C: float
    relative_humidity_pct: float
    dust_soiling_loss_pct: float
    salt_fog_exposure: bool
    grid_uptime_hours_per_day: float
    grid_tariff_usd_per_kwh: float
    diesel_price_usd_per_L: float
    local_currency: str
    fx_local_per_usd: float
    fx_annual_volatility_pct: float
    wind_speed_m_s: float
    climate_tag: str
    data_source: str = "NASA POWER / Open-Meteo / World Bank baseline (timestamped)"
    fetched_live: bool = False
    timestamp_utc: str = Field(default_factory=lambda: datetime.now(UTC).isoformat())


EARTH_LOCATIONS: dict[str, EarthLocationProfile] = {
    "lagos": EarthLocationProfile(
        location_id="lagos",
        name="Lagos",
        country="Nigeria",
        latitude=6.5244,
        longitude=3.3792,
        altitude_m=41.0,
        ambient_temp_mean_C=31.0,
        ambient_temp_peak_C=38.5,
        relative_humidity_pct=84.0,
        dust_soiling_loss_pct=6.5,
        salt_fog_exposure=True,
        grid_uptime_hours_per_day=8.5,
        grid_tariff_usd_per_kwh=0.14,
        diesel_price_usd_per_L=0.92,
        local_currency="NGN",
        fx_local_per_usd=1580.0,
        fx_annual_volatility_pct=22.0,
        wind_speed_m_s=3.4,
        climate_tag="Tropical Humid Coastal + Harsh Grid",
    ),
    "kano": EarthLocationProfile(
        location_id="kano",
        name="Kano",
        country="Nigeria",
        latitude=12.0022,
        longitude=8.5920,
        altitude_m=484.0,
        ambient_temp_mean_C=34.5,
        ambient_temp_peak_C=43.5,
        relative_humidity_pct=34.0,
        dust_soiling_loss_pct=12.5,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=7.0,
        grid_tariff_usd_per_kwh=0.13,
        diesel_price_usd_per_L=0.96,
        local_currency="NGN",
        fx_local_per_usd=1580.0,
        fx_annual_volatility_pct=22.0,
        wind_speed_m_s=4.2,
        climate_tag="Sahel Desert Heat + Harmattan Dust",
    ),
    "abuja": EarthLocationProfile(
        location_id="abuja",
        name="Abuja",
        country="Nigeria",
        latitude=9.0765,
        longitude=7.3986,
        altitude_m=476.0,
        ambient_temp_mean_C=30.0,
        ambient_temp_peak_C=39.0,
        relative_humidity_pct=58.0,
        dust_soiling_loss_pct=8.0,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=12.0,
        grid_tariff_usd_per_kwh=0.14,
        diesel_price_usd_per_L=0.94,
        local_currency="NGN",
        fx_local_per_usd=1580.0,
        fx_annual_volatility_pct=22.0,
        wind_speed_m_s=2.9,
        climate_tag="Savanna Heat + Intermittent Grid",
    ),
    "nairobi": EarthLocationProfile(
        location_id="nairobi",
        name="Nairobi",
        country="Kenya",
        latitude=-1.2921,
        longitude=36.8219,
        altitude_m=1795.0,
        ambient_temp_mean_C=21.5,
        ambient_temp_peak_C=28.5,
        relative_humidity_pct=65.0,
        dust_soiling_loss_pct=5.0,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=20.0,
        grid_tariff_usd_per_kwh=0.22,
        diesel_price_usd_per_L=1.35,
        local_currency="KES",
        fx_local_per_usd=129.0,
        fx_annual_volatility_pct=11.0,
        wind_speed_m_s=3.8,
        climate_tag="High-Altitude Equatorial Mild",
    ),
    "mumbai": EarthLocationProfile(
        location_id="mumbai",
        name="Mumbai",
        country="India",
        latitude=19.0760,
        longitude=72.8777,
        altitude_m=14.0,
        ambient_temp_mean_C=30.5,
        ambient_temp_peak_C=37.0,
        relative_humidity_pct=82.0,
        dust_soiling_loss_pct=7.5,
        salt_fog_exposure=True,
        grid_uptime_hours_per_day=22.5,
        grid_tariff_usd_per_kwh=0.12,
        diesel_price_usd_per_L=1.10,
        local_currency="INR",
        fx_local_per_usd=84.5,
        fx_annual_volatility_pct=6.5,
        wind_speed_m_s=3.6,
        climate_tag="Coastal Monsoon High-Humidity",
    ),
    "riyadh": EarthLocationProfile(
        location_id="riyadh",
        name="Riyadh",
        country="Saudi Arabia",
        latitude=24.7136,
        longitude=46.6753,
        altitude_m=612.0,
        ambient_temp_mean_C=36.0,
        ambient_temp_peak_C=47.0,
        relative_humidity_pct=20.0,
        dust_soiling_loss_pct=14.0,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=23.8,
        grid_tariff_usd_per_kwh=0.08,
        diesel_price_usd_per_L=0.31,
        local_currency="SAR",
        fx_local_per_usd=3.75,
        fx_annual_volatility_pct=1.0,
        wind_speed_m_s=4.1,
        climate_tag="Extreme Arid Desert + Sand Soiling",
    ),
    "phoenix": EarthLocationProfile(
        location_id="phoenix",
        name="Phoenix",
        country="USA",
        latitude=33.4484,
        longitude=-112.0740,
        altitude_m=331.0,
        ambient_temp_mean_C=31.0,
        ambient_temp_peak_C=46.0,
        relative_humidity_pct=24.0,
        dust_soiling_loss_pct=7.0,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=23.9,
        grid_tariff_usd_per_kwh=0.16,
        diesel_price_usd_per_L=1.05,
        local_currency="USD",
        fx_local_per_usd=1.0,
        fx_annual_volatility_pct=0.0,
        wind_speed_m_s=3.2,
        climate_tag="Sonoran Desert Extreme Heat",
    ),
    "london": EarthLocationProfile(
        location_id="london",
        name="London",
        country="UK",
        latitude=51.5074,
        longitude=-0.1278,
        altitude_m=11.0,
        ambient_temp_mean_C=13.5,
        ambient_temp_peak_C=27.0,
        relative_humidity_pct=77.0,
        dust_soiling_loss_pct=2.5,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=23.98,
        grid_tariff_usd_per_kwh=0.34,
        diesel_price_usd_per_L=1.90,
        local_currency="GBP",
        fx_local_per_usd=0.79,
        fx_annual_volatility_pct=6.0,
        wind_speed_m_s=4.5,
        climate_tag="Temperate Maritime Low-Irradiance",
    ),
    "tokyo": EarthLocationProfile(
        location_id="tokyo",
        name="Tokyo",
        country="Japan",
        latitude=35.6762,
        longitude=139.6503,
        altitude_m=40.0,
        ambient_temp_mean_C=18.5,
        ambient_temp_peak_C=35.5,
        relative_humidity_pct=70.0,
        dust_soiling_loss_pct=3.5,
        salt_fog_exposure=True,
        grid_uptime_hours_per_day=23.99,
        grid_tariff_usd_per_kwh=0.25,
        diesel_price_usd_per_L=1.12,
        local_currency="JPY",
        fx_local_per_usd=152.0,
        fx_annual_volatility_pct=9.5,
        wind_speed_m_s=3.9,
        climate_tag="Humid Subtropical Coastal",
    ),
    "reykjavik": EarthLocationProfile(
        location_id="reykjavik",
        name="Reykjavik",
        country="Iceland",
        latitude=64.1466,
        longitude=-21.9426,
        altitude_m=14.0,
        ambient_temp_mean_C=5.5,
        ambient_temp_peak_C=14.5,
        relative_humidity_pct=81.0,
        dust_soiling_loss_pct=1.5,
        salt_fog_exposure=True,
        grid_uptime_hours_per_day=23.99,
        grid_tariff_usd_per_kwh=0.06,
        diesel_price_usd_per_L=2.25,
        local_currency="ISK",
        fx_local_per_usd=138.0,
        fx_annual_volatility_pct=7.0,
        wind_speed_m_s=6.5,
        climate_tag="Subpolar Oceanic Cold + High Wind",
    ),
}


def isa_atmosphere(altitude_m: float) -> dict[str, float]:
    """US Standard Atmosphere 1976 exact troposphere/lower-stratosphere model (0 to 20,000 m)."""
    g0 = get_constant("standard_gravity").value
    R_air = 287.05287  # J/(kg*K) exact dry air specific gas constant (ISA 1976)
    T0 = 288.15  # K
    P0 = 101325.0  # Pa
    L = -0.0065  # K/m

    h = max(0.0, min(altitude_m, 20000.0))
    if h <= 11000.0:
        T = T0 + L * h
        P = P0 * (T / T0) ** (-g0 / (R_air * L))
    else:
        T11 = T0 + L * 11000.0
        P11 = P0 * (T11 / T0) ** (-g0 / (R_air * L))
        T = T11
        P = P11 * math.exp(-g0 * (h - 11000.0) / (R_air * T11))

    rho = P / (R_air * T)
    speed_of_sound = math.sqrt(1.4 * R_air * T)
    return {
        "temperature_K": round(T, 3),
        "pressure_Pa": round(P, 2),
        "density_kg_m3": round(rho, 5),
        "speed_of_sound_m_s": round(speed_of_sound, 2),
    }


def dew_point_C(temp_C: float, rh_pct: float) -> float:
    """Magnus-Tetens psychrometric dew-point formula (Alduchov & Eskridge 1996)."""
    rh = max(1.0, min(100.0, rh_pct))
    a, b = 17.625, 243.04
    gamma = math.log(rh / 100.0) + (a * temp_C) / (b + temp_C)
    return round((b * gamma) / (a - gamma), 2)


def _district_location_profiles() -> dict[str, EarthLocationProfile]:
    """District-level EarthLocationProfile anchors resolvable by get_location without altering core 10 bootstrap slots."""
    london = EARTH_LOCATIONS["london"]
    tokyo = EARTH_LOCATIONS["tokyo"]
    lagos = EARTH_LOCATIONS["lagos"]
    return {
        "london_southbank": london.model_copy(
            update={
                "location_id": "london_southbank",
                "name": "London — South Bank & Thames Embankment",
                "latitude": 51.5033,
                "longitude": -0.1195,
                "altitude_m": 6.0,
            },
            deep=True,
        ),
        "san_francisco_embarcadero": EarthLocationProfile(
            location_id="san_francisco_embarcadero",
            name="San Francisco Embarcadero (Ferry Plaza)",
            country="United States",
            latitude=37.7953,
            longitude=-122.3942,
            altitude_m=3.0,
            ambient_temp_mean_C=16.5,
            ambient_temp_peak_C=24.0,
            relative_humidity_pct=72.0,
            dust_soiling_loss_pct=2.0,
            salt_fog_exposure=True,
            grid_uptime_hours_per_day=23.98,
            grid_tariff_usd_per_kwh=0.28,
            diesel_price_usd_per_L=1.25,
            local_currency="USD",
            fx_local_per_usd=1.0,
            fx_annual_volatility_pct=0.0,
            wind_speed_m_s=5.4,
            climate_tag="Marine Coastal Fog & Breezy Bayfront",
        ),
        "tokyo_shibuya": tokyo.model_copy(
            update={
                "location_id": "tokyo_shibuya",
                "name": "Tokyo — Shibuya Crossing & Station Valley",
                "latitude": 35.6595,
                "longitude": 139.7004,
                "altitude_m": 20.0,
            },
            deep=True,
        ),
        "lagos_victoria_island": lagos.model_copy(
            update={
                "location_id": "lagos_victoria_island",
                "name": "Lagos — Victoria Island Coastal District",
                "latitude": 6.4302,
                "longitude": 3.4196,
                "altitude_m": 5.0,
            },
            deep=True,
        ),
        "sydney_harbour": EarthLocationProfile(
            location_id="sydney_harbour",
            name="Sydney — Circular Quay & Harbourfront",
            country="Australia",
            latitude=-33.8614,
            longitude=151.2108,
            altitude_m=8.0,
            ambient_temp_mean_C=19.5,
            ambient_temp_peak_C=34.0,
            relative_humidity_pct=65.0,
            dust_soiling_loss_pct=2.0,
            salt_fog_exposure=True,
            grid_uptime_hours_per_day=23.98,
            grid_tariff_usd_per_kwh=0.22,
            diesel_price_usd_per_L=1.28,
            local_currency="AUD",
            fx_local_per_usd=1.54,
            fx_annual_volatility_pct=6.5,
            wind_speed_m_s=5.1,
            climate_tag="Temperate Maritime Harbour & Coastal Breeze",
        ),
        "saopaulo_paulista": EarthLocationProfile(
            location_id="saopaulo_paulista",
            name="São Paulo — Avenida Paulista Civic Ridge",
            country="Brazil",
            latitude=-23.5614,
            longitude=-46.6559,
            altitude_m=815.0,
            ambient_temp_mean_C=20.5,
            ambient_temp_peak_C=33.5,
            relative_humidity_pct=74.0,
            dust_soiling_loss_pct=4.0,
            salt_fog_exposure=False,
            grid_uptime_hours_per_day=23.9,
            grid_tariff_usd_per_kwh=0.17,
            diesel_price_usd_per_L=1.18,
            local_currency="BRL",
            fx_local_per_usd=5.15,
            fx_annual_volatility_pct=11.0,
            wind_speed_m_s=3.6,
            climate_tag="Subtropical Highland Metropolitan Ridge (815 m)",
        ),
    }


def get_location(location_id: str) -> EarthLocationProfile:
    key = location_id.strip().lower()
    # The map asset and the solver profile use different historical IDs for this district.
    if key == "sf_embarcadero":
        key = "san_francisco_embarcadero"
    if key in EARTH_LOCATIONS:
        return EARTH_LOCATIONS[key].model_copy(deep=True)
    districts = _district_location_profiles()
    if key in districts:
        return districts[key].model_copy(deep=True)
    raise KeyError(f"Unknown Earth location '{location_id}'. Available: {sorted(EARTH_LOCATIONS.keys())}")


def custom_location(latitude: float, longitude: float, name: str = "Custom Earth Point") -> EarthLocationProfile:
    """Synthesize a physically plausible baseline Earth climate profile for arbitrary GPS coordinates."""
    abs_lat = abs(latitude)
    mean_t = max(-5.0, min(36.0, 32.0 - 0.48 * abs_lat))
    peak_t = mean_t + 8.5
    rh = 78.0 if abs_lat < 15 else (35.0 if 15 <= abs_lat <= 32 else 68.0)
    return EarthLocationProfile(
        location_id=f"custom_{latitude:.2f}_{longitude:.2f}",
        name=name,
        country="Earth Custom Coordinates",
        latitude=latitude,
        longitude=longitude,
        altitude_m=150.0,
        ambient_temp_mean_C=round(mean_t, 1),
        ambient_temp_peak_C=round(peak_t, 1),
        relative_humidity_pct=round(rh, 1),
        dust_soiling_loss_pct=6.0 if rh < 45 else 4.0,
        salt_fog_exposure=False,
        grid_uptime_hours_per_day=18.0,
        grid_tariff_usd_per_kwh=0.18,
        diesel_price_usd_per_L=1.10,
        local_currency="USD",
        fx_local_per_usd=1.0,
        fx_annual_volatility_pct=5.0,
        wind_speed_m_s=3.5,
        climate_tag=f"Lat {latitude:.2f}°, Lon {longitude:.2f}° Baseline",
        data_source="Latitude-interpolated Earth climatology (use live refresh for Open-Meteo)",
    )


def enrich_location_live(profile: EarthLocationProfile, timeout_s: float = 4.0) -> EarthLocationProfile:
    """Attempt live weather (Open-Meteo) & FX (ExchangeRate-API) refresh with deterministic fallback."""
    updated = profile.model_copy(deep=True)
    live_sources: list[str] = []

    try:
        url = (
            f"https://api.open-meteo.com/v1/forecast?"
            f"latitude={profile.latitude}&longitude={profile.longitude}"
            f"&current=temperature_2m,relative_humidity_2m,wind_speed_10m"
        )
        r = httpx.get(url, timeout=timeout_s)
        if r.status_code == 200:
            cur = r.json().get("current", {})
            if "temperature_2m" in cur:
                t_now = float(cur["temperature_2m"])
                updated.ambient_temp_mean_C = round(t_now, 2)
                updated.ambient_temp_peak_C = round(max(t_now + 6.0, profile.ambient_temp_peak_C), 2)
            if "relative_humidity_2m" in cur:
                updated.relative_humidity_pct = round(float(cur["relative_humidity_2m"]), 1)
            if "wind_speed_10m" in cur:
                updated.wind_speed_m_s = round(float(cur["wind_speed_10m"]) / 3.6, 2)
            live_sources.append("Open-Meteo live weather")
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        LOGGER.debug("Live weather refresh fallback: %s", exc)

    if profile.local_currency != "USD":
        try:
            r_fx = httpx.get("https://open.er-api.com/v6/latest/USD", timeout=timeout_s)
            if r_fx.status_code == 200:
                rates = r_fx.json().get("rates", {})
                if profile.local_currency in rates:
                    updated.fx_local_per_usd = round(float(rates[profile.local_currency]), 2)
                    live_sources.append("ExchangeRate-API live FX")
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            LOGGER.debug("Live FX refresh fallback: %s", exc)

    if live_sources:
        updated.fetched_live = True
        updated.data_source = " + ".join(live_sources)
        updated.timestamp_utc = datetime.now(UTC).isoformat()
    return updated


STANDARDS_LIBRARY: dict[str, dict[str, Any]] = {
    "JESD22-A104": {
        "title": "Temperature Cycling (JEDEC)",
        "t_min_C": -40.0,
        "t_max_C": 85.0,
        "cycles_per_day": 24.0,
        "dwell_min": 15.0,
        "source": "JEDEC JESD22-A104F",
    },
    "JESD22-A101": {
        "title": "Steady-State Temperature-Humidity Bias Life (85°C / 85% RH)",
        "temp_C": 85.0,
        "rh_pct": 85.0,
        "duration_hours": 1000.0,
        "source": "JEDEC JESD22-A101D",
    },
    "JESD22-B111": {
        "title": "Board-Level Drop Test Method of Components for Handheld Electronic Products",
        "peak_accel_g": 1500.0,
        "pulse_duration_ms": 0.5,
        "drop_height_m": 1.5,
        "source": "JEDEC JESD22-B111A",
    },
    "HARSH-GRID-72H": {
        "title": "Harsh-Climate 72h Cloudy Blackout & 42°C Inverter Room Stress Test",
        "ambient_C": 42.0,
        "cloudy_irradiance_factor": 0.25,
        "grid_outage_hours": 72.0,
        "source": "Ymir Earth World Microgrid Qualification Standard v1",
    },
}
